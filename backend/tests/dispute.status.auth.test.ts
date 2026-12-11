import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import disputeRoutes from '../routes/dispute.routes';
import { disputeService } from '../services/dispute.service';
import { errorMiddleware } from '../middleware/error.middleware';
import { envConfig } from '../config/env.config';

const DISPUTE_ID = '11111111-1111-4111-8111-111111111111';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/disputes', disputeRoutes);
  app.use(errorMiddleware);
  return app;
}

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

test('PATCH /api/disputes/:id/status authorization', async (t) => {
  const originalUpdateStatus = disputeService.updateDisputeStatus;
  let updateCalls = 0;

  disputeService.updateDisputeStatus = async (id: string, status: any) => {
    updateCalls += 1;
    return {
      id,
      merchantId: '22222222-2222-4222-8222-222222222222',
      amount: 100,
      currency: 'USD',
      reason: 'Chargeback',
      status,
      evidenceUrl: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  };

  t.after(() => {
    disputeService.updateDisputeStatus = originalUpdateStatus;
  });

  const adminToken = jwt.sign({ userId: 'admin-1', role: 'ADMIN' }, envConfig.jwtSecret);
  const merchantToken = jwt.sign({ userId: 'merchant-1', role: 'MERCHANT' }, envConfig.jwtSecret);

  await t.test('ADMIN successfully updates a dispute status (200)', async () => {
    updateCalls = 0;
    await withServer(createTestApp(), async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/disputes/${DISPUTE_ID}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ status: 'WON' }),
      });

      assert.equal(res.status, 200);
      const body: any = await res.json();
      assert.equal(body.status, 'success');
      assert.equal(body.data.dispute.status, 'WON');
      assert.equal(updateCalls, 1);
    });
  });

  await t.test('MERCHANT cannot update a dispute status (403) and service is not invoked', async () => {
    updateCalls = 0;
    await withServer(createTestApp(), async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/disputes/${DISPUTE_ID}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${merchantToken}`,
        },
        body: JSON.stringify({ status: 'WON' }),
      });

      assert.equal(res.status, 403);
      const body: any = await res.json();
      assert.equal(body.status, 'error');
      assert.equal(updateCalls, 0);
    });
  });

  await t.test('Unauthenticated request cannot update a dispute status (401) and service is not invoked', async () => {
    updateCalls = 0;
    await withServer(createTestApp(), async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/disputes/${DISPUTE_ID}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: 'WON' }),
      });

      assert.equal(res.status, 401);
      const body: any = await res.json();
      assert.equal(body.status, 'error');
      assert.equal(updateCalls, 0);
    });
  });
});
