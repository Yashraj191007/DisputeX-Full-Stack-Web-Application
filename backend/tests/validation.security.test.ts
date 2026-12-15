import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { validate } from '../middleware/validation.middleware';
import { errorMiddleware } from '../middleware/error.middleware';
import { loginSchema, registerSchema } from '../validators/auth.validator';
import { createMerchantSchema } from '../validators/merchant.validator';
import {
  createDisputeSchema,
  updateDisputeStatusSchema,
  getDisputeByIdSchema,
  listDisputesSchema,
} from '../validators/dispute.validator';
import {
  getNotificationsSchema,
  markNotificationReadSchema,
  markAllNotificationsReadSchema,
} from '../validators/notification.validator';

function makeValidatedApp() {
  const app = express();
  app.use(express.json());
  const ok = (_req: express.Request, res: express.Response) => res.status(200).json({ status: 'ok' });

  app.post('/auth/login', validate(loginSchema), ok);
  app.post('/auth/register', validate(registerSchema), ok);
  app.post('/merchants', validate(createMerchantSchema), ok);
  app.post('/disputes', validate(createDisputeSchema), ok);
  app.get('/disputes', validate(listDisputesSchema), ok);
  app.get('/disputes/:id', validate(getDisputeByIdSchema), ok);
  app.patch('/disputes/:id/status', validate(updateDisputeStatusSchema), ok);
  app.get('/notifications', validate(getNotificationsSchema), ok);
  app.patch('/notifications/:id/read', validate(markNotificationReadSchema), ok);
  app.patch('/notifications/read-all', validate(markAllNotificationsReadSchema), ok);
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

const VALID_UUID = '11111111-1111-4111-8111-111111111111';

test('Input validation rejects missing fields, invalid types, NoSQL operator objects, and SQL-like strings in typed params', async () => {
  await withServer(makeValidatedApp(), async (baseUrl) => {
    const postJson = (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    // 1. Missing required fields & invalid types
    assert.equal((await postJson('/auth/login', {})).status, 400);
    assert.equal((await postJson('/auth/login', { email: 'bad-email', password: '123' })).status, 400);
    assert.equal((await postJson('/merchants', { name: 'A', businessId: 'B', contactEmail: 'bad' })).status, 400);
    assert.equal(
      (await postJson('/disputes', { merchantId: 'not-uuid', amount: -5, reason: 'short' })).status,
      400
    );
    assert.equal(
      (await postJson('/disputes', { merchantId: VALID_UUID, amount: '100', reason: 'Valid reason text' })).status,
      400
    );
    assert.equal(
      (await postJson('/disputes', { merchantId: VALID_UUID, amount: 100, currency: 'USDOLLAR', reason: 'Valid reason text' })).status,
      400
    );

    // 2. MongoDB-style operator injection objects rejected by string/number/email/uuid validators
    assert.equal((await postJson('/auth/login', { email: { $ne: '' }, password: { $gt: '' } })).status, 400);
    assert.equal(
      (await postJson('/disputes', { merchantId: { $gt: '' }, amount: { $gt: 0 }, reason: { $ne: null } })).status,
      400
    );
    assert.equal((await postJson('/merchants', { name: { $ne: '' }, businessId: 'BIZ-1', contactEmail: 'a@b.com' })).status, 400);

    // 3. SQL-injection-like strings in UUID, enum, and numeric query parameters rejected at edge
    assert.equal((await fetch(`${baseUrl}/disputes/' OR 1=1 --`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/disputes?status=' OR 1=1 --`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/disputes?page=1;DROP TABLE Dispute`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/notifications?merchantId=' OR 1=1 --`)).status, 400);

    const badStatusPatch = await fetch(`${baseUrl}/disputes/${VALID_UUID}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: "WON'; DROP TABLE Dispute; --" }),
    });
    assert.equal(badStatusPatch.status, 400);

    // 4. Documented behavior: free-text string fields (like reason/name) accept HTML/script strings if >= min length
    //    because backend relies on JSON responses + Prisma parameterized queries rather than HTML stripping at input.
    const htmlReasonRes = await postJson('/disputes', {
      merchantId: VALID_UUID,
      amount: 50,
      currency: 'usd',
      reason: '<script>alert(1)</script> valid dispute reason',
    });
    assert.equal(htmlReasonRes.status, 200);
  });
});
