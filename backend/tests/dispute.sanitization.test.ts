import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import prisma from '../utils/prisma';
import { getAdminStats, globalSearchAdmin } from '../controllers/admin.controller';
import { getMerchantById } from '../controllers/merchant.controller';
import { errorMiddleware } from '../middleware/error.middleware';

function assertNoEvidenceLeak(payload: unknown) {
  const raw = JSON.stringify(payload);
  assert.ok(!raw.includes('"evidenceUrl"'), 'Response must not expose evidenceUrl');
  assert.ok(!raw.includes('"fileUrl"'), 'Response must not expose fileUrl');
  assert.ok(!raw.includes('"publicId"'), 'Response must not expose publicId');
  assert.ok(!raw.includes('cloudinary://'), 'Response must not expose cloudinary:// reference');
  assert.ok(!raw.includes('/s--'), 'Response must not expose signed URL token');
  assert.ok(!raw.includes('res.cloudinary.com'), 'Response must not expose permanent Cloudinary URL');
}

function makeDisputeFixtures() {
  const now = new Date();
  return [
    {
      id: '11111111-1111-4111-8111-111111111111',
      merchantId: 'm-1',
      amount: 100,
      currency: 'USD',
      reason: 'Authenticated evidence dispute',
      status: 'UNDER_REVIEW',
      evidenceUrl: 'cloudinary://authenticated/image/disputex/evidence/auth_1',
      createdAt: now,
      updatedAt: now,
      merchant: { id: 'm-1', name: 'Acme Store', contactEmail: 'acme@merchant.test' },
      evidence: {
        id: 'ev-auth-1',
        deliveryType: 'authenticated',
        scanStatus: 'CLEAN',
        createdAt: now,
      },
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      merchantId: 'm-1',
      amount: 200,
      currency: 'USD',
      reason: 'Private backcompat dispute',
      status: 'UNDER_REVIEW',
      evidenceUrl: 'cloudinary://private/image/disputex/evidence/priv_1',
      createdAt: now,
      updatedAt: now,
      merchant: { id: 'm-1', name: 'Acme Store', contactEmail: 'acme@merchant.test' },
      evidence: {
        id: 'ev-priv-1',
        deliveryType: 'private',
        scanStatus: 'CLEAN',
        createdAt: now,
      },
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      merchantId: 'm-1',
      amount: 300,
      currency: 'USD',
      reason: 'Legacy public dispute',
      status: 'OPEN',
      evidenceUrl: 'https://res.cloudinary.com/demo/image/upload/v1/legacy.png',
      createdAt: now,
      updatedAt: now,
      merchant: { id: 'm-1', name: 'Acme Store', contactEmail: 'acme@merchant.test' },
      evidence: null,
    },
  ];
}

function assertSanitizedDisputeMix(disputes: any[]) {
  assert.equal(disputes.length, 3);

  const [authDispute, privDispute, legacyDispute] = disputes;

  assert.equal(authDispute.hasEvidence, true);
  assert.equal(authDispute.evidenceId, 'ev-auth-1');
  assert.equal(authDispute.isLegacyEvidence, false);
  assert.equal(authDispute.hasPrivateEvidence, true);

  assert.equal(privDispute.hasEvidence, true);
  assert.equal(privDispute.evidenceId, 'ev-priv-1');
  assert.equal(privDispute.isLegacyEvidence, false);
  assert.equal(privDispute.hasPrivateEvidence, true);

  assert.equal(legacyDispute.hasEvidence, true);
  assert.equal(legacyDispute.evidenceId, null);
  assert.equal(legacyDispute.isLegacyEvidence, true);
  assert.equal(legacyDispute.hasPrivateEvidence, false);
}

