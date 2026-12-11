import prisma from '../utils/prisma';
import { BACKEND_CONSTANTS } from '../utils/constants';

export const activityService = {
  createActivity: async (
    disputeId: string,
    action: string,
    description: string,
    tx: Pick<typeof prisma, 'activity'> = prisma
  ) => {
    return await tx.activity.create({
      data: {
        disputeId,
        action,
        description,
      },
    });
  },

  getActivitiesByDispute: async (
    disputeId: string,
    limit: number = BACKEND_CONSTANTS.MAX_PAGE_SIZE
  ) => {
    return await prisma.activity.findMany({
      where: {
        disputeId,
      },
      orderBy: {
        createdAt: 'desc',
      },
      take: limit,
    });
  },
};
