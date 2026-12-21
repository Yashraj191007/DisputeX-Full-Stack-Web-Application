import prisma from '../utils/prisma';
import { BACKEND_CONSTANTS } from '../utils/constants';

const REMINDER_LOCK_ID = 9021002;

export interface ReminderJobOptions {
  prismaClient?: typeof prisma;
  batchSize?: number;
  now?: Date;
  useAdvisoryLock?: boolean;
}

export interface ReminderJobSummary {
  scanned: number;
  reminded: number;
  skippedConcurrent: number;
  skippedLock: boolean;
}

/**
 * Sends one reminder notification per OPEN dispute within the
 * [REMINDER_THRESHOLD_DAYS, ESCALATION_THRESHOLD_DAYS) window, using `lastRemindedAt`
 * as an atomic idempotency claim and bulk `createMany` inserts.
 */
export async function runReminderJob(
  options: ReminderJobOptions = {}
): Promise<ReminderJobSummary> {
  const db = options.prismaClient ?? prisma;
  const batchSize = options.batchSize ?? 200;
  const now = options.now ?? new Date();
  const useAdvisoryLock = options.useAdvisoryLock ?? true;

  const escalationCutoff = new Date(now.getTime());
  escalationCutoff.setDate(escalationCutoff.getDate() - BACKEND_CONSTANTS.ESCALATION_THRESHOLD_DAYS);

  const reminderCutoff = new Date(now.getTime());
  reminderCutoff.setDate(reminderCutoff.getDate() - BACKEND_CONSTANTS.REMINDER_THRESHOLD_DAYS);

  const summary: ReminderJobSummary = {
    scanned: 0,
    reminded: 0,
    skippedConcurrent: 0,
    skippedLock: false,
  };

  let lockAcquired = false;

  try {
    if (useAdvisoryLock && typeof db.$queryRaw === 'function') {
      const lockRows = (await db.$queryRaw`
        SELECT pg_try_advisory_lock(${REMINDER_LOCK_ID}) AS locked
      `) as Array<{ locked: boolean }>;
      lockAcquired = Boolean(lockRows?.[0]?.locked);
      if (!lockAcquired) {
        summary.skippedLock = true;
        return summary;
      }
    }

    while (true) {
      const candidates = await db.dispute.findMany({
        where: {
          status: 'OPEN',
          lastRemindedAt: null,
          createdAt: {
            gte: escalationCutoff,
            lte: reminderCutoff,
          },
        },
        select: { id: true, merchantId: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: batchSize,
      });

      if (candidates.length === 0) {
        break;
      }

      summary.scanned += candidates.length;

      const batchClaimed = await db.$transaction(async (tx: any) => {
        const claimed: Array<{ id: string; merchantId: string }> = [];

        for (const dispute of candidates) {
          const updated = await tx.dispute.updateMany({
            where: { id: dispute.id, status: 'OPEN', lastRemindedAt: null },
            data: { lastRemindedAt: now },
          });
          if (updated.count === 1) {
            claimed.push(dispute);
          }
        }

        if (claimed.length > 0) {
          await tx.notification.createMany({
            data: claimed.map((d) => ({
              merchantId: d.merchantId,
              type: 'reminder',
              title: `Reminder: ${d.id}`,
              description: 'Upload supporting evidence before the 7-day deadline expires.',
            })),
          });
        }

        return claimed.length;
      });

      summary.reminded += batchClaimed;
      summary.skippedConcurrent += candidates.length - batchClaimed;

      if (candidates.length < batchSize || batchClaimed === 0) {
        break;
      }
    }

    if (summary.reminded > 0) {
      console.log(`[Job] Sent ${summary.reminded} reminder(s).`);
    }
    return summary;
  } catch (error) {
    console.error('[Job] Error in reminderJob:', error);
    throw error;
  } finally {
    if (lockAcquired && typeof db.$queryRaw === 'function') {
      await db.$queryRaw`SELECT pg_advisory_unlock(${REMINDER_LOCK_ID})`.catch(() => {});
    }
  }
}

export const reminderJob = async () => {
  try {
    return await runReminderJob();
  } catch {
    return undefined;
  }
};
