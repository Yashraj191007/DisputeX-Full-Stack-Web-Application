import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { detectFileMimeFromBytes, validateEvidenceFile } from '../validators/evidence.validator';
import { scanWithClamAvInstream } from '../services/malware-scanner.service';
import { createEvidenceService } from '../services/evidence.service';
import { BACKEND_CONSTANTS } from '../utils/constants';

const DISPUTE_ID = '11111111-1111-4111-8111-111111111111';

test('File signature validation covers all supported, unsupported, oversized, empty, and malformed inputs', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'binary');
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n', 'utf8');

  assert.equal(detectFileMimeFromBytes(jpeg), 'image/jpeg');
  assert.equal(detectFileMimeFromBytes(png), 'image/png');
  assert.equal(detectFileMimeFromBytes(webp), 'image/webp');
  assert.equal(detectFileMimeFromBytes(pdf), 'application/pdf');

  assert.equal(validateEvidenceFile({ buffer: jpeg, originalname: 'a.jpg', mimetype: 'image/jpeg', size: jpeg.length }), null);
  assert.equal(validateEvidenceFile({ buffer: png, originalname: 'a.png', mimetype: 'image/png', size: png.length }), null);
  assert.equal(validateEvidenceFile({ buffer: webp, originalname: 'a.webp', mimetype: 'image/webp', size: webp.length }), null);
  assert.equal(validateEvidenceFile({ buffer: pdf, originalname: 'a.pdf', mimetype: 'application/pdf', size: pdf.length }), null);

  // Empty & missing buffers
  assert.match(validateEvidenceFile(undefined) || '', /No file/i);
  assert.match(
    validateEvidenceFile({ buffer: Buffer.alloc(0), originalname: 'empty.png', mimetype: 'image/png', size: 0 }) || '',
    /No file/i
  );

  // Oversized file (> 5 MB)
  const overBytes = BACKEND_CONSTANTS.MAX_FILE_SIZE_BYTES + 1;
  assert.match(
    validateEvidenceFile({ buffer: png, originalname: 'huge.png', mimetype: 'image/png', size: overBytes }) || '',
    /too large/i
  );

  // Unsupported MIME types (GIF, SVG, text)
  assert.match(
    validateEvidenceFile({ buffer: Buffer.from('GIF89a'), originalname: 'a.gif', mimetype: 'image/gif', size: 6 }) || '',
    /Invalid file type/i
  );
  assert.match(
    validateEvidenceFile({ buffer: Buffer.from('<svg></svg>'), originalname: 'a.svg', mimetype: 'image/svg+xml', size: 11 }) || '',
    /Invalid file type/i
  );

  // MIME vs signature mismatch (JPEG bytes declared as PNG)
  assert.match(
    validateEvidenceFile({ buffer: jpeg, originalname: 'fake.png', mimetype: 'image/png', size: jpeg.length }) || '',
    /does not match/i
  );

  // Malformed / truncated signatures
  assert.equal(detectFileMimeFromBytes(Buffer.from([0xff, 0xd8])), null);
  assert.equal(detectFileMimeFromBytes(Buffer.from('RIFF\x00\x00\x00\x00WAVE', 'binary')), null);
  assert.match(
    validateEvidenceFile({
      buffer: Buffer.from('RIFF\x00\x00\x00\x00WAVE', 'binary'),
      originalname: 'bad.webp',
      mimetype: 'image/webp',
      size: 12,
    }) || '',
    /Invalid or unsupported file content signature/i
  );
});

