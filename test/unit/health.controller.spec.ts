import type { Response } from 'express';
import { HealthController } from '../../src/health/health.controller';
import { HealthReport, HealthService } from '../../src/health/health.service';

function report(status: 'ok' | 'error'): HealthReport {
  return {
    status,
    app: { status: 'up', uptimeSeconds: 1 },
    database: { status: status === 'ok' ? 'up' : 'down', responseTimeMs: 2 },
    timestamp: new Date().toISOString(),
  };
}

function fakeResponse(): Response {
  return { status: jest.fn().mockReturnThis() } as unknown as Response;
}

describe('HealthController', () => {
  it('answers 200 when the health report is ok', async () => {
    const service = {
      check: jest.fn().mockResolvedValue(report('ok')),
    } as unknown as HealthService;
    const response = fakeResponse();

    const body = await new HealthController(service).check(response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(body.status).toBe('ok');
  });

  it('answers 503 when the health report is an error', async () => {
    const service = {
      check: jest.fn().mockResolvedValue(report('error')),
    } as unknown as HealthService;
    const response = fakeResponse();

    const body = await new HealthController(service).check(response);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(body.status).toBe('error');
  });
});
