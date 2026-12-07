import { Request, Response, NextFunction } from 'express';
import { evidenceService } from '../services/evidence.service';
import { sendSuccess } from '../utils/response';

export const evidenceController = {
  async uploadEvidence(req: Request, res: Response, next: NextFunction) {
    try {
      const disputeId = req.params['id'] as string;
      const file = req.file;

      if (!file) {
        return res.status(400).json({ status: 'error', message: 'No file uploaded.' });
      }

      const result = await evidenceService.uploadEvidence(disputeId, file);

      return sendSuccess(res, 200, {
        message: 'Evidence uploaded successfully.',
        data: {
          evidenceUrl: result.evidenceUrl,
          sha256Hash: result.sha256Hash,
          evidenceId: result.evidenceId,
        },
      });
    } catch (error) {
      return next(error);
    }
  },

  async getEvidence(req: Request, res: Response, next: NextFunction) {
    try {
      const disputeId = req.params['id'] as string;
      const [url, metadata] = await Promise.all([
        evidenceService.getEvidenceUrl(disputeId),
        evidenceService.getEvidenceMetadata(disputeId),
      ]);

      return sendSuccess(res, 200, {
        data: {
          evidenceUrl: url,
          hasEvidence: !!url,
          sha256Hash: metadata?.sha256Hash ?? null,
          fileName: metadata?.fileName ?? null,
          mimeType: metadata?.mimeType ?? null,
          fileSize: metadata?.fileSize ?? null,
          createdAt: metadata?.createdAt ?? null,
          latestVerification: metadata?.verifications?.[0] ?? null,
        },
      });
    } catch (error) {
      return next(error);
    }
  },

  async verifyEvidence(req: Request, res: Response, next: NextFunction) {
    try {
      const disputeId = req.params['id'] as string;
      const result = await evidenceService.verifyEvidenceIntegrity(disputeId);

      return sendSuccess(res, 200, {
        message: result.message,
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  },
};
