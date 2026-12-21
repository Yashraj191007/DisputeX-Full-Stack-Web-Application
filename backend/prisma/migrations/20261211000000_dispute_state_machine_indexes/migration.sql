-- Additive migration for Task 3: idempotent reminder tracking and scalability indexes.
-- Preserves all existing rows and Task 1/2 immutability triggers.

ALTER TABLE "Dispute"
    ADD COLUMN "lastRemindedAt" TIMESTAMP(3);

CREATE INDEX "Merchant_contactEmail_idx" ON "Merchant"("contactEmail");

CREATE INDEX "Dispute_status_createdAt_idx" ON "Dispute"("status", "createdAt");
CREATE INDEX "Dispute_merchantId_createdAt_idx" ON "Dispute"("merchantId", "createdAt");
CREATE INDEX "Dispute_createdAt_idx" ON "Dispute"("createdAt");
CREATE INDEX "Dispute_status_lastRemindedAt_createdAt_idx" ON "Dispute"("status", "lastRemindedAt", "createdAt");

CREATE INDEX "Notification_merchantId_isRead_createdAt_idx" ON "Notification"("merchantId", "isRead", "createdAt");

CREATE INDEX "Activity_disputeId_createdAt_idx" ON "Activity"("disputeId", "createdAt");
