import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createEvidenceService } from '../services/evidence.service';
import { createMalwareScanner } from '../services/malware-scanner.service';
import { detectFileMimeFromBytes, validateEvidenceFile } from '../validators/evidence.validator';
import { storageService, buildAssetReference } from '../storage/storage.service';
import { sanitizeDisputeForResponse } from '../utils/response';

const DISPUTE_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_USER = { userId: 'owner-user-id', role: 'MERCHANT' as const };
const OTHER_USER = { userId: 'other-user-id', role: 'MERCHANT' as const };
const ADMIN_USER = { userId: 'admin-user-id', role: 'ADMIN' as const };

function validJpegBuffer() {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
}

function validPngBuffer() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
}

function validWebpBuffer() {
  return Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00', 'binary');
}

function validPdfBuffer(body = 'test-pdf') {
  return Buffer.from(`%PDF-1.4\n${body}`, 'utf8');
}

function createTask2TestHarness() {
  const storedEvidence = new Map<string, any>();
  const storedDisputes = new Map<string, any>();
  const verifications: any[] = [];
  const activities: any[] = [];
  let uploadCalls = 0;

  storedDisputes.set(DISPUTE_ID, {
    id: DISPUTE_ID,
    merchantId: 'merchant-1',
    merchant: { id: 'merchant-1', contactEmail: 'owner@merchant.test' },
    status: 'OPEN',
    evidenceUrl: null,
  });

  const deps: Parameters<typeof createEvidenceService>[0] = {
    prismaClient: {
      $transaction: async (fn: (tx: any) => Promise<any>) => {
        const tx = {
          evidence: {
            create: async ({ data }: any) => {
              const row = { id: 'ev-task2-1', createdAt: new Date(), ...data };
              storedEvidence.set(data.disputeId, row);
              return row;
            },
          },
          dispute: {
            update: async ({ where, data }: any) => {
              const updated = { ...storedDisputes.get(where.id), ...data };
              storedDisputes.set(where.id, updated);
              return updated;
            },
          },
          activity: {
            create: async ({ data }: any) => {
              activities.push(data);
              return data;
            },
          },
        };
        return fn(tx);
      },
    } as any,
    evidenceRepo: {
      create: async (data: any, tx: any) => tx.evidence.create({ data }),
      findByDisputeId: async (id: string) => storedEvidence.get(id) ?? null,
      hasEvidence: async (id: string) => Boolean(storedEvidence.get(id)),
      createVerification: async (data: any) => {
        const row = { id: 'ver-1', checkedAt: new Date(), ...data };
        verifications.push(row);
        return row;
      },
    } as any,
    disputeRepo: {
      findById: async (id: string) => storedDisputes.get(id) ?? null,
    } as any,
    userRepo: {
      findById: async (userId: string) => {
        if (userId === OWNER_USER.userId) return { id: userId, email: 'owner@merchant.test', role: 'MERCHANT' };
        if (userId === OTHER_USER.userId) return { id: userId, email: 'intruder@merchant.test', role: 'MERCHANT' };
        if (userId === ADMIN_USER.userId) return { id: userId, email: 'admin@disputex.com', role: 'ADMIN' };
        return null;
      },
    } as any,
    activitySvc: {
      createActivity: async (disputeId: string, action: string, description: string) => {
        const row = { disputeId, action, description, createdAt: new Date() };
        activities.push(row);
        return row;
      },
    } as any,
    storageSvc: {
      uploadFileDetailed: async (_buf: Buffer, fileName: string, mimeType: string) => {
        uploadCalls += 1;
        const resourceType = mimeType === 'application/pdf' ? 'raw' : 'image';
        const publicId = `disputex/evidence/${fileName}`;
        const deliveryType = 'authenticated';
        return {
          url: buildAssetReference(deliveryType, resourceType, publicId),
          publicId,
          resourceType,
          deliveryType,
          format: mimeType === 'application/pdf' ? 'pdf' : mimeType.split('/')[1].replace('jpeg', 'jpg'),
        };
      },
      cleanupOrphanUpload: async () => {},
      getSignedDeliveryUrlFromMetadata: (asset: any, ttlSeconds = 300) => {
        const expiresAtEpoch = Math.floor(Date.now() / 1000) + ttlSeconds;
        return {
          signedUrl: `https://api.cloudinary.com/v1_1/demo/${asset.resourceType}/download?public_id=${encodeURIComponent(asset.publicId)}&type=${asset.deliveryType}&expires_at=${expiresAtEpoch}&signature=signed`,
          expiresAt: new Date(expiresAtEpoch * 1000).toISOString(),
          ttlSeconds,
        };
      },
      getSignedDeliveryUrl: (u: string) => u,
      downloadFileBuffer: async () => validPngBuffer(),
    } as any,
    malwareScanner: {
      scan: async () => ({ clean: true, engine: 'mock-scanner', scannedAt: new Date() }),
    },
  };

  return {
    deps,
    storedEvidence,
    storedDisputes,
    verifications,
    activities,
    getUploadCalls: () => uploadCalls,
  };
}

