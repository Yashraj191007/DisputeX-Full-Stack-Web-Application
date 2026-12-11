import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { runEscalationJob } from '../jobs/escalation.job';
import { runReminderJob } from '../jobs/reminder.job';
import prisma from '../utils/prisma';
import { getAdminStats, getAllDisputesAdmin } from '../controllers/admin.controller';
import '../storage/upload.service';
import { disputeController } from '../controllers/dispute.controller';
import { errorMiddleware } from '../middleware/error.middleware';

async function withServer(app: express.Express, fn: (baseUrl: string) => Promise<void>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('Task 3 escalationJob processes batches atomically and skips already-claimed disputes without duplicate logs', async () => {
  const now = new Date('2026-12-11T00:00:00.000Z');
  const tenDaysAgo = new Date('2026-12-01T00:00:00.000Z');
  const rows = [
    { id: 'd-1', merchantId: 'm-1', status: 'OPEN', createdAt: tenDaysAgo },
    { id: 'd-2', merchantId: 'm-2', status: 'OPEN', createdAt: tenDaysAgo },
    { id: 'd-3', merchantId: 'm-3', status: 'UNDER_REVIEW', createdAt: tenDaysAgo }, // simulated concurrent claim
  ];
  const activities: any[] = [];
  const notifications: any[] = [];

  const mockPrisma: any = {
    $queryRaw: async () => [{ locked: true }],
    dispute: {
      findMany: async ({ take }: any) => {
        const eligible = rows.filter((r) => r.status === 'OPEN');
        if (eligible.length === 0) return [];
        // Return a batch including d-3 to simulate race between findMany and updateMany
        return [...eligible, rows[2]].slice(0, take);
      },
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        dispute: {
          updateMany: async ({ where, data }: any) => {
            const match = rows.find((r) => r.id === where.id && r.status === where.status);
            if (!match) return { count: 0 };
            match.status = data.status;
            return { count: 1 };
          },
        },
        activity: {
          createMany: async ({ data }: any) => {
            activities.push(...data);
            return { count: data.length };
          },
        },
        notification: {
          createMany: async ({ data }: any) => {
            notifications.push(...data);
            return { count: data.length };
          },
        },
      };
      return fn(tx);
    },
  };

  const summary = await runEscalationJob({
    prismaClient: mockPrisma,
    batchSize: 10,
    now,
  });

  assert.equal(summary.skippedLock, false);
  assert.equal(summary.escalated, 2);
  assert.equal(summary.skippedConcurrent, 1);
  assert.equal(activities.length, 2);
  assert.equal(notifications.length, 2);
  assert.deepEqual(
    activities.map((a) => a.disputeId),
    ['d-1', 'd-2']
  );

  // Re-running must be idempotent (0 additional escalations)
  const rerun = await runEscalationJob({ prismaClient: mockPrisma, batchSize: 10, now });
  assert.equal(rerun.escalated, 0);
  assert.equal(activities.length, 2);
});

test('Task 3 escalationJob skips cleanly when advisory lock is held by another instance', async () => {
  let queriedDisputes = false;
  const mockPrisma: any = {
    $queryRaw: async () => [{ locked: false }],
    dispute: {
      findMany: async () => {
        queriedDisputes = true;
        return [];
      },
    },
  };

  const summary = await runEscalationJob({ prismaClient: mockPrisma });
  assert.equal(summary.skippedLock, true);
  assert.equal(summary.escalated, 0);
  assert.equal(queriedDisputes, false);
});

