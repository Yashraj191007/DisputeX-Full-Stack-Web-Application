import prisma from '../utils/prisma';

export interface CreateEvidenceInput {
  disputeId: string;
  fileUrl: string;
  publicId: string;
  resourceType: string;
  deliveryType: string;
  format: string;
  sha256Hash: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  scanStatus: string;
  scannedAt: Date;
}

export interface CreateVerificationInput {
  evidenceId: string;
  expectedHash: string;
  actualHash: string;
  outcome: 'VERIFIED' | 'MISMATCH';
}

export const evidenceRepository = {
  /**
   * Append-only creation of an immutable Evidence record.
   * No update or delete methods exist on this repository.
   */
  async create(data: CreateEvidenceInput, tx: any = prisma) {
    return tx.evidence.create({
      data,
    });
  },

  async findByDisputeId(disputeId: string) {
    return prisma.evidence.findUnique({
      where: { disputeId },
      include: {
        verifications: {
          orderBy: { checkedAt: 'desc' },
          take: 1,
        },
      },
    });
  },

  async hasEvidence(disputeId: string): Promise<boolean> {
    const [evidence, dispute] = await Promise.all([
      prisma.evidence.findUnique({ where: { disputeId }, select: { id: true } }),
      prisma.dispute.findUnique({ where: { id: disputeId }, select: { evidenceUrl: true } }),
    ]);
    return Boolean(evidence || dispute?.evidenceUrl);
  },

  /**
   * Append-only creation of an EvidenceVerification audit record.
   */
  async createVerification(data: CreateVerificationInput, tx: any = prisma) {
    return tx.evidenceVerification.create({
      data,
    });
  },
};
