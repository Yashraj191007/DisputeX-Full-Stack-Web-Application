import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getAllowedTransitions,
  canTransition,
  assertValidTransition,
  isTerminalStatus,
  isOverdue,
  needsReminder,
} from '../models/dispute.model';
import { createDisputeService } from '../services/dispute.service';
import { createEvidenceService } from '../services/evidence.service';
import { AppDisputeStatus } from '../types/app.types';

const DISPUTE_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ACTOR = { userId: 'admin-1', role: 'ADMIN' as const };
const OWNER_ACTOR = { userId: 'owner-1', role: 'MERCHANT' as const };

function createDisputeServiceHarness(initialStatus: AppDisputeStatus = 'OPEN') {
  let disputeRow: any = {
    id: DISPUTE_ID,
    merchantId: 'm-1',
    amount: 150,
    currency: 'USD',
    reason: 'Unauthorized charge',
    status: initialStatus,
    evidenceUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const activities: any[] = [];
  let updateCalls = 0;
  let forceActivityError = false;
  let forceConcurrentRace = false;

  const prismaClient: any = {
    dispute: {
      findUnique: async ({ where }: any) => (where.id === disputeRow.id ? { ...disputeRow } : null),
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => {
      const snapshot = { ...disputeRow };
      const activitiesSnapshotLen = activities.length;
      const tx = {
        dispute: {
          create: async ({ data }: any) => {
            disputeRow = { id: DISPUTE_ID, status: 'OPEN', createdAt: new Date(), updatedAt: new Date(), ...data };
            return { ...disputeRow };
          },
          findUnique: async ({ where }: any) => (where.id === disputeRow.id ? { ...disputeRow } : null),
          updateMany: async ({ where, data }: any) => {
            updateCalls += 1;
            if (forceConcurrentRace) {
              return { count: 0 };
            }
            if (where.id === disputeRow.id && where.status === disputeRow.status) {
              disputeRow = { ...disputeRow, ...data, updatedAt: new Date() };
              return { count: 1 };
            }
            return { count: 0 };
          },
        },
        activity: {
          create: async ({ data }: any) => {
            if (forceActivityError) {
              throw new Error('Simulated activity insert failure');
            }
            const row = { id: `act-${activities.length + 1}`, createdAt: new Date(), ...data };
            activities.push(row);
            return row;
          },
        },
      };

      try {
        return await fn(tx);
      } catch (err) {
        disputeRow = snapshot;
        activities.length = activitiesSnapshotLen;
        throw err;
      }
    },
  };

  const activitySvc: any = {
    createActivity: async (disputeId: string, action: string, description: string, txClient?: any) => {
      const target = txClient ?? prismaClient;
      return target.activity.create({ data: { disputeId, action, description } });
    },
  };

  const service = createDisputeService({ prismaClient, activitySvc });
  return {
    service,
    getDispute: () => ({ ...disputeRow }),
    getUpdateCalls: () => updateCalls,
    activities,
    setForceActivityError: (v: boolean) => {
      forceActivityError = v;
    },
    setForceConcurrentRace: (v: boolean) => {
      forceConcurrentRace = v;
    },
  };
}

test('Task 3 state machine helpers enforce transitions and thresholds', () => {
  assert.deepEqual(getAllowedTransitions('OPEN'), ['UNDER_REVIEW', 'ESCALATED']);
  assert.deepEqual(getAllowedTransitions('UNDER_REVIEW'), ['WON', 'LOST', 'ESCALATED']);
  assert.deepEqual(getAllowedTransitions('ESCALATED'), ['WON', 'LOST']);
  assert.deepEqual(getAllowedTransitions('WON'), []);
  assert.deepEqual(getAllowedTransitions('LOST'), []);

  assert.equal(isTerminalStatus('WON'), true);
  assert.equal(isTerminalStatus('LOST'), true);
  assert.equal(isTerminalStatus('OPEN'), false);

  assert.equal(canTransition('OPEN', 'UNDER_REVIEW'), true);
  assert.equal(canTransition('OPEN', 'WON'), false);
  assert.equal(canTransition('WON', 'OPEN'), false);

  assert.throws(() => assertValidTransition('WON', 'OPEN'), (err: any) => err.statusCode === 409 && err.code === 'INVALID_STATUS_TRANSITION');
  assert.throws(() => assertValidTransition('OPEN', 'OPEN'), (err: any) => err.statusCode === 409 && err.code === 'INVALID_STATUS_TRANSITION');

  const now = Date.now();
  const sixDaysAgo = new Date(now - 6 * 24 * 60 * 60 * 1000);
  const eightDaysAgo = new Date(now - 8 * 24 * 60 * 60 * 1000);

  assert.equal(
    needsReminder({ id: '1', merchantId: 'm', amount: 10, currency: 'USD', reason: 'r', status: 'OPEN', evidenceUrl: null, createdAt: sixDaysAgo, updatedAt: sixDaysAgo }),
    true
  );
  assert.equal(
    isOverdue({ id: '1', merchantId: 'm', amount: 10, currency: 'USD', reason: 'r', status: 'OPEN', evidenceUrl: null, createdAt: eightDaysAgo, updatedAt: eightDaysAgo }),
    true
  );
});

test('Task 3 updateDisputeStatus permits all valid state transitions and writes atomic audit logs', async () => {
  const validPaths: Array<[AppDisputeStatus, AppDisputeStatus]> = [
    ['OPEN', 'UNDER_REVIEW'],
    ['OPEN', 'ESCALATED'],
    ['UNDER_REVIEW', 'WON'],
    ['UNDER_REVIEW', 'LOST'],
    ['UNDER_REVIEW', 'ESCALATED'],
    ['ESCALATED', 'WON'],
    ['ESCALATED', 'LOST'],
  ];

  for (const [from, to] of validPaths) {
    const { service, getDispute, activities } = createDisputeServiceHarness(from);
    const updated = await service.updateDisputeStatus(DISPUTE_ID, to, ADMIN_ACTOR);

    assert.equal(updated.status, to);
    assert.equal(getDispute().status, to);
    assert.equal(activities.length, 1);
    assert.equal(activities[0].action, 'STATUS_UPDATED');
    assert.ok(activities[0].description.includes(`from ${from} to ${to}`));
    assert.ok(activities[0].description.includes('ADMIN (admin-1)'));
  }
});

test('Task 3 updateDisputeStatus rejects invalid transitions and terminal reopening', async () => {
  const invalidPaths: Array<[AppDisputeStatus, AppDisputeStatus]> = [
    ['OPEN', 'WON'],
    ['OPEN', 'LOST'],
    ['UNDER_REVIEW', 'OPEN'],
    ['ESCALATED', 'OPEN'],
    ['ESCALATED', 'UNDER_REVIEW'],
    ['WON', 'OPEN'],
    ['WON', 'LOST'],
    ['LOST', 'WON'],
    ['LOST', 'UNDER_REVIEW'],
  ];

  for (const [from, to] of invalidPaths) {
    const { service, getDispute, getUpdateCalls, activities } = createDisputeServiceHarness(from);
    await assert.rejects(
      () => service.updateDisputeStatus(DISPUTE_ID, to, ADMIN_ACTOR),
      (err: any) => err.statusCode === 409 && err.code === 'INVALID_STATUS_TRANSITION'
    );
    assert.equal(getDispute().status, from);
    assert.equal(getUpdateCalls(), 0);
    assert.equal(activities.length, 0);
  }
});

test('Task 3 updateDisputeStatus treats same-state requests as safe no-ops without DB update or duplicate activity', async () => {
  const statuses: AppDisputeStatus[] = ['OPEN', 'UNDER_REVIEW', 'ESCALATED', 'WON', 'LOST'];

  for (const status of statuses) {
    const { service, getDispute, getUpdateCalls, activities } = createDisputeServiceHarness(status);
    const result = await service.updateDisputeStatus(DISPUTE_ID, status, ADMIN_ACTOR);

    assert.equal(result.id, DISPUTE_ID);
    assert.equal(result.status, status);
    assert.equal(getDispute().status, status);
    assert.equal(getUpdateCalls(), 0);
    assert.equal(activities.length, 0);
  }
});

test('Task 3 updateDisputeStatus rolls back status change when activity creation fails', async () => {
  const { service, getDispute, activities, setForceActivityError } = createDisputeServiceHarness('OPEN');
  setForceActivityError(true);

  await assert.rejects(() => service.updateDisputeStatus(DISPUTE_ID, 'UNDER_REVIEW', ADMIN_ACTOR), /Simulated activity insert failure/);
  assert.equal(getDispute().status, 'OPEN');
  assert.equal(activities.length, 0);
});

test('Task 3 updateDisputeStatus detects concurrent modification and rejects with 409 CONCURRENT_STATE_CHANGE', async () => {
  const { service, getDispute, activities, setForceConcurrentRace } = createDisputeServiceHarness('OPEN');
  setForceConcurrentRace(true);

  await assert.rejects(
    () => service.updateDisputeStatus(DISPUTE_ID, 'UNDER_REVIEW', ADMIN_ACTOR),
    (err: any) => err.statusCode === 409 && err.code === 'CONCURRENT_STATE_CHANGE'
  );
  assert.equal(getDispute().status, 'OPEN');
  assert.equal(activities.length, 0);
});

test('Task 3 uploadEvidence blocks terminal disputes before Cloudinary upload and cleans up on concurrent race', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  let uploadCalls = 0;
  let orphanCleanups = 0;

  const makeHarness = (status: AppDisputeStatus, simulateRace: boolean) =>
    createEvidenceService({
      prismaClient: {
        $transaction: async (fn: (tx: any) => Promise<any>) => {
          const tx = {
            evidence: { create: async ({ data }: any) => ({ id: 'ev-1', ...data }) },
            dispute: {
              updateMany: async () => ({ count: simulateRace ? 0 : 1 }),
            },
            activity: { create: async () => ({ id: 'act-1' }) },
          };
          return fn(tx);
        },
      } as any,
      evidenceRepo: {
        create: async (data: any, tx: any) => tx.evidence.create({ data }),
        findByDisputeId: async () => null,
      } as any,
      disputeRepo: {
        findById: async () => ({
          id: DISPUTE_ID,
          status,
          evidenceUrl: null,
          merchant: { contactEmail: 'owner@merchant.test' },
        }),
      } as any,
      userRepo: {
        findById: async () => ({ id: OWNER_ACTOR.userId, email: 'owner@merchant.test', role: 'MERCHANT' }),
      } as any,
      activitySvc: {} as any,
      storageSvc: {
        uploadFileDetailed: async () => {
          uploadCalls += 1;
          return {
            url: 'cloudinary://authenticated/image/disputex/evidence/test',
            publicId: 'disputex/evidence/test',
            resourceType: 'image',
            deliveryType: 'authenticated',
            format: 'png',
          };
        },
        cleanupOrphanUpload: async () => {
          orphanCleanups += 1;
        },
      } as any,
      malwareScanner: {
        scan: async () => ({ clean: true, engine: 'mock', scannedAt: new Date() }),
      },
    });

  uploadCalls = 0;
  orphanCleanups = 0;
  const terminalSvc = makeHarness('WON', false);
  await assert.rejects(
    () =>
      terminalSvc.uploadEvidence(
        DISPUTE_ID,
        { buffer: png, originalname: 'proof.png', mimetype: 'image/png', size: png.length },
        OWNER_ACTOR
      ),
    (err: any) => err.statusCode === 409 && err.code === 'INVALID_STATUS_TRANSITION'
  );
  assert.equal(uploadCalls, 0);

  uploadCalls = 0;
  orphanCleanups = 0;
  const raceSvc = makeHarness('OPEN', true);
  await assert.rejects(
    () =>
      raceSvc.uploadEvidence(
        DISPUTE_ID,
        { buffer: png, originalname: 'proof.png', mimetype: 'image/png', size: png.length },
        OWNER_ACTOR
      ),
    (err: any) => err.statusCode === 409 && err.code === 'CONCURRENT_STATE_CHANGE'
  );
  assert.equal(uploadCalls, 1);
  assert.equal(orphanCleanups, 1);
});