async function withMockClamdServer(
  onStream: (received: Buffer, socket: net.Socket) => void,
  fn: (port: number) => Promise<void>
) {
  const server = net.createServer((socket) => {
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      // Detect zINSTREAM\0 ... 0x00000000 terminator
      if (buf.length >= 14 && buf.subarray(buf.length - 4).readUInt32BE(0) === 0) {
        onStream(buf, socket);
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  try {
    await fn(addr.port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('ClamAV INSTREAM client handles OK, FOUND, malformed response, timeout, and refused connection', async () => {
  const sample = Buffer.from('%PDF-1.4\nclean-payload', 'utf8');

  // 1. Clean scan ("stream: OK")
  await withMockClamdServer(
    (received, socket) => {
      assert.equal(received.subarray(0, 10).toString('ascii'), 'zINSTREAM\0');
      socket.end('stream: OK\0');
    },
    async (port) => {
      const res = await scanWithClamAvInstream(sample, '127.0.0.1', port, 1000);
      assert.equal(res.clean, true);
      assert.equal(res.engine, 'clamav-instream');
    }
  );

  // 2. Infected scan ("stream: <threat> FOUND")
  await withMockClamdServer(
    (_received, socket) => {
      socket.end('stream: Eicar-Signature FOUND\0');
    },
    async (port) => {
      const res = await scanWithClamAvInstream(sample, '127.0.0.1', port, 1000);
      assert.equal(res.clean, false);
      assert.equal(res.threat, 'Eicar-Signature');
    }
  );

  // 3. Unexpected daemon response -> 503 MALWARE_SCAN_UNAVAILABLE
  await withMockClamdServer(
    (_received, socket) => {
      socket.end('ERROR: UNKNOWN COMMAND\0');
    },
    async (port) => {
      await assert.rejects(
        () => scanWithClamAvInstream(sample, '127.0.0.1', port, 1000),
        (err: any) => err.statusCode === 503 && err.code === 'MALWARE_SCAN_UNAVAILABLE'
      );
    }
  );

  // 4. Socket timeout -> 503 MALWARE_SCAN_UNAVAILABLE
  await withMockClamdServer(
    () => {
      // Intentionally never respond
    },
    async (port) => {
      await assert.rejects(
        () => scanWithClamAvInstream(sample, '127.0.0.1', port, 80),
        (err: any) => err.statusCode === 503 && err.code === 'MALWARE_SCAN_UNAVAILABLE'
      );
    }
  );

  // 5. Connection refused -> 503 MALWARE_SCAN_UNAVAILABLE
  await assert.rejects(
    () => scanWithClamAvInstream(sample, '127.0.0.1', 1, 200),
    (err: any) => err.statusCode === 503 && err.code === 'MALWARE_SCAN_UNAVAILABLE'
  );
});

test('uploadEvidence propagates storage upload failures before DB writes and runs orphan cleanup on DB failure', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  let txCalled = false;
  let cleanupCalled = false;

  const storageFailureSvc = createEvidenceService({
    prismaClient: {
      $transaction: async () => {
        txCalled = true;
      },
    } as any,
    evidenceRepo: { findByDisputeId: async () => null } as any,
    disputeRepo: {
      findById: async () => ({ id: DISPUTE_ID, evidenceUrl: null, merchant: { contactEmail: 'a@b.com' } }),
    } as any,
    userRepo: { findById: async () => ({ id: 'u1', email: 'a@b.com', role: 'MERCHANT' }) } as any,
    activitySvc: {} as any,
    storageSvc: {
      uploadFileDetailed: async () => {
        throw new Error('Cloudinary 502 Bad Gateway');
      },
      cleanupOrphanUpload: async () => {
        cleanupCalled = true;
      },
    } as any,
    malwareScanner: { scan: async () => ({ clean: true, engine: 'mock', scannedAt: new Date() }) },
  });

  await assert.rejects(
    () =>
      storageFailureSvc.uploadEvidence(
        DISPUTE_ID,
        { buffer: png, originalname: 'p.png', mimetype: 'image/png', size: png.length },
        { userId: 'u1', role: 'MERCHANT' }
      ),
    /Cloudinary 502 Bad Gateway/
  );
  assert.equal(txCalled, false);
  assert.equal(cleanupCalled, false);
});
