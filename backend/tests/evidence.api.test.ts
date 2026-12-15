import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { createHash } from 'node:crypto';
import evidenceRoutes from '../routes/evidence.routes';
import disputeRoutes from '../routes/dispute.routes';
import { evidenceService } from '../services/evidence.service';
import { storageService } from '../storage/storage.service';
import { errorMiddleware } from '../middleware/error.middleware';
import { envConfig } from '../config/env.config';
import { AppError } from '../interfaces/error.interface';

const DISPUTE_ID = '11111111-1111-4111-8111-111111111111';

function createEvidenceTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/evidence', evidenceRoutes);
  app.use('/api/disputes', disputeRoutes);
  app.use(errorMiddleware);
  return app;
}

async function withServer(app: express.Express, fn: (baseUrl: string) => Promise<void>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('Evidence HTTP API enforces auth, signed delivery, verification, and error handling', async (t) => {
  const origUpload = evidenceService.uploadEvidence;
  const origGetAccess = evidenceService.getSignedEvidenceAccess;
  const origVerify = evidenceService.verifyEvidenceIntegrity;

  t.after(() => {
    evidenceService.uploadEvidence = origUpload;
    evidenceService.getSignedEvidenceAccess = origGetAccess;
    evidenceService.verifyEvidenceIntegrity = origVerify;
  });

  const adminToken = jwt.sign({ userId: 'admin-1', role: 'ADMIN' }, envConfig.jwtSecret);
  const ownerToken = jwt.sign({ userId: 'owner-1', role: 'MERCHANT' }, envConfig.jwtSecret);
  const otherToken = jwt.sign({ userId: 'other-1', role: 'MERCHANT' }, envConfig.jwtSecret);

  const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

  await t.test('rejects unauthenticated callers on GET, upload, and verify (401)', async () => {
    await withServer(createEvidenceTestApp(), async (baseUrl) => {
      const getRes = await fetch(`${baseUrl}/api/evidence/${DISPUTE_ID}`);
      assert.equal(getRes.status, 401);

      const upRes = await fetch(`${baseUrl}/api/evidence/${DISPUTE_ID}/upload`, { method: 'POST' });
      assert.equal(upRes.status, 401);

      const verRes = await fetch(`${baseUrl}/api/evidence/${DISPUTE_ID}/verify`, { method: 'POST' });
      assert.equal(verRes.status, 401);
    });
  });

  await t.test('returns signed URL for authorized merchant/admin and 403 for unauthorized merchant', async () => {
    evidenceService.getSignedEvidenceAccess = async (_disputeId, actor) => {
      if (actor.userId === 'other-1') {
        throw new AppError('Forbidden: you are not authorized to access this dispute.', 403, 'FORBIDDEN');
      }
      return {
        hasEvidence: true,
        isLegacy: false,
        evidenceId: 'ev-1',
        evidenceUrl: 'https://api.cloudinary.com/v1_1/demo/image/download?signature=sig&expires_at=9999999999',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        ttlSeconds: 300,
        sha256Hash: 'a'.repeat(64),
        fileName: 'proof.png',
        mimeType: 'image/png',
        fileSize: validPng.length,
        scanStatus: 'CLEAN',
      };
    };

    await withServer(createEvidenceTestApp(), async (baseUrl) => {
      const denied = await fetch(`${baseUrl}/api/evidence/${DISPUTE_ID}`, {
        headers: { Authorization: `Bearer ${otherToken}` },
      });
      assert.equal(denied.status, 403);

      for (const token of [ownerToken, adminToken]) {
        const res = await fetch(`${baseUrl}/api/evidence/${DISPUTE_ID}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(res.status, 200);
        const body: any = await res.json();
        assert.equal(body.data.hasEvidence, true);
        assert.equal(body.data.ttlSeconds, 300);
        assert.ok(body.data.evidenceUrl.includes('signature='));
      }
    });
  });

  await t.test('POST /api/evidence/:id/upload and POST /api/disputes/:id/evidence never expose permanent URLs', async () => {
    const hash = createHash('sha256').update(validPng).digest('hex');
    evidenceService.uploadEvidence = async () => ({
      hasEvidence: true,
      evidenceId: 'ev-2',
      sha256Hash: hash,
      deliveryType: 'authenticated',
      scanStatus: 'CLEAN',
    });

    await withServer(createEvidenceTestApp(), async (baseUrl) => {
      for (const route of [`/api/evidence/${DISPUTE_ID}/upload`, `/api/disputes/${DISPUTE_ID}/evidence`]) {
        const form = new FormData();
        form.append('file', new Blob([validPng], { type: 'image/png' }), 'proof.png');
        const res = await fetch(`${baseUrl}${route}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${ownerToken}` },
          body: form,
        });
        assert.equal(res.status, 200);
        const raw = await res.text();
        assert.ok(!raw.includes('cloudinary://'));
        assert.ok(!raw.includes('res.cloudinary.com'));
        const body = JSON.parse(raw);
        assert.equal(body.data.evidenceUrl, undefined);
        assert.equal(body.data.deliveryType, 'authenticated');
        assert.equal(body.data.sha256Hash, hash);
      }

      // Missing file returns 400
      const noFile = await fetch(`${baseUrl}/api/evidence/${DISPUTE_ID}/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(noFile.status, 400);

      // Invalid dispute UUID returns 400
      const badUuid = await fetch(`${baseUrl}/api/evidence/not-a-uuid`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(badUuid.status, 400);
    });
  });

  await t.test('POST /api/evidence/:id/verify returns VERIFIED / MISMATCH / 404 without leaking storage URLs', async () => {
    evidenceService.verifyEvidenceIntegrity = async (id, actor) => {
      if (actor?.userId === 'other-1') {
        throw new AppError('Forbidden', 403, 'FORBIDDEN');
      }
      if (id === '99999999-9999-4999-8999-999999999999') {
        throw new AppError('No evidence found for this dispute.', 404, 'EVIDENCE_NOT_FOUND');
      }
      return {
        status: 'MISMATCH',
        verified: false,
        disputeId: id,
        expectedHash: 'a'.repeat(64),
        actualHash: 'b'.repeat(64),
        message: 'Evidence integrity mismatch detected!',
      };
    };

    await withServer(createEvidenceTestApp(), async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/evidence/${DISPUTE_ID}/verify`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(res.status, 200);
      const body: any = await res.json();
      assert.equal(body.data.status, 'MISMATCH');
      assert.equal(body.data.verified, false);

      const missing = await fetch(`${baseUrl}/api/evidence/99999999-9999-4999-8999-999999999999/verify`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(missing.status, 404);
    });
  });
});

test('storageService signed URL TTL and invalid reference guards behave strictly', async () => {
  const { v2: cloudinary } = require('cloudinary');
  const prevConfig = cloudinary.config();
  cloudinary.config({ cloud_name: 'demo', api_key: '123456', api_secret: 'secret', secure: true });

  try {
    // Expired TTL calculation produces past expires_at timestamp
    const before = Math.floor(Date.now() / 1000);
    const expired = storageService.getSignedDeliveryUrlFromMetadata(
      {
        publicId: 'disputex/evidence/sample',
        resourceType: 'image',
        deliveryType: 'authenticated',
        format: 'png',
      },
      -30
    );
    const expiresAt = Number(new URL(expired.signedUrl).searchParams.get('expires_at'));
    assert.ok(expiresAt <= before - 29);

    // Missing or invalid asset references in downloadFileBuffer
    await assert.rejects(
      () => storageService.downloadFileBuffer(''),
      (err: any) => err.statusCode === 400 && err.code === 'EVIDENCE_URL_MISSING'
    );
    await assert.rejects(
      () => storageService.downloadFileBuffer('ftp://invalid.example.com/file.png'),
      (err: any) => err.statusCode === 400 && err.code === 'EVIDENCE_URL_MISSING'
    );
    await assert.rejects(
      () =>
        storageService.downloadFileBuffer({
          fileUrl: 'cloudinary://authenticated/image/disputex/evidence/missing_public_id',
          publicId: null,
          deliveryType: 'authenticated',
        }),
      (err: any) => err.statusCode === 400 && err.code === 'EVIDENCE_URL_MISSING'
    );
  } finally {
    cloudinary.config(prevConfig);
  }
});
