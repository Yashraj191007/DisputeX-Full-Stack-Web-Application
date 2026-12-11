import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createEvidenceService, computeSha256 } from '../services/evidence.service';

function makePdfFile(content: string, originalname = 'receipt.pdf', mimetype = 'application/pdf') {
  const buffer = Buffer.from(`%PDF-1.4\n${content}`, 'utf8');
  return {
    buffer,
    originalname,
    mimetype,
    size: buffer.length,
  };
}

function createMockDeps(overrides: Partial<Parameters<typeof createEvidenceService>[0]> = {}) {
  const storedEvidence = new Map<string, any>();
  const storedDisputes = new Map<string, any>();
  const verifications: any[] = [];
  const activities: any[] = [];
  const orphanCleanups: Array<{ publicId: string; resourceType: string; deliveryType?: string }> = [];

  const disputeId = '11111111-1111-4111-8111-111111111111';
  storedDisputes.set(disputeId, {
    id: disputeId,
    merchantId: '22222222-2222-4222-8222-222222222222',
    merchant: { id: '22222222-2222-4222-8222-222222222222', contactEmail: 'owner@merchant.test' },
    status: 'OPEN',
    evidenceUrl: null,
  });

  const deps: Parameters<typeof createEvidenceService>[0] = {
    prismaClient: {
      $transaction: async (fn: (tx: any) => Promise<any>) => {
        const tx = {
          evidence: {
            create: async ({ data }: any) => {
              if (storedEvidence.has(data.disputeId)) {
                const err: any = new Error('Unique constraint failed');
                err.code = 'P2002';
                throw err;
              }
              const row = { id: 'ev-1', createdAt: new Date(), ...data };
              storedEvidence.set(data.disputeId, row);
              return row;
            },
          },
          dispute: {
            update: async ({ where, data }: any) => {
              const existing = storedDisputes.get(where.id);
              const updated = { ...existing, ...data };
              storedDisputes.set(where.id, updated);
              return updated;
            },
          },
          activity: {
            create: async ({ data }: any) => {
              const row = { id: `act-${activities.length + 1}`, createdAt: new Date(), ...data };
              activities.push(row);
              return row;
            },
          },
        };
        return fn(tx);
      },
    } as any,
    evidenceRepo: {
      create: async (data: any, tx: any) => tx.evidence.create({ data }),
      findByDisputeId: async (id: string) => storedEvidence.get(id) ?? null,
      hasEvidence: async (id: string) => Boolean(storedEvidence.get(id) || storedDisputes.get(id)?.evidenceUrl),
      createVerification: async (data: any) => {
        const row = { id: `ver-${verifications.length + 1}`, checkedAt: new Date(), ...data };
        verifications.push(row);
        return row;
      },
    } as any,
    disputeRepo: {
      findById: async (id: string) => storedDisputes.get(id) ?? null,
    } as any,
    userRepo: {
      findById: async (userId: string) =>
        userId === 'owner-user'
          ? { id: 'owner-user', email: 'owner@merchant.test', role: 'MERCHANT' }
          : { id: userId, email: 'other@merchant.test', role: 'MERCHANT' },
    } as any,
    activitySvc: {
      createActivity: async (dId: string, action: string, description: string) => {
        const row = { id: `act-${activities.length + 1}`, disputeId: dId, action, description, createdAt: new Date() };
        activities.push(row);
        return row;
      },
    } as any,
    storageSvc: {
      uploadFileDetailed: async () => ({
        url: 'cloudinary://authenticated/raw/disputex/evidence/receipt.pdf',
        publicId: 'disputex/evidence/receipt.pdf',
        resourceType: 'raw',
        deliveryType: 'authenticated',
        format: 'pdf',
      }),
      cleanupOrphanUpload: async (publicId: string, resourceType: string, deliveryType?: string) => {
        orphanCleanups.push({ publicId, resourceType, deliveryType });
      },
      getSignedDeliveryUrlFromMetadata: () => ({
        signedUrl: 'https://api.cloudinary.com/v1_1/demo/raw/download?signature=abc&expires_at=9999999999',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        ttlSeconds: 300,
      }),
      getSignedDeliveryUrl: (url: string) => url,
      downloadFileBuffer: async () => Buffer.from('%PDF-1.4\noriginal-bytes', 'utf8'),
    } as any,
    malwareScanner: {
      scan: async () => ({ clean: true, engine: 'mock-scanner', scannedAt: new Date() }),
    },
    ...overrides,
  };

  return { deps, disputeId, storedEvidence, storedDisputes, verifications, activities, orphanCleanups };
}

