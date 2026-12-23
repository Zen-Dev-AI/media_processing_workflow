import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { ApiErrorResponse } from '@repo/contracts/errors';
import type { Request, Response } from 'express';
import { isDependencyUnavailable } from './dependency-unavailable.js';

/** Shown to the user when Postgres can't be reached. */
export const UNAVAILABLE_MESSAGE =
  'The service is temporarily unavailable, try again shortly';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    const requestId = this.extractRequestId(request, response);
    const { statusCode, message } = this.resolveError(exception);

    if (statusCode >= 500) {
      this.logger.error(
        {
          err: exception,
          requestId,
          method: request.method,
          url: request.url,
          statusCode,
        },
        'Unhandled server exception',
      );
    }

    const body: ApiErrorResponse = {
      statusCode,
      message,
      ...(requestId ? { requestId } : {}),
      timestamp: new Date().toISOString(),
    };

    response.status(statusCode).json(body);
  }

  private resolveError(exception: unknown): {
    statusCode: number;
    message: string;
  } {
    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const raw = exception.getResponse();
      if (typeof raw === 'string') {
        return { statusCode, message: raw };
      }
      if (typeof raw === 'object' && raw !== null && 'message' in raw) {
        const msg = (raw as { message: unknown }).message;
        if (typeof msg === 'string') {
          return { statusCode, message: msg };
        }
        // StandardSchemaValidationPipe sends one `path: message` per issue.
        if (Array.isArray(msg)) {
          return { statusCode, message: msg.map(String).join('; ') };
        }
      }
      return { statusCode, message: exception.message };
    }

    if (isDependencyUnavailable(exception)) {
      return {
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        message: UNAVAILABLE_MESSAGE,
      };
    }

    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
    };
  }

  private extractRequestId(
    request: Request,
    response: Response,
  ): string | undefined {
    if (typeof request.id === 'string' && request.id.length > 0) {
      return request.id;
    }
    const header = response.getHeader('x-request-id');
    if (typeof header === 'string' && header.length > 0) {
      return header;
    }
    return undefined;
  }
}
