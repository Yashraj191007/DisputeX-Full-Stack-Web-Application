import { Response, NextFunction } from 'express';
import { evidenceService } from '../services/evidence.service';
import { sendSuccess } from '../utils/response';
import { AuthRequest } from '../middleware/auth.middleware';

export const evidenceController = {
  async uploadEvidence(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const disputeId = req.params['id'] as string;
      const file = req.file;

      if (!file) {
        return res.status(400).json({ status: 'error', message: 'No file uploaded.' });
      }

      const result = await evidenceService.uploadEvidence(disputeId, file, req.user);

      return sendSuccess(res, 200, {
        message: 'Evidence uploaded successfully.',
        data: {
          hasEvidence: result.hasEvidence,
          evidenceId: result.evidenceId,
          sha256Hash: result.sha256Hash,
          deliveryType: result.deliveryType,
          scanStatus: result.scanStatus,
        },
      });
    } catch (error) {
      return next(error);
    }
  },

  async getEvidence(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const disputeId = req.params['id'] as string;
      const result = await evidenceService.getSignedEvidenceAccess(disputeId, req.user!);

      return sendSuccess(res, 200, {
        ...(result.message && { message: result.message }),
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  },

  async verifyEvidence(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const disputeId = req.params['id'] as string;
      const result = await evidenceService.verifyEvidenceIntegrity(disputeId, req.user);

      return sendSuccess(res, 200, {
        message: result.message,
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  },
};
