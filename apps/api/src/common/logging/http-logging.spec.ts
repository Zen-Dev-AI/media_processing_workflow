import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  isHealthCheck,
  requestLogLevel,
  serializeRequest,
  serializeResponse,
} from './http-logging.js';

function request(url: string): IncomingMessage {
  return { url } as IncomingMessage;
}

function response(statusCode: number): ServerResponse {
  return { statusCode } as ServerResponse;
}

describe('serializeRequest', () => {
  it('keeps the id, method, url and client address, and no headers', () => {
    const logged = serializeRequest({
      id: 'req-1',
      method: 'GET',
      url: '/api/jobs',
      remoteAddress: '10.0.0.54',
      headers: { authorization: 'Bearer secret', cookie: 'refresh=secret' },
      query: {},
      params: { splat: ['jobs'] },
    } as Parameters<typeof serializeRequest>[0]);

    expect(logged).toEqual({
      id: 'req-1',
      method: 'GET',
      url: '/api/jobs',
      remoteAddress: '10.0.0.54',
    });
    expect(JSON.stringify(logged)).not.toContain('secret');
  });
});

describe('serializeResponse', () => {
  it('keeps only the status code', () => {
    expect(
      serializeResponse({
        statusCode: 200,
        headers: { 'set-cookie': 'refresh=secret' },
      } as Parameters<typeof serializeResponse>[0]),
    ).toEqual({ statusCode: 200 });
  });
});

describe('isHealthCheck', () => {
  it.each(['/health', '/health/ready', '/api/health', '/api/health?x=1'])(
    'matches %s',
    (url) => {
      expect(isHealthCheck(url)).toBe(true);
    },
  );

  it.each(['/api/jobs', '/api/healthy', '/api/jobs/health-report', undefined])(
    'does not match %s',
    (url) => {
      expect(isHealthCheck(url)).toBe(false);
    },
  );
});

describe('requestLogLevel', () => {
  it('logs successful requests at info', () => {
    expect(requestLogLevel(request('/api/jobs'), response(200))).toBe('info');
    expect(requestLogLevel(request('/api/jobs'), response(304))).toBe('info');
  });

  it('logs client errors at warn', () => {
    expect(requestLogLevel(request('/api/jobs'), response(404))).toBe('warn');
  });

  it('logs server errors and thrown errors at error', () => {
    expect(requestLogLevel(request('/api/jobs'), response(503))).toBe('error');
    expect(
      requestLogLevel(request('/api/jobs'), response(200), new Error('boom')),
    ).toBe('error');
  });

  it('skips successful health checks', () => {
    expect(requestLogLevel(request('/api/health'), response(200))).toBe(
      'silent',
    );
    expect(requestLogLevel(request('/health/ready'), response(200))).toBe(
      'silent',
    );
  });

  it('still logs failing health checks', () => {
    expect(requestLogLevel(request('/api/health/ready'), response(503))).toBe(
      'error',
    );
  });
});
