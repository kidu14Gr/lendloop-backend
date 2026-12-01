import { Body, Controller, Get, HttpStatus, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { z } from 'zod';
import { RequestContext } from '../src/common/context/request-context.js';
import { AppException } from '../src/common/errors/app.exception.js';
import { ErrorCode } from '../src/common/errors/error-codes.js';
import { Public } from '../src/modules/auth/decorators/public.decorator.js';
import { createTestApp } from './utils/create-test-app.js';

const echoSchema = z.object({
  title: z.string().min(3),
  quantity: z.number().int().positive(),
});

/** Test-only routes that exercise each branch of the global pipeline. */
@Public()
@Controller('test-probe')
class ProbeController {
  @Post('echo')
  echo(@Body({ schema: echoSchema }) body: z.infer<typeof echoSchema>) {
    return {
      body,
      requestId: RequestContext.requestId,
      locale: RequestContext.locale,
    };
  }

  @Get('app-error')
  appError(): never {
    throw new AppException(ErrorCode.CONFLICT, HttpStatus.CONFLICT, {
      message: 'Already exists',
      params: { id: 7 },
    });
  }

  @Get('crash')
  crash(): never {
    throw new Error('secret internal detail');
  }
}

describe('HTTP foundation (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({ controllers: [ProbeController] });
  });

  afterAll(async () => {
    await app.close();
  });

  describe('health probes', () => {
    it('GET /health/live → 200 ok (unprefixed, unversioned)', async () => {
      const res = await request(app.getHttpServer())
        .get('/health/live')
        .expect(200);
      expect(res.body.status).toBe('ok');
    });

    it('GET /health/ready → 200 with database, Redis and memory checks', async () => {
      const res = await request(app.getHttpServer())
        .get('/health/ready')
        .expect(200);
      expect(res.body.details).toHaveProperty('database.status', 'up');
      expect(res.body.details).toHaveProperty('redis.status', 'up');
      expect(res.body.details).toHaveProperty('memory_heap.status', 'up');
    });
  });

  describe('routing', () => {
    it('serves features under /api/v1', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/test-probe/echo')
        .send({ title: 'Drill', quantity: 1 })
        .expect(201);
    });

    it('unknown routes return the standard 404 error shape', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/nope')
        .expect(404);
      expect(res.body).toMatchObject({
        statusCode: 404,
        code: 'NOT_FOUND',
        path: '/api/v1/nope',
      });
      expect(res.body.requestId).toBe(res.headers['x-request-id']);
    });
  });

  describe('language resolution', () => {
    const echo = () =>
      request(app.getHttpServer())
        .post('/api/v1/test-probe/echo')
        .send({ title: 'Drill', quantity: 1 });

    it('defaults to English', async () => {
      const res = await echo().expect(201);
      expect(res.body.locale).toBe('en');
      expect(res.headers['content-language']).toBe('en');
    });

    it('uses Accept-Language (the header toggle)', async () => {
      const res = await echo()
        .set('Accept-Language', 'am-ET,am;q=0.9,en;q=0.8')
        .expect(201);
      expect(res.body.locale).toBe('am');
      expect(res.headers['content-language']).toBe('am');
      expect(res.headers.vary).toMatch(/Accept-Language/i);
    });

    it('lets ?lang= override the header', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/test-probe/echo?lang=am')
        .set('Accept-Language', 'en')
        .send({ title: 'Drill', quantity: 1 })
        .expect(201);
      expect(res.body.locale).toBe('am');
    });

    it('falls back to English for unsupported languages', async () => {
      const res = await echo().set('Accept-Language', 'fr-FR').expect(201);
      expect(res.body.locale).toBe('en');
    });
  });

  describe('request id and context', () => {
    it('generates an id and exposes it via AsyncLocalStorage after body parsing', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/test-probe/echo')
        .send({ title: 'Ladder', quantity: 2 })
        .expect(201);
      expect(res.headers['x-request-id']).toBeTruthy();
      expect(res.body.requestId).toBe(res.headers['x-request-id']);
    });

    it('propagates a safe upstream id', async () => {
      const res = await request(app.getHttpServer())
        .get('/health/live')
        .set('x-request-id', 'upstream-12345678');
      expect(res.headers['x-request-id']).toBe('upstream-12345678');
    });
  });

  describe('errors', () => {
    it('validation failures → 400 VALIDATION_FAILED with field details', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/test-probe/echo')
        .send({ title: 'x', quantity: -1 })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(
        res.body.details.map((d: { field: string }) => d.field).sort(),
      ).toEqual(['quantity', 'title']);
    });

    it('malformed JSON → 400 BAD_REQUEST with a request id', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/test-probe/echo')
        .set('content-type', 'application/json')
        .send('{"title": ')
        .expect(400);
      expect(res.body.code).toBe('BAD_REQUEST');
      expect(res.body.requestId).toBe(res.headers['x-request-id']);
    });

    it('oversized body → 413 PAYLOAD_TOO_LARGE', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/test-probe/echo')
        .send({ title: 'x'.repeat(1.5 * 1024 * 1024), quantity: 1 })
        .expect(413);
      expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
    });

    it('AppException → its code and params', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/test-probe/app-error')
        .expect(409);
      expect(res.body).toMatchObject({ code: 'CONFLICT', params: { id: 7 } });
    });

    it('unexpected errors → 500 without leaking details', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/test-probe/crash')
        .expect(500);
      expect(res.body).toMatchObject({
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      });
      expect(JSON.stringify(res.body)).not.toContain('secret');
    });
  });

  describe('security', () => {
    it('sets security headers and hides the framework', async () => {
      const res = await request(app.getHttpServer()).get('/health/live');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBeTruthy();
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('allows CORS only for configured origins', async () => {
      const allowed = await request(app.getHttpServer())
        .options('/api/v1/test-probe/echo')
        .set('Origin', 'http://web.test')
        .set('Access-Control-Request-Method', 'POST');
      expect(allowed.headers['access-control-allow-origin']).toBe(
        'http://web.test',
      );

      const denied = await request(app.getHttpServer())
        .options('/api/v1/test-probe/echo')
        .set('Origin', 'http://evil.test')
        .set('Access-Control-Request-Method', 'POST');
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('API docs', () => {
    it('serves the OpenAPI document with the health routes', async () => {
      const res = await request(app.getHttpServer())
        .get('/docs/openapi.json')
        .expect(200);
      expect(res.body.info.title).toBe('LendLoop API');
      expect(Object.keys(res.body.paths)).toEqual(
        expect.arrayContaining([
          '/health/live',
          '/health/ready',
          '/api/v1/me',
          '/api/v1/communities',
          '/api/v1/communities/{communityId}/memberships',
        ]),
      );
    });
  });
});
