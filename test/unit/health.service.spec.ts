import { HealthService } from '../../src/health/health.service';
import { PrismaService } from '../../src/prisma/prisma.service';

function prismaWithPing(ping: jest.Mock): PrismaService {
  return { ping } as unknown as PrismaService;
}

describe('HealthService', () => {
  it('reports ok with the database up when the ping succeeds', async () => {
    const ping = jest.fn().mockResolvedValue(undefined);
    const service = new HealthService(prismaWithPing(ping));

    const report = await service.check();

    expect(ping).toHaveBeenCalledTimes(1);
    expect(report.status).toBe('ok');
    expect(report.app.status).toBe('up');
    expect(report.database.status).toBe('up');
    expect(report.database.error).toBeUndefined();
    expect(report.database.responseTimeMs).toBeGreaterThanOrEqual(0);
    expect(typeof report.timestamp).toBe('string');
  });

  it('reports error with the database down when the ping fails', async () => {
    const ping = jest.fn().mockRejectedValue(new Error('connection refused'));
    const service = new HealthService(prismaWithPing(ping));

    const report = await service.check();

    expect(report.status).toBe('error');
    expect(report.app.status).toBe('up');
    expect(report.database.status).toBe('down');
    expect(report.database.error).toBe('connection refused');
  });
});
