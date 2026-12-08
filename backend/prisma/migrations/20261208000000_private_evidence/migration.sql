-- Additive migration for Task 2: private Cloudinary delivery metadata and pre-persist scan metadata.
-- Preserves existing Evidence rows and Task 1 immutability triggers without modifying or resetting data.

ALTER TABLE "Evidence"
    ADD COLUMN "publicId" TEXT,
    ADD COLUMN "resourceType" TEXT,
    ADD COLUMN "deliveryType" TEXT NOT NULL DEFAULT 'upload',
    ADD COLUMN "format" TEXT,
    ADD COLUMN "scanStatus" TEXT NOT NULL DEFAULT 'CLEAN',
    ADD COLUMN "scannedAt" TIMESTAMP(3);
