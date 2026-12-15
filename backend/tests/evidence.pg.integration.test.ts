import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createEvidenceService } from '../services/evidence.service';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

test(
  'PostgreSQL immutability triggers enforce update refusal, deletion refusal, and tamper detection',
  { skip: !TEST_DATABASE_URL ? 'TEST_DATABASE_URL is not set; skipping PostgreSQL trigger integration tests.' : false },
  async (t) => {
    if (process.env.DATABASE_URL && TEST_DATABASE_URL === process.env.DATABASE_URL) {
      throw new Error(
        'Safety guard triggered: TEST_DATABASE_URL must be a dedicated test database and must not equal DATABASE_URL.'
      );
    }
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: TEST_DATABASE_URL });
    const schemaName = `test_immutable_evidence_${Date.now()}`;
    const client = await pool.connect();

    try {
      await client.query(`CREATE SCHEMA "${schemaName}"`);
      await client.query(`SET search_path TO "${schemaName}"`);

      // Create minimal prerequisite Dispute & Activity tables matching schema.prisma
      await client.query(`
        CREATE TYPE "DisputeStatus" AS ENUM ('OPEN', 'UNDER_REVIEW', 'WON', 'LOST', 'ESCALATED');
        CREATE TABLE "Dispute" (
          "id" TEXT PRIMARY KEY,
          "merchantId" TEXT NOT NULL,
          "amount" DOUBLE PRECISION NOT NULL,
          "currency" TEXT NOT NULL DEFAULT 'USD',
          "reason" TEXT NOT NULL,
          "status" "DisputeStatus" NOT NULL DEFAULT 'OPEN',
          "evidenceUrl" TEXT,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE "Activity" (
          "id" TEXT PRIMARY KEY,
          "disputeId" TEXT NOT NULL REFERENCES "Dispute"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
          "action" TEXT NOT NULL,
          "description" TEXT NOT NULL,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // Apply both Task 1 and Task 2 additive migrations into the isolated test schema
      const task1MigrationPath = path.resolve(
        __dirname,
        '../prisma/migrations/20261207000000_immutable_evidence/migration.sql'
      );
      const task2MigrationPath = path.resolve(
        __dirname,
        '../prisma/migrations/20261208000000_private_evidence/migration.sql'
      );
      await client.query(fs.readFileSync(task1MigrationPath, 'utf8'));
      await client.query(fs.readFileSync(task2MigrationPath, 'utf8'));

      const disputeId = randomUUID();
      const evidenceId = randomUUID();
      const originalBytes = Buffer.from('original-immutable-evidence', 'utf8');
      const originalHash = createHash('sha256').update(originalBytes).digest('hex');

      await client.query(
        `INSERT INTO "Dispute" ("id", "merchantId", "amount", "reason") VALUES ($1, $2, $3, $4)`,
        [disputeId, randomUUID(), 199.99, 'Chargeback test']
      );

      await client.query(
        `INSERT INTO "Evidence" ("id", "disputeId", "fileUrl", "sha256Hash", "fileName", "mimeType", "fileSize")
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          evidenceId,
          disputeId,
          'https://res.cloudinary.com/demo/raw/upload/v1/evidence.pdf',
          originalHash,
          'evidence.pdf',
          'application/pdf',
          originalBytes.length,
        ]
      );

      await t.test('Test 1 — Update refusal on Evidence while Dispute remains updatable', async () => {
        await assert.rejects(
          () =>
            client.query(`UPDATE "Evidence" SET "fileUrl" = $1 WHERE "id" = $2`, [
              'https://evil.example.com/tampered.pdf',
              evidenceId,
            ]),
          (err: any) => err.code === '23001' && /immutable/i.test(err.message)
        );

        const { rows } = await client.query(`SELECT "fileUrl", "sha256Hash" FROM "Evidence" WHERE "id" = $1`, [
          evidenceId,
        ]);
        assert.equal(rows[0].fileUrl, 'https://res.cloudinary.com/demo/raw/upload/v1/evidence.pdf');
        assert.equal(rows[0].sha256Hash, originalHash);

        // Ordinary Dispute status updates must still work
        await client.query(`UPDATE "Dispute" SET "status" = 'WON' WHERE "id" = $1`, [disputeId]);
        const disputeRes = await client.query(`SELECT "status" FROM "Dispute" WHERE "id" = $1`, [disputeId]);
        assert.equal(disputeRes.rows[0].status, 'WON');
      });

      await t.test('Test 2 — Delete refusal on Evidence', async () => {
        await assert.rejects(
          () => client.query(`DELETE FROM "Evidence" WHERE "id" = $1`, [evidenceId]),
          (err: any) => err.code === '23001' && /immutable/i.test(err.message)
        );

        const { rows } = await client.query(`SELECT COUNT(*)::int AS count FROM "Evidence" WHERE "id" = $1`, [
          evidenceId,
        ]);
        assert.equal(rows[0].count, 1);
      });

      await t.test('Test 3 — verifyEvidenceIntegrity detects tampering and records immutable verification + activity', async () => {
        let currentBytes = originalBytes;

        const service = createEvidenceService({
          prismaClient: {} as any,
          disputeRepo: {
            findById: async (id: string) => {
              const res = await client.query(`SELECT * FROM "Dispute" WHERE "id" = $1`, [id]);
              return res.rows[0] ?? null;
            },
          } as any,
          userRepo: {
            findById: async () => null,
          } as any,
          evidenceRepo: {
            findByDisputeId: async (id: string) => {
              const res = await client.query(`SELECT * FROM "Evidence" WHERE "disputeId" = $1`, [id]);
              return res.rows[0] ?? null;
            },
            createVerification: async (data: {
              evidenceId: string;
              expectedHash: string;
              actualHash: string;
              outcome: 'VERIFIED' | 'MISMATCH';
            }) => {
              const res = await client.query(
                `INSERT INTO "EvidenceVerification" ("id", "evidenceId", "expectedHash", "actualHash", "outcome")
                 VALUES ($1, $2, $3, $4, $5)
                 RETURNING *`,
                [randomUUID(), data.evidenceId, data.expectedHash, data.actualHash, data.outcome]
              );
              return res.rows[0];
            },
          } as any,
          activitySvc: {
            createActivity: async (dId: string, action: string, description: string) => {
              const res = await client.query(
                `INSERT INTO "Activity" ("id", "disputeId", "action", "description")
                 VALUES ($1, $2, $3, $4)
                 RETURNING *`,
                [randomUUID(), dId, action, description]
              );
              return res.rows[0];
            },
          } as any,
          storageSvc: {
            downloadFileBuffer: async () => currentBytes,
          } as any,
          malwareScanner: {
            scan: async () => ({ clean: true, engine: 'mock-scanner', scannedAt: new Date() }),
          },
        });

        // 1. Unchanged bytes -> VERIFIED
        const verifiedResult = await service.verifyEvidenceIntegrity(disputeId);
        assert.equal(verifiedResult.status, 'VERIFIED');
        assert.equal(verifiedResult.verified, true);
        assert.equal(verifiedResult.expectedHash, originalHash);
        assert.equal(verifiedResult.actualHash, originalHash);

        // 2. Modified bytes -> MISMATCH
        currentBytes = Buffer.from('tampered-immutable-evidence', 'utf8');
        const expectedTamperedHash = createHash('sha256').update(currentBytes).digest('hex');

        const mismatchResult = await service.verifyEvidenceIntegrity(disputeId);
        assert.equal(mismatchResult.status, 'MISMATCH');
        assert.equal(mismatchResult.verified, false);
        assert.equal(mismatchResult.expectedHash, originalHash);
        assert.equal(mismatchResult.actualHash, expectedTamperedHash);

        // Confirm both EvidenceVerification records exist in PostgreSQL
        const verRes = await client.query(
          `SELECT "id", "outcome", "expectedHash", "actualHash" FROM "EvidenceVerification" WHERE "evidenceId" = $1 ORDER BY "checkedAt" ASC`,
          [evidenceId]
        );
        assert.equal(verRes.rows.length, 2);
        assert.equal(verRes.rows[0].outcome, 'VERIFIED');
        assert.equal(verRes.rows[1].outcome, 'MISMATCH');

        // Verification records are also immutable (both UPDATE and DELETE refused by trigger)
        await assert.rejects(
          () =>
            client.query(`UPDATE "EvidenceVerification" SET "outcome" = 'VERIFIED' WHERE "id" = $1`, [
              verRes.rows[1].id,
            ]),
          (err: any) => err.code === '23001' && /immutable/i.test(err.message)
        );
        await assert.rejects(
          () => client.query(`DELETE FROM "EvidenceVerification" WHERE "id" = $1`, [verRes.rows[1].id]),
          (err: any) => err.code === '23001' && /immutable/i.test(err.message)
        );

        // Confirm mismatch Activity was persisted in PostgreSQL
        const actRes = await client.query(
          `SELECT "action", "description" FROM "Activity" WHERE "disputeId" = $1 AND "action" = 'EVIDENCE_INTEGRITY_MISMATCH'`,
          [disputeId]
        );
        assert.equal(actRes.rows.length, 1);

        // Confirm original Evidence row remains unchanged
        const evRow = await client.query(`SELECT "sha256Hash" FROM "Evidence" WHERE "id" = $1`, [evidenceId]);
        assert.equal(evRow.rows[0].sha256Hash, originalHash);
      });
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
      client.release();
      await pool.end();
    }
  }
);
