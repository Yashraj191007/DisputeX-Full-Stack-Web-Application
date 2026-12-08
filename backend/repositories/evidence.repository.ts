import prisma from '../utils/prisma';

export interface CreateEvidenceInput {
  disputeId: string;
  fileUrl: string;
  sha256Hash: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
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

  async getEvidenceUrl(disputeId: string): Promise<string | null> {
    const evidence = await prisma.evidence.findUnique({
      where: { disputeId },
      select: { fileUrl: true },
    });
    if (evidence?.fileUrl) {
      return evidence.fileUrl;
    }

    // Legacy fallback for disputes created before the Evidence table existed
    const dispute = await prisma.dispute.findUnique({
      where: { id: disputeId },
      select: { evidenceUrl: true },
    });
    return dispute?.evidenceUrl ?? null;
  },

  async hasEvidence(disputeId: string): Promise<boolean> {
    const url = await this.getEvidenceUrl(disputeId);
    return !!url;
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
