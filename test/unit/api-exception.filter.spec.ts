import { ArgumentsHost, BadRequestException, HttpStatus, NotFoundException } from '@nestjs/common';
import { ApiExceptionFilter, ApiErrorBody } from '../../src/common/api-exception.filter';

function hostFor(request: { url: string; requestId?: string }): {
  host: ArgumentsHost;
  response: { status: jest.Mock; json: jest.Mock };
} {
  const response = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => request,
    }),
  } as unknown as ArgumentsHost;
  return { host, response };
}

describe('ApiExceptionFilter', () => {
  const filter = new ApiExceptionFilter();

  it('turns a NotFoundException into the standard error body', () => {
    const { host, response } = hostFor({ url: '/missing', requestId: 'req-1' });

    filter.catch(new NotFoundException('Cannot GET /missing'), host);

    expect(response.status).toHaveBeenCalledWith(404);
    const body = response.json.mock.calls[0][0] as ApiErrorBody;
    expect(body).toMatchObject({
      statusCode: 404,
      error: 'NOT_FOUND',
      message: 'Cannot GET /missing',
      path: '/missing',
      requestId: 'req-1',
    });
    expect(typeof body.timestamp).toBe('string');
  });

  it('keeps an array of validation messages as an array', () => {
    const { host, response } = hostFor({ url: '/things', requestId: 'req-2' });

    filter.catch(
      new BadRequestException({ message: ['name must be a string', 'code is required'] }),
      host,
    );

    const body = response.json.mock.calls[0][0] as ApiErrorBody;
    expect(body.statusCode).toBe(400);
    expect(body.message).toEqual(['name must be a string', 'code is required']);
  });

  it('hides the internal message and stack behind a 500', () => {
    const { host, response } = hostFor({ url: '/boom', requestId: 'req-3' });

    filter.catch(new Error('database password is hunter2'), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    const body = response.json.mock.calls[0][0] as ApiErrorBody;
    expect(body.message).toBe('Internal server error');
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });

  it('reports a null request id when the middleware did not run', () => {
    const { host, response } = hostFor({ url: '/missing' });

    filter.catch(new NotFoundException(), host);

    const body = response.json.mock.calls[0][0] as ApiErrorBody;
    expect(body.requestId).toBeNull();
  });
});
