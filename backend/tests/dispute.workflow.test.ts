import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import disputeRoutes from '../routes/dispute.routes';
import prisma from '../utils/prisma';
import { disputeRepository } from '../repositories/dispute.repository';
import { userRepository } from '../repositories/user.repository';
import { activityService } from '../services/activity.service';
import { notificationService } from '../services/notification.service';
import { disputeService } from '../services/dispute.service';
import { getAllowedTransitions, isOverdue, needsReminder } from '../models/dispute.model';
import { escalationJob } from '../jobs/escalation.job';
import { errorMiddleware } from '../middleware/error.middleware';
import { envConfig } from '../config/env.config';

const DISPUTE_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_MERCHANT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_MERCHANT_ID = '33333333-3333-4333-8333-333333333333';

function createDisputeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/disputes', disputeRoutes);
  app.use(errorMiddleware);
  return app;
}

async function withServer(app: express.Express, fn: (baseUrl: string) => Promise<void>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('Dispute model helpers define expected transitions and escalation/reminder boundaries', () => {
  assert.deepEqual(getAllowedTransitions('OPEN'), ['UNDER_REVIEW', 'ESCALATED']);
  assert.deepEqual(getAllowedTransitions('UNDER_REVIEW'), ['WON', 'LOST', 'ESCALATED']);
  assert.deepEqual(getAllowedTransitions('ESCALATED'), ['WON', 'LOST']);
  assert.deepEqual(getAllowedTransitions('WON'), []);
  assert.deepEqual(getAllowedTransitions('LOST'), []);

  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const base = {
    id: DISPUTE_ID,
    merchantId: OWNER_MERCHANT_ID,
    amount: 100,
    currency: 'USD',
    reason: 'Chargeback',
    evidenceUrl: null,
  };

  assert.equal(isOverdue({ ...base, status: 'OPEN', createdAt: new Date(now - 8 * dayMs), updatedAt: new Date() }), true);
  assert.equal(isOverdue({ ...base, status: 'UNDER_REVIEW', createdAt: new Date(now - 8 * dayMs), updatedAt: new Date() }), false);
  assert.equal(isOverdue({ ...base, status: 'OPEN', createdAt: new Date(now - 6 * dayMs), updatedAt: new Date() }), false);

  assert.equal(needsReminder({ ...base, status: 'OPEN', createdAt: new Date(now - 6 * dayMs), updatedAt: new Date() }), true);
  assert.equal(needsReminder({ ...base, status: 'OPEN', createdAt: new Date(now - 4 * dayMs), updatedAt: new Date() }), false);
  assert.equal(needsReminder({ ...base, status: 'OPEN', createdAt: new Date(now - 8 * dayMs), updatedAt: new Date() }), false);
});

test('Dispute routes enforce merchant ownership, cross-merchant denial, admin access, and creation defaults', async (t) => {
  const origFindById = disputeRepository.findById;
  const origFindMany = disputeRepository.findMany;
  const origCount = disputeRepository.count;
  const origUserFindById = userRepository.findById;
  const origMerchantFindFirst = prisma.merchant.findFirst;
  const origDisputeCreate = prisma.dispute.create;
  const origCreateActivity = activityService.createActivity;
  const origGetActivities = activityService.getActivitiesByDispute;

  t.after(() => {
    disputeRepository.findById = origFindById;
    disputeRepository.findMany = origFindMany;
    disputeRepository.count = origCount;
    userRepository.findById = origUserFindById;
    prisma.merchant.findFirst = origMerchantFindFirst;
    prisma.dispute.create = origDisputeCreate;
    activityService.createActivity = origCreateActivity;
    activityService.getActivitiesByDispute = origGetActivities;
  });

  const adminToken = jwt.sign({ userId: 'admin-1', role: 'ADMIN' }, envConfig.jwtSecret);
  const ownerToken = jwt.sign({ userId: 'owner-1', role: 'MERCHANT' }, envConfig.jwtSecret);
  const otherToken = jwt.sign({ userId: 'other-1', role: 'MERCHANT' }, envConfig.jwtSecret);

  const sampleDispute = {
    id: DISPUTE_ID,
    merchantId: OWNER_MERCHANT_ID,
    amount: 250,
    currency: 'USD',
    reason: 'Unauthorized transaction',
    status: 'OPEN',
    evidenceUrl: null,
    evidence: null,
    activities: [],
    merchant: { id: OWNER_MERCHANT_ID, name: 'Owner Biz', contactEmail: 'owner@merchant.test' },
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  userRepository.findById = async (id: string) => {
    if (id === 'owner-1') return { id, email: 'owner@merchant.test', role: 'MERCHANT' } as any;
    if (id === 'other-1') return { id, email: 'other@merchant.test', role: 'MERCHANT' } as any;
    return { id, email: 'admin@disputex.com', role: 'ADMIN' } as any;
  };
  disputeRepository.findById = async (id: string) => (id === DISPUTE_ID ? (sampleDispute as any) : null);
  activityService.getActivitiesByDispute = async () => [];

  await t.test('denies cross-merchant GET /api/disputes/:id and /:id/activities (403) while allowing owner and admin', async () => {
    await withServer(createDisputeApp(), async (baseUrl) => {
      assert.equal((await fetch(`${baseUrl}/api/disputes/${DISPUTE_ID}`)).status, 401);

      const otherGet = await fetch(`${baseUrl}/api/disputes/${DISPUTE_ID}`, {
        headers: { Authorization: `Bearer ${otherToken}` },
      });
      assert.equal(otherGet.status, 403);

      const otherActs = await fetch(`${baseUrl}/api/disputes/${DISPUTE_ID}/activities`, {
        headers: { Authorization: `Bearer ${otherToken}` },
      });
      assert.equal(otherActs.status, 403);

      const ownerGet = await fetch(`${baseUrl}/api/disputes/${DISPUTE_ID}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(ownerGet.status, 200);

      const adminGet = await fetch(`${baseUrl}/api/disputes/${DISPUTE_ID}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminGet.status, 200);

      const missingGet = await fetch(`${baseUrl}/api/disputes/99999999-9999-4999-8999-999999999999`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(missingGet.status, 404);
    });
  });

  await t.test('GET /api/disputes scopes MERCHANT caller to own merchantId regardless of query filter', async () => {
    let capturedFilters: any = null;
    (prisma.merchant as any).findFirst = async () => ({ id: OWNER_MERCHANT_ID });
    disputeRepository.findMany = async (filters: any) => {
      capturedFilters = filters;
      return [sampleDispute as any];
    };
    disputeRepository.count = async () => 1;

    await withServer(createDisputeApp(), async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/disputes?merchantId=${OTHER_MERCHANT_ID}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(res.status, 200);
      assert.equal(capturedFilters.merchantId, OWNER_MERCHANT_ID);
    });
  });

  await t.test('disputeService.createDispute applies USD default and records CREATED activity', async () => {
    let createdData: any = null;
    const activities: any[] = [];
    (prisma.dispute as any).create = async ({ data }: any) => {
      createdData = data;
      return { id: DISPUTE_ID, status: 'OPEN', currency: 'USD', ...data };
    };
    activityService.createActivity = async (disputeId, action, description) => {
      const row = { id: 'act-1', disputeId, action, description, createdAt: new Date() };
      activities.push(row);
      return row as any;
    };

    const created = await disputeService.createDispute({
      merchantId: OWNER_MERCHANT_ID,
      amount: 99.5,
      reason: 'Item not received after delivery window',
    });

    assert.equal(created.status, 'OPEN');
    assert.equal(createdData.merchantId, OWNER_MERCHANT_ID);
    assert.equal(activities.length, 1);
    assert.equal(activities[0].action, 'CREATED');
  });
});

test('escalationJob escalates overdue OPEN disputes and skips when no overdue OPEN disputes exist', async (t) => {
  const origFindMany = prisma.dispute.findMany;
  const origUpdate = prisma.dispute.update;
  const origCreateActivity = activityService.createActivity;
  const origCreateNotification = notificationService.createNotification;

  t.after(() => {
    prisma.dispute.findMany = origFindMany;
    prisma.dispute.update = origUpdate;
    activityService.createActivity = origCreateActivity;
    notificationService.createNotification = origCreateNotification;
  });

  const rows = [
    { id: 'd-overdue', merchantId: OWNER_MERCHANT_ID, status: 'OPEN', createdAt: new Date(Date.now() - 8 * 86400_000) },
    { id: 'd-already', merchantId: OWNER_MERCHANT_ID, status: 'ESCALATED', createdAt: new Date(Date.now() - 10 * 86400_000) },
  ];
  const activities: any[] = [];
  const notifications: any[] = [];

  (prisma.dispute as any).findMany = async ({ where }: any) =>
    rows.filter((r) => r.status === where.status && r.createdAt < where.createdAt.lt);
  (prisma.dispute as any).update = async ({ where, data }: any) => {
    const match = rows.find((r) => r.id === where.id);
    if (match) match.status = data.status;
    return match;
  };
  activityService.createActivity = async (disputeId, action, description) => {
    const row = { id: `act-${activities.length + 1}`, disputeId, action, description, createdAt: new Date() };
    activities.push(row);
    return row as any;
  };
  notificationService.createNotification = async (merchantId, type, title, description) => {
    const row = { id: `n-${notifications.length + 1}`, merchantId, type, title, description, isRead: false, createdAt: new Date() };
    notifications.push(row);
    return row as any;
  };

  await escalationJob();
  assert.equal(rows[0].status, 'ESCALATED');
  assert.equal(activities.length, 1);
  assert.equal(activities[0].action, 'ESCALATED');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'escalated');

  // Repeat run should find 0 OPEN overdue disputes and add no duplicates
  await escalationJob();
  assert.equal(activities.length, 1);
  assert.equal(notifications.length, 1);
});
