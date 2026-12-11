import prisma from '../utils/prisma';
import { AppDisputeStatus } from '../types/app.types';
import { activityService } from './activity.service';
import { assertValidTransition } from '../models/dispute.model';
import { AppError } from '../interfaces/error.interface';
import { AuthUser } from '../middleware/auth.middleware';
import { BACKEND_CONSTANTS } from '../utils/constants';

export interface DisputeServiceDeps {
  prismaClient: typeof prisma;
  activitySvc: typeof activityService;
}

export function createDisputeService(deps: DisputeServiceDeps) {
  return {
    async createDispute(data: { merchantId: string; amount: number; currency?: string; reason: string }) {
      return deps.prismaClient.$transaction(async (tx: any) => {
        const dispute = await tx.dispute.create({
          data,
        });

        await deps.activitySvc.createActivity(
          dispute.id,
          'CREATED',
          `Dispute created for amount ${dispute.currency || 'USD'} ${dispute.amount}. Reason: ${dispute.reason}`,
          tx
        );

        return dispute;
      });
    },

    async getDisputeById(id: string) {
      return deps.prismaClient.dispute.findUnique({
        where: { id },
        include: { merchant: true },
      });
    },

    async getAllDisputes(
      filters?: { merchantId?: string; status?: AppDisputeStatus },
      limit: number = BACKEND_CONSTANTS.MAX_PAGE_SIZE
    ) {
      const where: any = {};
      if (filters?.merchantId) where.merchantId = filters.merchantId;
      if (filters?.status) where.status = filters.status;

      return deps.prismaClient.dispute.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: { merchant: true },
        take: limit,
      });
    },

    /**
     * Atomically validates and applies a dispute status transition using an optimistic
     * compare-and-set (`WHERE id = ? AND status = currentStatus`) inside a transaction
     * and records the corresponding Activity entry in the same transaction.
     */
    async updateDisputeStatus(id: string, status: AppDisputeStatus, actor?: AuthUser) {
      return deps.prismaClient.$transaction(async (tx: any) => {
        const current = await tx.dispute.findUnique({
          where: { id },
        });

        if (!current) {
          throw new AppError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');
        }

        const currentStatus = current.status as AppDisputeStatus;
        if (currentStatus === status) {
          return current;
        }

        assertValidTransition(currentStatus, status);

        const updateResult = await tx.dispute.updateMany({
          where: { id, status: currentStatus as any },
          data: { status: status as any },
        });

        if (updateResult.count === 0) {
          throw new AppError(
            'Dispute status was modified concurrently. Please retry.',
            409,
            'CONCURRENT_STATE_CHANGE'
          );
        }

        const actorSuffix = actor ? ` by ${actor.role} (${actor.userId})` : '';
        await deps.activitySvc.createActivity(
          id,
          'STATUS_UPDATED',
          `Dispute status updated from ${currentStatus} to ${status}${actorSuffix}`,
          tx
        );

        return tx.dispute.findUnique({ where: { id } });
      });
    },
  };
}

export const disputeService = createDisputeService({
  prismaClient: prisma,
  activitySvc: activityService,
});
