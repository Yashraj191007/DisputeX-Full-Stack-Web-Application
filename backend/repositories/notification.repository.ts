import prisma from '../utils/prisma';
import { BACKEND_CONSTANTS } from '../utils/constants';

export const notificationRepository = {
  async create(data: {
    merchantId: string;
    type: string;
    title: string;
    description: string;
  }) {
    return prisma.notification.create({ data });
  },

  async findByMerchant(
    merchantId?: string,
    isRead?: boolean,
    pagination: { skip?: number; take?: number } = {}
  ) {
    const where: any = {};
    if (merchantId && merchantId !== '00000000-0000-0000-0000-000000000000') where.merchantId = merchantId;
    if (isRead !== undefined) where.isRead = isRead;
    return prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: pagination.skip ?? 0,
      take: pagination.take ?? BACKEND_CONSTANTS.MAX_PAGE_SIZE,
    });
  },

  async markAsRead(id: string) {
    return prisma.notification.update({ where: { id }, data: { isRead: true } });
  },

  async markAllAsRead(merchantId: string) {
    return prisma.notification.updateMany({
      where: { merchantId, isRead: false },
      data: { isRead: true },
    });
  },

  async countUnread(merchantId?: string) {
    const where: any = { isRead: false };
    if (merchantId && merchantId !== '00000000-0000-0000-0000-000000000000') where.merchantId = merchantId;
    return prisma.notification.count({
      where,
    });
  },
};