test('Task 2: rejects unauthorized merchant access on upload, signed retrieval, and verification (403)', async () => {
  const { deps, getUploadCalls } = createTask2TestHarness();
  const service = createEvidenceService(deps);

  await assert.rejects(
    () =>
      service.uploadEvidence(
        DISPUTE_ID,
        { buffer: validPngBuffer(), originalname: 'photo.png', mimetype: 'image/png', size: validPngBuffer().length },
        OTHER_USER
      ),
    (err: any) => err.statusCode === 403 && err.code === 'FORBIDDEN'
  );
  assert.equal(getUploadCalls(), 0);

  await service.uploadEvidence(
    DISPUTE_ID,
    { buffer: validPngBuffer(), originalname: 'photo.png', mimetype: 'image/png', size: validPngBuffer().length },
    OWNER_USER
  );

  await assert.rejects(
    () => service.getSignedEvidenceAccess(DISPUTE_ID, OTHER_USER),
    (err: any) => err.statusCode === 403 && err.code === 'FORBIDDEN'
  );

  await assert.rejects(
    () => service.verifyEvidenceIntegrity(DISPUTE_ID, OTHER_USER),
    (err: any) => err.statusCode === 403 && err.code === 'FORBIDDEN'
  );
});

test('Task 2: JPEG, PNG, WebP, and PDF uploads use authenticated delivery and store non-secret references without /s--', async () => {
  const cases = [
    { name: 'a.jpg', mime: 'image/jpeg', buf: validJpegBuffer(), expectedResource: 'image' },
    { name: 'b.png', mime: 'image/png', buf: validPngBuffer(), expectedResource: 'image' },
    { name: 'c.webp', mime: 'image/webp', buf: validWebpBuffer(), expectedResource: 'image' },
    { name: 'd.pdf', mime: 'application/pdf', buf: validPdfBuffer(), expectedResource: 'raw' },
  ];

  for (const c of cases) {
    const { deps, storedEvidence, storedDisputes } = createTask2TestHarness();
    const service = createEvidenceService(deps);

    const res = await service.uploadEvidence(
      DISPUTE_ID,
      { buffer: c.buf, originalname: c.name, mimetype: c.mime, size: c.buf.length },
      OWNER_USER
    );
    const ev = storedEvidence.get(DISPUTE_ID);
    const disp = storedDisputes.get(DISPUTE_ID);

    assert.equal(res.deliveryType, 'authenticated');
    assert.equal((res as any).evidenceUrl, undefined);
    assert.equal(ev.resourceType, c.expectedResource);
    assert.equal(ev.deliveryType, 'authenticated');
    assert.ok(ev.fileUrl.startsWith(`cloudinary://authenticated/${c.expectedResource}/`));
    assert.ok(!ev.fileUrl.includes('/s--'));
    assert.ok(!/^https?:\/\//i.test(ev.fileUrl));
    assert.equal(disp.evidenceUrl, ev.fileUrl);
  }
});

test('Task 2: allows owning merchant and ADMIN to obtain short-lived signed URL with 300s TTL for authenticated and private assets', async () => {
  const { deps, storedEvidence } = createTask2TestHarness();
  const service = createEvidenceService(deps);
  const png = validPngBuffer();

  const uploadRes = await service.uploadEvidence(
    DISPUTE_ID,
    { buffer: png, originalname: 'photo.png', mimetype: 'image/png', size: png.length },
    OWNER_USER
  );
  assert.equal(uploadRes.deliveryType, 'authenticated');

  const ownerAccess = await service.getSignedEvidenceAccess(DISPUTE_ID, OWNER_USER);
  assert.equal(ownerAccess.hasEvidence, true);
  assert.equal(ownerAccess.isLegacy, false);
  assert.equal(ownerAccess.ttlSeconds, 300);
  assert.ok(ownerAccess.evidenceUrl?.includes('type=authenticated'));
  assert.ok(ownerAccess.evidenceUrl?.includes('expires_at='));

  const adminAccess = await service.getSignedEvidenceAccess(DISPUTE_ID, ADMIN_USER);
  assert.equal(adminAccess.hasEvidence, true);
  assert.equal(adminAccess.ttlSeconds, 300);
  assert.ok(adminAccess.evidenceUrl?.includes('signature='));

  // Backward compatibility: existing `private` evidence remains accessible
  storedEvidence.get(DISPUTE_ID).deliveryType = 'private';
  const legacyPrivateAccess = await service.getSignedEvidenceAccess(DISPUTE_ID, OWNER_USER);
  assert.equal(legacyPrivateAccess.isLegacy, false);
  assert.ok(legacyPrivateAccess.evidenceUrl?.includes('type=private'));
});

test('Task 2: signed URL generator sets 300s TTL for authenticated and private assets without URL parsing', () => {
  const { v2: cloudinary } = require('cloudinary');
  const prevConfig = cloudinary.config();
  cloudinary.config({
    cloud_name: 'demo_cloud',
    api_key: 'test_key',
    api_secret: 'test_secret_not_real',
  });

  try {
    for (const deliveryType of ['authenticated', 'private'] as const) {
      const beforeEpoch = Math.floor(Date.now() / 1000);
      const res = storageService.getSignedDeliveryUrlFromMetadata({
        publicId: 'disputex/evidence/sample',
        resourceType: 'image',
        deliveryType,
        format: 'png',
        mimeType: 'image/png',
      });
      const parsed = new URL(res.signedUrl);
      const expiresAtParam = Number(parsed.searchParams.get('expires_at'));

      assert.equal(res.ttlSeconds, 300);
      assert.ok(expiresAtParam >= beforeEpoch + 299 && expiresAtParam <= beforeEpoch + 305);
      assert.equal(parsed.searchParams.get('type'), deliveryType);
      assert.ok(parsed.searchParams.get('signature'));
    }
  } finally {
    cloudinary.config(prevConfig);
  }
});

test('Task 2: cleanupOrphanUpload passes deliveryType for both authenticated and private assets', async () => {
  const { v2: cloudinary } = require('cloudinary');
  const originalDestroy = cloudinary.uploader.destroy;
  const destroyCalls: Array<{ publicId: string; options: any }> = [];

  cloudinary.uploader.destroy = async (publicId: string, options: any) => {
    destroyCalls.push({ publicId, options });
    return { result: 'ok' };
  };

  try {
    await storageService.cleanupOrphanUpload('disputex/evidence/img', 'image', 'authenticated');
    await storageService.cleanupOrphanUpload('disputex/evidence/doc.pdf', 'raw', 'private');

    assert.equal(destroyCalls.length, 2);
    assert.deepEqual(destroyCalls[0], {
      publicId: 'disputex/evidence/img',
      options: { resource_type: 'image', type: 'authenticated' },
    });
    assert.deepEqual(destroyCalls[1], {
      publicId: 'disputex/evidence/doc.pdf',
      options: { resource_type: 'raw', type: 'private' },
    });
  } finally {
    cloudinary.uploader.destroy = originalDestroy;
  }
});

test('Task 2: downloadFileBuffer never passes cloudinary:// references to fetch()', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  (globalThis as any).fetch = async () => {
    fetchCalled = true;
    throw new Error('fetch should not be called');
  };

  try {
    await assert.rejects(
      () => storageService.downloadFileBuffer('cloudinary://authenticated/image/disputex/evidence/test'),
      (err: any) => err.code === 'EVIDENCE_URL_MISSING'
    );
    await assert.rejects(
      () =>
        storageService.downloadFileBuffer({
          fileUrl: 'cloudinary://upload/image/disputex/evidence/test',
          publicId: null,
          deliveryType: 'upload',
        }),
      (err: any) => err.code === 'EVIDENCE_URL_MISSING'
    );
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Task 2: rejects spoofed MIME types and invalid magic-byte signatures before upload or DB write', async () => {
  const { deps, getUploadCalls, storedEvidence } = createTask2TestHarness();
  const service = createEvidenceService(deps);

  const spoofedPng = validPdfBuffer('pretending-to-be-png');
  assert.equal(detectFileMimeFromBytes(spoofedPng), 'application/pdf');
  assert.match(
    validateEvidenceFile({ buffer: spoofedPng, originalname: 'fake.png', mimetype: 'image/png', size: spoofedPng.length }) || '',
    /does not match declared MIME type/
  );

  await assert.rejects(
    () =>
      service.uploadEvidence(
        DISPUTE_ID,
        { buffer: spoofedPng, originalname: 'fake.png', mimetype: 'image/png', size: spoofedPng.length },
        OWNER_USER
      ),
    (err: any) => err.statusCode === 400 && err.code === 'INVALID_FILE'
  );

  const scriptBytes = Buffer.from('#!/bin/sh\nrm -rf /', 'utf8');
  assert.equal(detectFileMimeFromBytes(scriptBytes), null);
  await assert.rejects(
    () =>
      service.uploadEvidence(
        DISPUTE_ID,
        { buffer: scriptBytes, originalname: 'evil.pdf', mimetype: 'application/pdf', size: scriptBytes.length },
        OWNER_USER
      ),
    (err: any) => err.statusCode === 400 && err.code === 'INVALID_FILE'
  );

  assert.equal(getUploadCalls(), 0);
  assert.equal(storedEvidence.size, 0);
});

test('Task 2: rejects malware-positive uploads before Cloudinary upload or DB persistence', async () => {
  const { deps, getUploadCalls, storedEvidence } = createTask2TestHarness();
  deps.malwareScanner = {
    scan: async () => ({ clean: false, engine: 'clamav-instream', threat: 'Win.Test.EICAR_HDB-1', scannedAt: new Date() }),
  };
  const service = createEvidenceService(deps);
  const png = validPngBuffer();

  await assert.rejects(
    () =>
      service.uploadEvidence(
        DISPUTE_ID,
        { buffer: png, originalname: 'infected.png', mimetype: 'image/png', size: png.length },
        OWNER_USER
      ),
    (err: any) => err.statusCode === 422 && err.code === 'MALWARE_DETECTED'
  );

  assert.equal(getUploadCalls(), 0);
  assert.equal(storedEvidence.size, 0);
});

test('Task 2: fails closed in production when ClamAV is unconfigured or unreachable', async () => {
  const unconfiguredProdScanner = createMalwareScanner({ nodeEnv: 'production', clamavHost: '' });
  await assert.rejects(
    () => unconfiguredProdScanner.scan(validPngBuffer(), 'photo.png'),
    (err: any) => err.statusCode === 503 && err.code === 'MALWARE_SCAN_UNAVAILABLE'
  );

  const unreachableProdScanner = createMalwareScanner({
    nodeEnv: 'production',
    clamavHost: '127.0.0.1',
    clamavPort: 1,
    timeoutMs: 300,
  });
  await assert.rejects(
    () => unreachableProdScanner.scan(validPngBuffer(), 'photo.png'),
    (err: any) => err.statusCode === 503 && err.code === 'MALWARE_SCAN_UNAVAILABLE'
  );

  const { deps, getUploadCalls, storedEvidence } = createTask2TestHarness();
  deps.malwareScanner = unconfiguredProdScanner;
  const service = createEvidenceService(deps);

  await assert.rejects(
    () =>
      service.uploadEvidence(
        DISPUTE_ID,
        { buffer: validPngBuffer(), originalname: 'photo.png', mimetype: 'image/png', size: validPngBuffer().length },
        OWNER_USER
      ),
    (err: any) => err.statusCode === 503 && err.code === 'MALWARE_SCAN_UNAVAILABLE'
  );
  assert.equal(getUploadCalls(), 0);
  assert.equal(storedEvidence.size, 0);
});

test('Task 2: legacy public evidenceUrl is never exposed, while authenticated and private rows are recognized by sanitizer', async () => {
  const { deps, storedDisputes } = createTask2TestHarness();
  storedDisputes.get(DISPUTE_ID).evidenceUrl = 'https://res.cloudinary.com/demo/image/upload/v1/legacy.png';
  const service = createEvidenceService(deps);

  const access = await service.getSignedEvidenceAccess(DISPUTE_ID, OWNER_USER);
  assert.equal(access.hasEvidence, true);
  assert.equal(access.isLegacy, true);
  assert.equal(access.evidenceUrl, null);

  const sanitizedLegacy = sanitizeDisputeForResponse(storedDisputes.get(DISPUTE_ID));
  assert.equal((sanitizedLegacy as any).evidenceUrl, undefined);
  assert.equal(sanitizedLegacy.hasEvidence, true);
  assert.equal(sanitizedLegacy.isLegacyEvidence, true);
  assert.equal(sanitizedLegacy.hasPrivateEvidence, false);

  for (const deliveryType of ['authenticated', 'private']) {
    const sanitizedRestricted = sanitizeDisputeForResponse({
      id: DISPUTE_ID,
      evidenceUrl: `cloudinary://${deliveryType}/image/sample`,
      evidence: { id: 'ev-1', deliveryType },
    });
    assert.equal((sanitizedRestricted as any).evidenceUrl, undefined);
    assert.equal(sanitizedRestricted.hasEvidence, true);
    assert.equal(sanitizedRestricted.isLegacyEvidence, false);
    assert.equal(sanitizedRestricted.hasPrivateEvidence, true);
  }
});

test('Task 2: authenticated-file SHA-256 verification downloads via signed metadata', async () => {
  const { deps } = createTask2TestHarness();
  const png = validPngBuffer();
  let downloadedTarget: any = null;
  deps.storageSvc.downloadFileBuffer = async (target: any) => {
    downloadedTarget = target;
    return png;
  };

  const service = createEvidenceService(deps);
  await service.uploadEvidence(
    DISPUTE_ID,
    { buffer: png, originalname: 'photo.png', mimetype: 'image/png', size: png.length },
    OWNER_USER
  );

  const verifyRes = await service.verifyEvidenceIntegrity(DISPUTE_ID, OWNER_USER);
  assert.equal(verifyRes.status, 'VERIFIED');
  assert.equal(verifyRes.verified, true);
  assert.equal(verifyRes.actualHash, createHash('sha256').update(png).digest('hex'));
  assert.equal(downloadedTarget.deliveryType, 'authenticated');
  assert.ok(downloadedTarget.publicId.startsWith('disputex/evidence/'));
});
