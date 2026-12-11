import { createHash } from 'crypto';
import prisma from '../utils/prisma';
import { evidenceRepository } from '../repositories/evidence.repository';
import { disputeRepository } from '../repositories/dispute.repository';
import { userRepository } from '../repositories/user.repository';
import { activityService } from './activity.service';
import { storageService, isRestrictedDeliveryType } from '../storage/storage.service';
import { malwareScannerService, MalwareScanner } from './malware-scanner.service';
import { validateEvidenceFile } from '../validators/evidence.validator';
import { authorizeDisputeAccess, AuthUser } from '../middleware/auth.middleware';
import { AppError } from '../interfaces/error.interface';

export type UploadedFile = {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
};

export interface EvidenceUploadResult {
  hasEvidence: boolean;
  evidenceId: string;
  sha256Hash: string;
  deliveryType: string;
  scanStatus: string;
}

export interface SignedEvidenceAccessResult {
  hasEvidence: boolean;
  isLegacy: boolean;
  evidenceId?: string | null;
  evidenceUrl: string | null;
  expiresAt: string | null;
  ttlSeconds?: number;
  sha256Hash?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  fileSize?: number | null;
  scanStatus?: string | null;
  scannedAt?: Date | null;
  createdAt?: Date | null;
  latestVerification?: any;
  message?: string;
}

export interface EvidenceVerificationResult {
  status: 'VERIFIED' | 'MISMATCH' | 'UNVERIFIED_LEGACY';
  verified: boolean;
  disputeId: string;
  evidenceId?: string;
  expectedHash?: string;
  actualHash?: string;
  checkedAt?: Date;
  message: string;
}

export interface EvidenceServiceDeps {
  prismaClient: typeof prisma;
  evidenceRepo: typeof evidenceRepository;
  disputeRepo: typeof disputeRepository;
  userRepo: Pick<typeof userRepository, 'findById'>;
  activitySvc: typeof activityService;
  storageSvc: typeof storageService;
  malwareScanner: MalwareScanner;
}

