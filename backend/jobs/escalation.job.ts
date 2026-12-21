import prisma from '../utils/prisma';
import { BACKEND_CONSTANTS } from '../utils/constants';

const ESCALATION_LOCK_ID = 9021001;

export interface EscalationJobOptions {
  prismaClient?: typeof prisma;
  batchSize?: number;
  now?: Date;
  useAdvisoryLock?: boolean;
}

export interface EscalationJobSummary {
  scanned: number;
  escalated: number;
  skippedConcurrent: number;
  skippedLock: boolean;
}

/**
 * Atomically escalates overdue OPEN disputes in bounded batches using
 * `WHERE id = ? AND status = 'OPEN'` compare-and-set and bulk Activity/Notification writes.
 */
export async function runEscalationJob(
  options: EscalationJobOptions = {}
): Promise<EscalationJobSummary> {
  const db = options.prismaClient ?? prisma;
  const batchSize = options.batchSize ?? 200;
  const now = options.now ?? new Date();
  const useAdvisoryLock = options.useAdvisoryLock ?? true;

  const cutoff = new Date(now.getTime());
  cutoff.setDate(cutoff.getDate() - BACKEND_CONSTANTS.ESCALATION_THRESHOLD_DAYS);

  const summary: EscalationJobSummary = {
    scanned: 0,
    escalated: 0,
    skippedConcurrent: 0,
    skippedLock: false,
  };

  let lockAcquired = false;

  try {
    if (useAdvisoryLock && typeof db.$queryRaw === 'function') {
      const lockRows = (await db.$queryRaw`
        SELECT pg_try_advisory_lock(${ESCALATION_LOCK_ID}) AS locked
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
          createdAt: { lt: cutoff },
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
            where: { id: dispute.id, status: 'OPEN' },
            data: { status: 'ESCALATED' },
          });
          if (updated.count === 1) {
            claimed.push(dispute);
          }
        }

        if (claimed.length > 0) {
          await tx.activity.createMany({
            data: claimed.map((d) => ({
              disputeId: d.id,
              action: 'ESCALATED',
              description: 'Dispute was escalated due to lack of response within 7 days.',
            })),
          });

          await tx.notification.createMany({
            data: claimed.map((d) => ({
              merchantId: d.merchantId,
              type: 'escalated',
              title: `Dispute ${d.id} escalated`,
              description:
                'This dispute was escalated because no evidence was submitted before the deadline.',
            })),
          });
        }

        return claimed.length;
      });

      summary.escalated += batchClaimed;
      summary.skippedConcurrent += candidates.length - batchClaimed;

      if (candidates.length < batchSize || batchClaimed === 0) {
        break;
      }
    }

    if (summary.escalated > 0) {
      console.log(`[Job] Escalated ${summary.escalated} overdue dispute(s).`);
    }
    return summary;
  } catch (error) {
    console.error('[Job] Error in escalationJob:', error);
    throw error;
  } finally {
    if (lockAcquired && typeof db.$queryRaw === 'function') {
      await db.$queryRaw`SELECT pg_advisory_unlock(${ESCALATION_LOCK_ID})`.catch(() => {});
    }
  }
}

export const escalationJob = async () => {
  try {
    return await runEscalationJob();
  } catch {
    return undefined;
  }
};
