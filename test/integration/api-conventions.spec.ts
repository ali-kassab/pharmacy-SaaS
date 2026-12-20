import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { AppModule } from '../../src/app.module';

describe('API conventions (integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers an unknown route with the standard error body and a request id', async () => {
    const response = await request(app.getHttpServer()).get('/no-such-route');

    expect(response.status).toBe(404);
    expect(response.headers['x-request-id']).toBeDefined();
    expect(response.body).toMatchObject({
      statusCode: 404,
      error: 'NOT_FOUND',
      path: '/no-such-route',
      requestId: response.headers['x-request-id'],
    });
    expect(typeof response.body.timestamp).toBe('string');
  });

  it('reuses a request id the caller supplied', async () => {
    const response = await request(app.getHttpServer())
      .get('/health')
      .set('x-request-id', 'client-supplied-id');

    expect(response.status).toBe(200);
    expect(response.headers['x-request-id']).toBe('client-supplied-id');
  });

  it('generates a request id when the caller did not send one', async () => {
    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(200);
    expect(typeof response.headers['x-request-id']).toBe('string');
    expect(response.headers['x-request-id'].length).toBeGreaterThan(10);
  });
});
