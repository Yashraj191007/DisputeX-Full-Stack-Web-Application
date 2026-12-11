import { Response, NextFunction } from 'express';
import { disputeService } from '../services/dispute.service';
import { activityService } from '../services/activity.service';
import { evidenceService } from '../services/evidence.service';
import { disputeRepository } from '../repositories/dispute.repository';
import { userRepository } from '../repositories/user.repository';
import prisma from '../utils/prisma';
import { AppDisputeStatus } from '../types/app.types';
import { sendSuccess, sendPaginated, sanitizeDisputeForResponse } from '../utils/response';
import { parsePagination } from '../interfaces/request.interface';
import { AppError } from '../interfaces/error.interface';
import { AuthRequest, authorizeDisputeAccess } from '../middleware/auth.middleware';

const VALID_STATUSES: AppDisputeStatus[] = ['OPEN', 'UNDER_REVIEW', 'WON', 'LOST', 'ESCALATED'];

export const disputeController = {
  async createDispute(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { merchantId, amount, currency, reason } = req.body;
      const dispute = await disputeService.createDispute({
        merchantId,
        amount: parseFloat(amount),
        currency: currency || 'USD',
        reason,
      });
      return sendSuccess(res, 201, {
        message: 'Dispute created successfully.',
        data: { dispute: sanitizeDisputeForResponse(dispute) },
      });
    } catch (error) {
      return next(error);
    }
  },

  async getDisputes(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const merchantId = Array.isArray(req.query.merchantId) ? req.query.merchantId[0] : req.query.merchantId;
      const status = Array.isArray(req.query.status) ? req.query.status[0] : req.query.status;
      const { page, limit, skip } = parsePagination(req.query);

      const filters: any = {};
      if (req.user?.role === 'MERCHANT') {
        const dbUser = await userRepository.findById(req.user.userId);
        const ownMerchant = dbUser
          ? await prisma.merchant.findFirst({ where: { contactEmail: dbUser.email }, select: { id: true } })
          : null;
        if (!ownMerchant) {
          return sendPaginated(res, [], page, limit, 0);
        }
        filters.merchantId = ownMerchant.id;
      } else if (merchantId) {
        filters.merchantId = merchantId as string;
      }

      if (status !== undefined && status !== '') {
        if (!VALID_STATUSES.includes(status as AppDisputeStatus)) {
          throw new AppError('Invalid status value.', 400, 'INVALID_STATUS');
        }
        filters.status = status as AppDisputeStatus;
      }

      const [disputes, total] = await Promise.all([
        disputeRepository.findMany(filters, { skip, take: limit }),
        disputeRepository.count(filters),
      ]);

      return sendPaginated(
        res,
        disputes.map((d: any) => sanitizeDisputeForResponse(d)),
        page,
        limit,
        total
      );
    } catch (error) {
      return next(error);
    }
  },

  async getDisputeById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const id = req.params.id as string;
      const dispute = await disputeRepository.findById(id);
      if (!dispute) throw new AppError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');

      await authorizeDisputeAccess(req.user, dispute);

      return sendSuccess(res, 200, { data: { dispute: sanitizeDisputeForResponse(dispute) } });
    } catch (error) {
      return next(error);
    }
  },

  async updateDisputeStatus(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { status } = req.body;
      if (!VALID_STATUSES.includes(status as AppDisputeStatus)) {
        throw new AppError('Invalid status value.', 400, 'INVALID_STATUS');
      }
      const dispute = await disputeService.updateDisputeStatus(
        req.params['id'] as string,
        status as AppDisputeStatus,
        req.user
      );
      return sendSuccess(res, 200, {
        message: 'Dispute status updated.',
        data: { dispute: sanitizeDisputeForResponse(dispute) },
      });
    } catch (error) {
      return next(error);
    }
  },

  async uploadEvidence(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      if (!req.file) {
        throw new AppError('No file uploaded.', 400, 'NO_FILE');
      }
      const result = await evidenceService.uploadEvidence(req.params['id'] as string, req.file, req.user);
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

  async getDisputeActivities(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const id = req.params['id'] as string;
      const dispute = await disputeRepository.findById(id);
      if (!dispute) throw new AppError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');

      await authorizeDisputeAccess(req.user, dispute);

      const activities = await activityService.getActivitiesByDispute(id);
      return sendSuccess(res, 200, { data: { activities } });
    } catch (error) {
      return next(error);
    }
  },
};
