import { Request, Response, NextFunction } from 'express';
import { DisputeStatus } from '@prisma/client';
import prisma from '../utils/prisma';
import { sendSuccess, sanitizeDisputeForResponse } from '../utils/response';
import { parsePagination } from '../interfaces/request.interface';
import { disputeRepository } from '../repositories/dispute.repository';
import { AppError } from '../interfaces/error.interface';

const VALID_DISPUTE_STATUSES: DisputeStatus[] = ['OPEN', 'UNDER_REVIEW', 'WON', 'LOST', 'ESCALATED'];

export const getAdminStats = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);

    const [
      statusCounts,
      totalMerchants,
      recentDisputes,
      recentActivities,
      dailyBuckets,
    ] = await Promise.all([
      disputeRepository.countByStatus(),
      prisma.merchant.count(),
      prisma.dispute.findMany({
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          merchant: true,
          evidence: { select: { id: true, deliveryType: true, scanStatus: true, createdAt: true } },
        },
      }),
      prisma.activity.findMany({
        take: 10,
        orderBy: { createdAt: 'desc' },
        include: { dispute: { select: { id: true, reason: true, merchant: { select: { name: true } } } } },
      }),
      prisma.$queryRaw<Array<{ day: Date; count: bigint | number }>>`
        SELECT DATE_TRUNC('day', "createdAt") AS day, COUNT(*)::int AS count
        FROM "Dispute"
        WHERE "createdAt" >= ${sevenDaysAgo}
        GROUP BY DATE_TRUNC('day', "createdAt")
        ORDER BY day ASC
      `,
    ]);

    const countsByStatus: Record<DisputeStatus, number> = {
      OPEN: 0,
      UNDER_REVIEW: 0,
      ESCALATED: 0,
      WON: 0,
      LOST: 0,
    };
    let totalDisputes = 0;
    for (const row of statusCounts as Array<{ status: DisputeStatus; _count: { _all: number } }>) {
      const n = Number(row._count?._all ?? 0);
      countsByStatus[row.status] = n;
      totalDisputes += n;
    }

    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const casesByDay: { name: string; cases: number }[] = [];
    const dayKeyToEntry = new Map<string, { name: string; cases: number }>();
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      d.setHours(0, 0, 0, 0);
      const entry = { name: days[d.getDay()], cases: 0 };
      casesByDay.push(entry);
      dayKeyToEntry.set(d.toISOString().slice(0, 10), entry);
    }

    for (const bucket of dailyBuckets) {
      const key = new Date(bucket.day).toISOString().slice(0, 10);
      const entry = dayKeyToEntry.get(key);
      if (entry) {
        entry.cases += Number(bucket.count ?? 0);
      }
    }

    return sendSuccess(res, 200, {
      data: {
        stats: {
          disputes: {
            total: totalDisputes,
            open: countsByStatus.OPEN,
            underReview: countsByStatus.UNDER_REVIEW,
            escalated: countsByStatus.ESCALATED,
            won: countsByStatus.WON,
            lost: countsByStatus.LOST,
          },
          merchants: {
            total: totalMerchants,
          },
        },
        recentDisputes: recentDisputes.map((d: any) => sanitizeDisputeForResponse(d)),
        recentActivities,
        casesByDay,
      },
    });
  } catch (error) {
    return next(error);
  }
};

export const getAllMerchantsAdmin = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);

    const [merchants, total] = await Promise.all([
      prisma.merchant.findMany({
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { disputes: true } } },
      }),
      prisma.merchant.count(),
    ]);

    return res.status(200).json({
      status: 'success',
      data: merchants,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return next(error);
  }
};

export const getAllDisputesAdmin = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { status, merchantId } = req.query;
    const { page, limit, skip } = parsePagination(req.query);

    const where: any = {};
    if (status) {
      const statusStr = Array.isArray(status) ? String(status[0]) : String(status);
      if (!VALID_DISPUTE_STATUSES.includes(statusStr as DisputeStatus)) {
        throw new AppError('Invalid status filter.', 400, 'INVALID_STATUS');
      }
      where.status = statusStr as DisputeStatus;
    }
    if (merchantId) where.merchantId = merchantId;

    const [disputes, total] = await Promise.all([
      prisma.dispute.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          merchant: true,
          evidence: { select: { id: true, deliveryType: true, scanStatus: true, createdAt: true } },
        },
      }),
      prisma.dispute.count({ where }),
    ]);

    return res.status(200).json({
      status: 'success',
      data: disputes.map((d: any) => sanitizeDisputeForResponse(d)),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return next(error);
  }
};

export const getAuditLogsAdmin = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);

    const [logs, total] = await Promise.all([
      prisma.activity.findMany({
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.activity.count(),
    ]);

    const formattedLogs = logs.map((log: any) => ({
      id: log.id,
      action: log.action,
      entityType: 'Dispute',
      entityId: log.disputeId,
      details: { description: log.description },
      createdAt: log.createdAt,
    }));

    return res.status(200).json({
      status: 'success',
      data: formattedLogs,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return next(error);
  }
};

export const globalSearchAdmin = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = (req.query.q as string || '').trim();
    if (!q) {
      return res.status(200).json({
        status: 'success',
        data: { disputes: [], merchants: [], activities: [], notifications: [] }
      });
    }

    const ALL_STATUSES: DisputeStatus[] = ['OPEN', 'UNDER_REVIEW', 'WON', 'LOST', 'ESCALATED'];
    const statusMatches = ALL_STATUSES.filter(s =>
      s.toLowerCase().includes(q.toLowerCase())
    );

    const [disputes, merchants, activities, notifications] = await Promise.all([
      prisma.dispute.findMany({
        where: {
          OR: [
            { id: { contains: q, mode: 'insensitive' } },
            { reason: { contains: q, mode: 'insensitive' } },
            { merchant: { name: { contains: q, mode: 'insensitive' } } },
            { merchant: { contactEmail: { contains: q, mode: 'insensitive' } } },
            ...(statusMatches.length > 0 ? [{ status: { in: statusMatches } }] : [])
          ]
        },
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          merchant: { select: { id: true, name: true, contactEmail: true } },
          evidence: { select: { id: true, deliveryType: true, scanStatus: true, createdAt: true } },
        }
      }),
      prisma.merchant.findMany({
        where: {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { contactEmail: { contains: q, mode: 'insensitive' } },
            { businessId: { contains: q, mode: 'insensitive' } }
          ]
        },
        take: 5,
        orderBy: { createdAt: 'desc' }
      }),
      prisma.activity.findMany({
        where: {
          OR: [
            { action: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } }
          ]
        },
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          dispute: { select: { id: true, reason: true } }
        }
      }),
      prisma.notification.findMany({
        where: {
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
            { type: { contains: q, mode: 'insensitive' } }
          ]
        },
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          merchant: { select: { name: true } }
        }
      })
    ]);

    return res.status(200).json({
      status: 'success',
      data: {
        disputes: disputes.map((d: any) => sanitizeDisputeForResponse(d)),
        merchants,
        activities,
        notifications
      }
    });
  } catch (error) {
    return next(error);
  }
};