async function withServer(app: express.Express, fn: (baseUrl: string) => Promise<void>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('secondary dispute controllers include evidence delivery metadata without leaking storage URLs', async (t) => {
  const origDisputeCount = prisma.dispute.count;
  const origDisputeGroupBy = prisma.dispute.groupBy;
  const origQueryRaw = prisma.$queryRaw;
  const origDisputeFindMany = prisma.dispute.findMany;
  const origMerchantCount = prisma.merchant.count;
  const origMerchantFindMany = prisma.merchant.findMany;
  const origMerchantFindUnique = prisma.merchant.findUnique;
  const origActivityFindMany = prisma.activity.findMany;
  const origNotificationFindMany = prisma.notification.findMany;

  t.after(() => {
    prisma.dispute.count = origDisputeCount;
    prisma.dispute.groupBy = origDisputeGroupBy;
    prisma.$queryRaw = origQueryRaw;
    prisma.dispute.findMany = origDisputeFindMany;
    prisma.merchant.count = origMerchantCount;
    prisma.merchant.findMany = origMerchantFindMany;
    prisma.merchant.findUnique = origMerchantFindUnique;
    prisma.activity.findMany = origActivityFindMany;
    prisma.notification.findMany = origNotificationFindMany;
  });

  const expectedEvidenceSelect = {
    id: true,
    deliveryType: true,
    scanStatus: true,
    createdAt: true,
  };

  await t.test('getAdminStats includes minimal evidence metadata and preserves legacy vs authenticated flags', async () => {
    let recentQueryArgs: any = null;
    (prisma.dispute as any).count = async () => 3;
    (prisma.dispute as any).groupBy = async () => [{ status: 'OPEN', _count: { _all: 3 } }];
    (prisma as any).$queryRaw = async () => [{ day: new Date(), count: 3 }];
    (prisma.merchant as any).count = async () => 1;
    (prisma.activity as any).findMany = async () => [];
    (prisma.dispute as any).findMany = async (args: any) => {
      recentQueryArgs = args;
      return makeDisputeFixtures();
    };

    const app = express();
    app.get('/stats', getAdminStats);
    app.use(errorMiddleware);

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/stats`);
      assert.equal(res.status, 200);
      const body: any = await res.json();

      assert.deepEqual(recentQueryArgs?.include?.evidence?.select, expectedEvidenceSelect);
      assertSanitizedDisputeMix(body.data.recentDisputes);
      assertNoEvidenceLeak(body);
    });
  });

  await t.test('globalSearchAdmin includes minimal evidence metadata and preserves legacy vs authenticated flags', async () => {
    let searchQueryArgs: any = null;
    (prisma.dispute as any).findMany = async (args: any) => {
      searchQueryArgs = args;
      return makeDisputeFixtures();
    };
    (prisma.merchant as any).findMany = async () => [];
    (prisma.activity as any).findMany = async () => [];
    (prisma.notification as any).findMany = async () => [];

    const app = express();
    app.get('/global-search', globalSearchAdmin);
    app.use(errorMiddleware);

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/global-search?q=dispute`);
      assert.equal(res.status, 200);
      const body: any = await res.json();

      assert.deepEqual(searchQueryArgs?.include?.evidence?.select, expectedEvidenceSelect);
      assertSanitizedDisputeMix(body.data.disputes);
      assertNoEvidenceLeak(body);
    });
  });

  await t.test('getMerchantById includes minimal evidence metadata on nested disputes without exposing URLs', async () => {
    let merchantQueryArgs: any = null;
    (prisma.merchant as any).findUnique = async (args: any) => {
      merchantQueryArgs = args;
      return {
        id: 'm-1',
        name: 'Acme Store',
        businessId: 'BIZ-1',
        contactEmail: 'acme@merchant.test',
        disputes: makeDisputeFixtures(),
        _count: { disputes: 3, notifications: 0 },
      };
    };

    const app = express();
    app.get('/merchants/:id', getMerchantById);
    app.use(errorMiddleware);

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/merchants/m-1`);
      assert.equal(res.status, 200);
      const body: any = await res.json();

      assert.deepEqual(merchantQueryArgs?.include?.disputes?.include?.evidence?.select, expectedEvidenceSelect);
      assertSanitizedDisputeMix(body.data.merchant.disputes);
      assertNoEvidenceLeak(body);
    });
  });
});