test('uploadEvidence computes SHA-256 from original bytes and persists immutable private evidence', async () => {
  const { deps, disputeId, storedEvidence, storedDisputes, activities } = createMockDeps();
  const service = createEvidenceService(deps);
  const file = makePdfFile('immutable-evidence-payload');
  const expectedHash = createHash('sha256').update(file.buffer).digest('hex');

  const result = await service.uploadEvidence(disputeId, file);

  assert.equal(result.hasEvidence, true);
  assert.equal(result.sha256Hash, expectedHash);
  assert.equal(result.deliveryType, 'authenticated');
  assert.equal(result.scanStatus, 'CLEAN');
  assert.equal((result as any).evidenceUrl, undefined);
  assert.equal(computeSha256(file.buffer), expectedHash);
  assert.equal(storedEvidence.get(disputeId).sha256Hash, expectedHash);
  assert.equal(storedEvidence.get(disputeId).publicId, 'disputex/evidence/receipt.pdf');
  assert.equal(storedEvidence.get(disputeId).deliveryType, 'authenticated');
  assert.equal(storedEvidence.get(disputeId).fileUrl, 'cloudinary://authenticated/raw/disputex/evidence/receipt.pdf');
  assert.equal(storedDisputes.get(disputeId).status, 'UNDER_REVIEW');
  assert.equal(activities.length, 1);
  assert.equal(activities[0].action, 'EVIDENCE_UPLOADED');
});

test('uploadEvidence rejects duplicate upload when evidence already exists', async () => {
  const { deps, disputeId } = createMockDeps();
  const service = createEvidenceService(deps);
  await service.uploadEvidence(disputeId, makePdfFile('first-file'));

  await assert.rejects(
    () => service.uploadEvidence(disputeId, makePdfFile('second-file')),
    (err: any) => err.statusCode === 403 && err.code === 'EVIDENCE_ALREADY_EXISTS'
  );
});

test('uploadEvidence cleans up private orphan upload and maps P2002 race condition to 403', async () => {
  const { deps, disputeId, orphanCleanups } = createMockDeps({
    prismaClient: {
      $transaction: async () => {
        const err: any = new Error('Unique constraint failed');
        err.code = 'P2002';
        throw err;
      },
    } as any,
  });
  const service = createEvidenceService(deps);

  await assert.rejects(
    () => service.uploadEvidence(disputeId, makePdfFile('concurrent-upload')),
    (err: any) => err.statusCode === 403 && err.code === 'EVIDENCE_ALREADY_EXISTS'
  );
  assert.equal(orphanCleanups.length, 1);
  assert.equal(orphanCleanups[0].publicId, 'disputex/evidence/receipt.pdf');
  assert.equal(orphanCleanups[0].deliveryType, 'authenticated');
});

test('uploadEvidence cleans up orphan upload on unexpected database persistence failure', async () => {
  const { deps, disputeId, orphanCleanups } = createMockDeps({
    prismaClient: {
      $transaction: async () => {
        throw new Error('DB connection lost');
      },
    } as any,
  });
  const service = createEvidenceService(deps);

  await assert.rejects(() => service.uploadEvidence(disputeId, makePdfFile('payload')), /DB connection lost/);
  assert.equal(orphanCleanups.length, 1);
});

