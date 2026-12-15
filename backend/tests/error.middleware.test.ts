import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { z } from 'zod';
import { errorMiddleware } from '../middleware/error.middleware';
import { AppError } from '../interfaces/error.interface';

function createErrorTestApp() {
  const app = express();
  app.use(express.json());

  app.get('/err/app', (_req, _res, next) => {
    next(new AppError('Custom forbidden resource', 403, 'FORBIDDEN'));
  });
  app.get('/err/zod', (_req, _res, next) => {
    try {
      z.object({ id: z.string().uuid() }).parse({ id: 'invalid' });
    } catch (err) {
      next(err);
    }
  });
  app.get('/err/p2025', (_req, _res, next) => {
    next(Object.assign(new Error('Record to update not found'), { code: 'P2025' }));
  });
  app.get('/err/p2002', (_req, _res, next) => {
    next(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
  });
  app.get('/err/multer', (_req, _res, next) => {
    const err = new Error('File too large');
    err.name = 'MulterError';
    next(err);
  });
  app.get('/err/unexpected', (_req, _res, next) => {
    next(new Error('Internal DB password or stack detail must not leak'));
  });

  app.use((_req, res) => {
    res.status(404).json({ status: 'error', message: 'Route not found.' });
  });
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

test('errorMiddleware maps AppError, ZodError, Prisma P2025/P2002, MulterError, unknown 500, and 404 consistently', async () => {
  await withServer(createErrorTestApp(), async (baseUrl) => {
    const appRes = await fetch(`${baseUrl}/err/app`);
    assert.equal(appRes.status, 403);
    assert.deepEqual(await appRes.json(), {
      status: 'error',
      message: 'Custom forbidden resource',
      code: 'FORBIDDEN',
    });

    const zodRes = await fetch(`${baseUrl}/err/zod`);
    assert.equal(zodRes.status, 400);
    const zodBody: any = await zodRes.json();
    assert.equal(zodBody.status, 'error');
    assert.equal(zodBody.message, 'Validation failed');
    assert.ok(Array.isArray(zodBody.errors) && zodBody.errors.length > 0);

    const p2025Res = await fetch(`${baseUrl}/err/p2025`);
    assert.equal(p2025Res.status, 404);
    assert.deepEqual(await p2025Res.json(), { status: 'error', message: 'Resource not found.' });

    const p2002Res = await fetch(`${baseUrl}/err/p2002`);
    assert.equal(p2002Res.status, 409);
    assert.deepEqual(await p2002Res.json(), {
      status: 'error',
      message: 'A record with this value already exists.',
    });

    const multerRes = await fetch(`${baseUrl}/err/multer`);
    assert.equal(multerRes.status, 400);
    assert.deepEqual(await multerRes.json(), { status: 'error', message: 'File too large' });

    const unknownRes = await fetch(`${baseUrl}/err/unexpected`);
    assert.equal(unknownRes.status, 500);
    const unknownText = await unknownRes.text();
    assert.ok(!unknownText.includes('Internal DB password'));
    assert.deepEqual(JSON.parse(unknownText), {
      status: 'error',
      message: 'An unexpected internal error occurred.',
    });

    const notFoundRes = await fetch(`${baseUrl}/non-existent-route`);
    assert.equal(notFoundRes.status, 404);
    assert.deepEqual(await notFoundRes.json(), { status: 'error', message: 'Route not found.' });
  });
});
