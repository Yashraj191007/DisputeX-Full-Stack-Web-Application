-- Additive migration for immutable Evidence and EvidenceVerification tables.
-- Preserves existing Dispute rows and legacy Dispute.evidenceUrl values without inventing hashes.

CREATE TYPE "VerificationOutcome" AS ENUM ('VERIFIED', 'MISMATCH');

CREATE TABLE "Evidence" (
    "id" TEXT NOT NULL,
    "disputeId" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "sha256Hash" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Evidence_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EvidenceVerification" (
    "id" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "expectedHash" TEXT NOT NULL,
    "actualHash" TEXT NOT NULL,
    "outcome" "VerificationOutcome" NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvidenceVerification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Evidence_disputeId_key" ON "Evidence"("disputeId");

ALTER TABLE "Evidence"
    ADD CONSTRAINT "Evidence_disputeId_fkey"
    FOREIGN KEY ("disputeId") REFERENCES "Dispute"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "EvidenceVerification"
    ADD CONSTRAINT "EvidenceVerification_evidenceId_fkey"
    FOREIGN KEY ("evidenceId") REFERENCES "Evidence"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Enforce database-level immutability: reject every UPDATE and DELETE on Evidence and EvidenceVerification.
-- Note: Dispute table remains updatable for status transitions and timestamps.
CREATE OR REPLACE FUNCTION prevent_evidence_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Evidence records are immutable: % operations are forbidden on table "%"', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_evidence_immutable
    BEFORE UPDATE OR DELETE ON "Evidence"
    FOR EACH ROW
    EXECUTE FUNCTION prevent_evidence_mutation();

CREATE TRIGGER trg_evidence_verification_immutable
    BEFORE UPDATE OR DELETE ON "EvidenceVerification"
    FOR EACH ROW
    EXECUTE FUNCTION prevent_evidence_mutation();