export function computeSha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function createEvidenceService(deps: EvidenceServiceDeps) {
  return {
    /**
     * Authorizes user, validates file magic bytes & size, scans for malware,
     * computes SHA-256, uploads as Cloudinary `authenticated`, and persists immutable Evidence.
     * Never returns a permanent Cloudinary URL.
     */
    async uploadEvidence(
      disputeId: string,
      file: UploadedFile,
      actor?: AuthUser
    ): Promise<EvidenceUploadResult> {
      const dispute = await deps.disputeRepo.findById(disputeId);
      if (!dispute) {
        throw new AppError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');
      }

      if (actor) {
        await authorizeDisputeAccess(actor, dispute, deps.userRepo);
      }

      const fileError = validateEvidenceFile(file);
      if (fileError) {
        throw new AppError(fileError, 400, 'INVALID_FILE');
      }

      const existingEvidence = await deps.evidenceRepo.findByDisputeId(disputeId);
      if (existingEvidence || dispute.evidenceUrl) {
        throw new AppError(
          'Evidence has already been uploaded for this dispute and cannot be altered.',
          403,
          'EVIDENCE_ALREADY_EXISTS'
        );
      }

      if (dispute.status === 'WON' || dispute.status === 'LOST') {
        throw new AppError(
          `Cannot upload evidence for a dispute in terminal status ${dispute.status}.`,
          409,
          'INVALID_STATUS_TRANSITION'
        );
      }

      // Scan original bytes BEFORE Cloudinary upload or DB persistence
      const scanResult = await deps.malwareScanner.scan(file.buffer, file.originalname);
      if (!scanResult.clean) {
        throw new AppError(
          `Upload rejected: malware detected (${scanResult.threat || 'unknown threat'}).`,
          422,
          'MALWARE_DETECTED'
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
              publicId: uploaded.publicId,
              resourceType: uploaded.resourceType,
              deliveryType: uploaded.deliveryType,
              format: uploaded.format,
              sha256Hash,
              fileName: file.originalname,
              mimeType: file.mimetype,
              fileSize: file.size,
              scanStatus: 'CLEAN',
              scannedAt: scanResult.scannedAt,
            },
            tx
          );

          const nextStatus = dispute.status === 'OPEN' ? 'UNDER_REVIEW' : dispute.status;
          if (typeof tx.dispute?.updateMany === 'function') {
            const updatedDisputes = await tx.dispute.updateMany({
              where: { id: disputeId, status: dispute.status },
              data: { evidenceUrl: uploaded.url, status: nextStatus },
            });
            if (updatedDisputes.count === 0) {
              throw new AppError(
                'Dispute status changed concurrently during evidence upload.',
                409,
                'CONCURRENT_STATE_CHANGE'
              );
            }
          } else {
            await tx.dispute.update({
              where: { id: disputeId },
              data: { evidenceUrl: uploaded.url, status: nextStatus },
            });
          }

          await tx.activity.create({
            data: {
              disputeId,
              action: 'EVIDENCE_UPLOADED',
              description: `Private immutable evidence "${file.originalname}" uploaded (SHA-256: ${sha256Hash}).`,
            },
          });

          return created;
        });

        return {
          hasEvidence: true,
          evidenceId: evidence.id,
          sha256Hash,
          deliveryType: uploaded.deliveryType,
          scanStatus: 'CLEAN',
        };
      } catch (error: any) {
        try {
          await deps.storageSvc.cleanupOrphanUpload(
            uploaded.publicId,
            uploaded.resourceType,
            uploaded.deliveryType
          );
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
     * Authorizes the caller for the specific dispute and returns a short-lived signed URL
     * for private evidence. Never returns legacy public URLs.
     */
    async getSignedEvidenceAccess(
      disputeId: string,
      actor: AuthUser
    ): Promise<SignedEvidenceAccessResult> {
      const dispute = await deps.disputeRepo.findById(disputeId);
      if (!dispute) {
        throw new AppError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');
      }

      await authorizeDisputeAccess(actor, dispute, deps.userRepo);

      const evidence = await deps.evidenceRepo.findByDisputeId(disputeId);
      if (!evidence) {
        if (dispute.evidenceUrl) {
          return {
            hasEvidence: true,
            isLegacy: true,
            evidenceId: null,
            evidenceUrl: null,
            expiresAt: null,
            message:
              'Legacy evidence is unavailable through private signed delivery and requires secure migration.',
          };
        }
        return {
          hasEvidence: false,
          isLegacy: false,
          evidenceId: null,
          evidenceUrl: null,
          expiresAt: null,
        };
      }

      if (!isRestrictedDeliveryType(evidence.deliveryType) || !evidence.publicId) {
        return {
          hasEvidence: true,
          isLegacy: true,
          evidenceId: evidence.id,
          evidenceUrl: null,
          expiresAt: null,
          sha256Hash: evidence.sha256Hash,
          fileName: evidence.fileName,
          mimeType: evidence.mimeType,
          fileSize: evidence.fileSize,
          createdAt: evidence.createdAt,
          latestVerification: evidence.verifications?.[0] ?? null,
          message:
            'Legacy non-private evidence cannot be served through private signed delivery and requires migration.',
        };
      }

      const signed = deps.storageSvc.getSignedDeliveryUrlFromMetadata({
        publicId: evidence.publicId,
        resourceType: evidence.resourceType || (evidence.mimeType === 'application/pdf' ? 'raw' : 'image'),
        deliveryType: evidence.deliveryType,
        format: evidence.format,
        mimeType: evidence.mimeType,
      });

      return {
        hasEvidence: true,
        isLegacy: false,
        evidenceId: evidence.id,
        evidenceUrl: signed.signedUrl,
        expiresAt: signed.expiresAt,
        ttlSeconds: signed.ttlSeconds,
        sha256Hash: evidence.sha256Hash,
        fileName: evidence.fileName,
        mimeType: evidence.mimeType,
        fileSize: evidence.fileSize,
        scanStatus: evidence.scanStatus,
        scannedAt: evidence.scannedAt,
        createdAt: evidence.createdAt,
        latestVerification: evidence.verifications?.[0] ?? null,
      };
    },

    /**
     * Re-downloads the stored evidence bytes (via short-lived signed URL when restricted),
     * recomputes SHA-256, compares against Evidence.sha256Hash, and records EvidenceVerification.
     */
    async verifyEvidenceIntegrity(
      disputeId: string,
      actor?: AuthUser
    ): Promise<EvidenceVerificationResult> {
      const dispute = await deps.disputeRepo.findById(disputeId);
      if (!dispute) {
        throw new AppError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');
      }

      if (actor) {
        await authorizeDisputeAccess(actor, dispute, deps.userRepo);
      }

      const evidence = await deps.evidenceRepo.findByDisputeId(disputeId);
      if (!evidence) {
        if (dispute.evidenceUrl) {
          return {
            status: 'UNVERIFIED_LEGACY',
            verified: false,
            disputeId,
            message:
              'Legacy evidence exists without an original SHA-256 hash and cannot be verified.',
          };
        }
        throw new AppError('No evidence found for this dispute.', 404, 'EVIDENCE_NOT_FOUND');
      }

      const fileBuffer = await deps.storageSvc.downloadFileBuffer(evidence);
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
  userRepo: userRepository,
  activitySvc: activityService,
  storageSvc: storageService,
  malwareScanner: malwareScannerService,
});
