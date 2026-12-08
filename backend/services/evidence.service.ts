import { createHash } from 'crypto';
import prisma from '../utils/prisma';
import { evidenceRepository } from '../repositories/evidence.repository';
import { disputeRepository } from '../repositories/dispute.repository';
import { activityService } from './activity.service';
import { storageService } from '../storage/storage.service';
import { validateEvidenceFile } from '../validators/evidence.validator';
import { AppError } from '../interfaces/error.interface';

export type UploadedFile = {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
};

export interface EvidenceUploadResult {
  evidenceUrl: string;
  sha256Hash: string;
  evidenceId: string;
}

export interface EvidenceVerificationResult {
  status: 'VERIFIED' | 'MISMATCH' | 'UNVERIFIED_LEGACY';
  verified: boolean;
  disputeId: string;
  evidenceId?: string;
  expectedHash?: string;
  actualHash?: string;
  checkedAt?: Date;
  evidenceUrl?: string;
  message: string;
}

export interface EvidenceServiceDeps {
  prismaClient: typeof prisma;
  evidenceRepo: typeof evidenceRepository;
  disputeRepo: typeof disputeRepository;
  activitySvc: typeof activityService;
  storageSvc: typeof storageService;
}

export function computeSha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function createEvidenceService(deps: EvidenceServiceDeps) {
  return {
    /**
     * Computes SHA-256 from original uploaded bytes, uploads to Cloudinary,
     * and atomically persists the immutable Evidence record + Dispute compatibility URL.
     */
    async uploadEvidence(disputeId: string, file: UploadedFile): Promise<EvidenceUploadResult> {
      const fileError = validateEvidenceFile(file);
      if (fileError) {
        throw new AppError(fileError, 400, 'INVALID_FILE');
      }

      const dispute = await deps.disputeRepo.findById(disputeId);
      if (!dispute) {
        throw new AppError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');
      }

      const existingEvidence = await deps.evidenceRepo.findByDisputeId(disputeId);
      if (existingEvidence || dispute.evidenceUrl) {
        throw new AppError(
          'Evidence has already been uploaded for this dispute and cannot be altered.',
          403,
          'EVIDENCE_ALREADY_EXISTS'
        );
      }

      const sha256Hash = computeSha256(file.buffer);
      const safeFileName = file.originalname.replace(/\s+/g, '_');
      const filePath = `disputes/${disputeId}/evidence_${Date.now()}_${safeFileName}`;

      const uploaded = await deps.storageSvc.uploadFileDetailed(
        file.buffer,
        filePath,
        file.mimetype
      );

      try {
        const evidence = await deps.prismaClient.$transaction(async (tx: any) => {
          const created = await deps.evidenceRepo.create(
            {
              disputeId,
              fileUrl: uploaded.url,
              sha256Hash,
              fileName: file.originalname,
              mimeType: file.mimetype,
              fileSize: file.size,
            },
            tx
          );

          await tx.dispute.update({
            where: { id: disputeId },
            data: { evidenceUrl: uploaded.url, status: 'UNDER_REVIEW' },
          });

          await tx.activity.create({
            data: {
              disputeId,
              action: 'EVIDENCE_UPLOADED',
              description: `Immutable evidence "${file.originalname}" uploaded (SHA-256: ${sha256Hash}).`,
            },
          });

          return created;
        });

        return {
          evidenceUrl: uploaded.url,
          sha256Hash,
          evidenceId: evidence.id,
        };
      } catch (error: any) {
        // Clean up the newly uploaded orphan asset if DB persistence failed
        try {
          await deps.storageSvc.cleanupOrphanUpload(uploaded.publicId, uploaded.resourceType);
        } catch {
          // Do not mask the primary persistence error
        }

        if (error?.code === 'P2002') {
          throw new AppError(
            'Evidence has already been uploaded for this dispute and cannot be altered.',
            403,
            'EVIDENCE_ALREADY_EXISTS'
          );
        }

        throw error;
      }
    },

    /**
     * Re-downloads the stored evidence bytes, recomputes SHA-256, compares against
     * the immutable Evidence.sha256Hash, and records an append-only EvidenceVerification row.
     */
    async verifyEvidenceIntegrity(disputeId: string): Promise<EvidenceVerificationResult> {
      const dispute = await deps.disputeRepo.findById(disputeId);
      if (!dispute) {
        throw new AppError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');
      }

      const evidence = await deps.evidenceRepo.findByDisputeId(disputeId);
      if (!evidence) {
        if (dispute.evidenceUrl) {
          return {
            status: 'UNVERIFIED_LEGACY',
            verified: false,
            disputeId,
            evidenceUrl: dispute.evidenceUrl,
            message:
              'Legacy evidence exists without an original SHA-256 hash and cannot be verified.',
          };
        }
        throw new AppError('No evidence found for this dispute.', 404, 'EVIDENCE_NOT_FOUND');
      }

      const fileBuffer = await deps.storageSvc.downloadFileBuffer(evidence.fileUrl);
      const actualHash = computeSha256(fileBuffer);
      const isMatch = actualHash === evidence.sha256Hash;
      const outcome: 'VERIFIED' | 'MISMATCH' = isMatch ? 'VERIFIED' : 'MISMATCH';

      const verification = await deps.evidenceRepo.createVerification({
        evidenceId: evidence.id,
        expectedHash: evidence.sha256Hash,
        actualHash,
        outcome,
      });

      if (!isMatch) {
        await deps.activitySvc.createActivity(
          disputeId,
          'EVIDENCE_INTEGRITY_MISMATCH',
          `Integrity mismatch detected for evidence "${evidence.fileName}". Expected SHA-256 ${evidence.sha256Hash}, got ${actualHash}.`
        );
      }

      return {
        status: outcome,
        verified: isMatch,
        disputeId,
        evidenceId: evidence.id,
        expectedHash: evidence.sha256Hash,
        actualHash,
        checkedAt: verification.checkedAt,
        message: isMatch
          ? 'Evidence integrity verified: SHA-256 hash matches.'
          : 'Evidence integrity mismatch detected: stored file hash does not match original SHA-256.',
      };
    },

    /** Returns the current evidence URL for a dispute, or null */
    async getEvidenceUrl(disputeId: string): Promise<string | null> {
      const url = await deps.evidenceRepo.getEvidenceUrl(disputeId);
      if (!url) return null;
      return deps.storageSvc.getSignedDeliveryUrl(url);
    },

    /** Returns evidence metadata and latest verification status for a dispute */
    async getEvidenceMetadata(disputeId: string) {
      return deps.evidenceRepo.findByDisputeId(disputeId);
    },

    /** Returns true if evidence has been submitted for a dispute */
    async hasEvidence(disputeId: string): Promise<boolean> {
      return deps.evidenceRepo.hasEvidence(disputeId);
    },
  };
}

export const evidenceService = createEvidenceService({
  prismaClient: prisma,
  evidenceRepo: evidenceRepository,
  disputeRepo: disputeRepository,
  activitySvc: activityService,
  storageSvc: storageService,
});
