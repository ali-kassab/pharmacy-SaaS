import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

export interface RequestWithId extends Request {
  requestId?: string;
}

export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Gives every request an id, reusing a well-formed one the caller sent, and echoes it in the
 * response header so a client can quote it in a bug report and a log line can be found.
 */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(request: RequestWithId, response: Response, next: NextFunction): void {
    const incoming = request.headers[REQUEST_ID_HEADER];
    const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
    const requestId =
      typeof candidate === 'string' && candidate.trim() !== '' && candidate.length <= 200
        ? candidate
        : randomUUID();

    request.requestId = requestId;
    response.setHeader('X-Request-Id', requestId);
    next();
  }
}