test('verifyEvidenceIntegrity returns VERIFIED when stored bytes match SHA-256', async () => {
  const file = makePdfFile('authentic-pdf-bytes');
  const { deps, disputeId, verifications, activities } = createMockDeps();
  deps.storageSvc.downloadFileBuffer = async () => file.buffer;

  const service = createEvidenceService(deps);
  await service.uploadEvidence(disputeId, file);
  const result = await service.verifyEvidenceIntegrity(disputeId);

  assert.equal(result.status, 'VERIFIED');
  assert.equal(result.verified, true);
  assert.equal(result.expectedHash, result.actualHash);
  assert.equal(verifications.length, 1);
  assert.equal(verifications[0].outcome, 'VERIFIED');
  assert.equal(activities.filter((a) => a.action === 'EVIDENCE_INTEGRITY_MISMATCH').length, 0);
});

test('verifyEvidenceIntegrity detects tampered bytes, records MISMATCH, and flags activity', async () => {
  const originalFile = makePdfFile('authentic-pdf-bytes');
  const tamperedBytes = Buffer.from('%PDF-1.4\ntampered-pdf-bytes', 'utf8');
  const { deps, disputeId, storedEvidence, verifications, activities } = createMockDeps();
  deps.storageSvc.downloadFileBuffer = async () => tamperedBytes;

  const service = createEvidenceService(deps);
  const uploadResult = await service.uploadEvidence(disputeId, originalFile);
  const verifyResult = await service.verifyEvidenceIntegrity(disputeId);

  assert.equal(verifyResult.status, 'MISMATCH');
  assert.equal(verifyResult.verified, false);
  assert.equal(verifyResult.expectedHash, uploadResult.sha256Hash);
  assert.equal(verifyResult.actualHash, computeSha256(tamperedBytes));
  assert.equal(verifications.length, 1);
  assert.equal(verifications[0].outcome, 'MISMATCH');
  assert.equal(storedEvidence.get(disputeId).sha256Hash, uploadResult.sha256Hash);
  assert.equal(activities.filter((a) => a.action === 'EVIDENCE_INTEGRITY_MISMATCH').length, 1);
});

test('verifyEvidenceIntegrity throws 404 when no evidence exists', async () => {
  const { deps, disputeId } = createMockDeps();
  const service = createEvidenceService(deps);

  await assert.rejects(
    () => service.verifyEvidenceIntegrity(disputeId),
    (err: any) => err.statusCode === 404 && err.code === 'EVIDENCE_NOT_FOUND'
  );
});

test('verifyEvidenceIntegrity marks legacy evidence without hash as UNVERIFIED_LEGACY', async () => {
  const { deps, disputeId, storedDisputes } = createMockDeps();
  storedDisputes.get(disputeId).evidenceUrl = 'https://legacy.example.com/old.pdf';
  const service = createEvidenceService(deps);

  const result = await service.verifyEvidenceIntegrity(disputeId);

  assert.equal(result.status, 'UNVERIFIED_LEGACY');
  assert.equal(result.verified, false);
});

test('verifyEvidenceIntegrity propagates storage retrieval failure without recording false verification', async () => {
  const { deps, disputeId, verifications } = createMockDeps();
  deps.storageSvc.downloadFileBuffer = async () => {
    const err: any = new Error('Cloudinary 502');
    err.statusCode = 502;
    err.code = 'EVIDENCE_RETRIEVAL_FAILED';
    throw err;
  };
  const service = createEvidenceService(deps);
  await service.uploadEvidence(disputeId, makePdfFile('valid-bytes'));

  await assert.rejects(
    () => service.verifyEvidenceIntegrity(disputeId),
    (err: any) => err.code === 'EVIDENCE_RETRIEVAL_FAILED'
  );
  assert.equal(verifications.length, 0);
});