test('Task 3 reminderJob enforces [5d, 7d) window, claims lastRemindedAt atomically, and avoids duplicate reminders', async () => {
  const now = new Date('2026-12-11T00:00:00.000Z');
  const twoDaysAgo = new Date('2026-12-09T00:00:00.000Z');
  const sixDaysAgo = new Date('2026-12-05T00:00:00.000Z');
  const eightDaysAgo = new Date('2026-12-03T00:00:00.000Z');

  const rows: Array<{ id: string; merchantId: string; status: string; createdAt: Date; lastRemindedAt: Date | null }> = [
    { id: 'too-new', merchantId: 'm-1', status: 'OPEN', createdAt: twoDaysAgo, lastRemindedAt: null },
    { id: 'eligible-1', merchantId: 'm-1', status: 'OPEN', createdAt: sixDaysAgo, lastRemindedAt: null },
    { id: 'already-reminded', merchantId: 'm-2', status: 'OPEN', createdAt: sixDaysAgo, lastRemindedAt: sixDaysAgo },
    { id: 'overdue', merchantId: 'm-3', status: 'OPEN', createdAt: eightDaysAgo, lastRemindedAt: null },
  ];
  const notifications: any[] = [];

  const mockPrisma: any = {
    $queryRaw: async () => [{ locked: true }],
    dispute: {
      findMany: async ({ where }: any) =>
        rows.filter(
          (r) =>
            r.status === where.status &&
            r.lastRemindedAt === null &&
            r.createdAt >= where.createdAt.gte &&
            r.createdAt <= where.createdAt.lte
        ),
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        dispute: {
          updateMany: async ({ where, data }: any) => {
            const match = rows.find(
              (r) => r.id === where.id && r.status === where.status && r.lastRemindedAt === null
            );
            if (!match) return { count: 0 };
            match.lastRemindedAt = data.lastRemindedAt;
            return { count: 1 };
          },
        },
        notification: {
          createMany: async ({ data }: any) => {
            notifications.push(...data);
            return { count: data.length };
          },
        },
      };
      return fn(tx);
    },
  };

  const firstRun = await runReminderJob({ prismaClient: mockPrisma, batchSize: 10, now });
  assert.equal(firstRun.reminded, 1);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, 'Reminder: eligible-1');

  const secondRun = await runReminderJob({ prismaClient: mockPrisma, batchSize: 10, now });
  assert.equal(secondRun.reminded, 0);
  assert.equal(notifications.length, 1);
});

test('Task 3 admin stats uses SQL groupBy/aggregation instead of unbounded findMany, and validates status filter', async (t) => {
  const origGroupBy = prisma.dispute.groupBy;
  const origCount = prisma.dispute.count;
  const origQueryRaw = prisma.$queryRaw;
  const origMerchantCount = prisma.merchant.count;
  const origDisputeFindMany = prisma.dispute.findMany;
  const origActivityFindMany = prisma.activity.findMany;

  t.after(() => {
    prisma.dispute.groupBy = origGroupBy;
    prisma.dispute.count = origCount;
    prisma.$queryRaw = origQueryRaw;
    prisma.merchant.count = origMerchantCount;
    prisma.dispute.findMany = origDisputeFindMany;
    prisma.activity.findMany = origActivityFindMany;
  });

  let disputeCountCalls = 0;
  let findManyCallsWithoutTake = 0;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  (prisma.dispute as any).count = async () => {
    disputeCountCalls += 1;
    return 0;
  };
  (prisma.dispute as any).groupBy = async () => [
    { status: 'OPEN', _count: { _all: 12000 } },
    { status: 'UNDER_REVIEW', _count: { _all: 8000 } },
    { status: 'ESCALATED', _count: { _all: 500 } },
    { status: 'WON', _count: { _all: 3000 } },
    { status: 'LOST', _count: { _all: 1500 } },
  ];
  (prisma.merchant as any).count = async () => 42;
  (prisma.activity as any).findMany = async () => [];
  (prisma.dispute as any).findMany = async (args: any) => {
    if (!args?.take) findManyCallsWithoutTake += 1;
    return [];
  };
  (prisma as any).$queryRaw = async () => [{ day: today, count: 25000 }];

  const app = express();
  app.get('/stats', getAdminStats);
  app.get('/disputes', getAllDisputesAdmin);
  app.use(errorMiddleware);

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/stats`);
    assert.equal(res.status, 200);
    const body: any = await res.json();

    assert.equal(disputeCountCalls, 0);
    assert.equal(findManyCallsWithoutTake, 0);
    assert.equal(body.data.stats.disputes.total, 25000);
    assert.equal(body.data.stats.disputes.open, 12000);
    assert.equal(body.data.casesByDay.length, 7);
    assert.equal(body.data.casesByDay[6].cases, 25000);

    const invalidStatusRes = await fetch(`${baseUrl}/disputes?status=BOGUS`);
    assert.equal(invalidStatusRes.status, 400);
  });
});

test('Task 3 disputeController.getDisputes rejects invalid status query parameter with 400 INVALID_STATUS', async () => {
  const app = express();
  app.get('/disputes', (req: any, res, next) => {
    req.user = { userId: 'admin-1', role: 'ADMIN' };
    return disputeController.getDisputes(req, res, next);
  });
  app.use(errorMiddleware);

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/disputes?status=NOT_A_REAL_STATUS`);
    assert.equal(res.status, 400);
    const body: any = await res.json();
    assert.equal(body.code, 'INVALID_STATUS');
  });
});
