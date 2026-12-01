import { expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { stackEnv } from './env';

export const V1 = '/api/v1';

export interface Reply {
  status: number;
  // Parsed JSON, or null.
  body: any;
  text: string;
  headers: Record<string, string>;
}

export interface CallOptions {
  token?: string;
  data?: unknown;
  headers?: Record<string, string>;
  params?: Record<string, string | number | boolean>;
  multipart?: Parameters<APIRequestContext['post']>[1] extends infer O
    ? O extends { multipart?: infer M } ? M : never : never;
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

// Calls the API directly, bypassing all browser checks.
export class Api {
  constructor(private readonly request: APIRequestContext) {}

  async call(method: Method, path: string, options: CallOptions = {}): Promise<Reply> {
    const url = new URL(path.startsWith('/api') || path.startsWith('/actuator') ? path : V1 + path,
      stackEnv().apiUrl).toString();
    const response: APIResponse = await this.request.fetch(url, {
      method,
      headers: {
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...options.headers,
      },
      data: options.data as any,
      params: options.params,
      multipart: options.multipart,
    });
    const text = await response.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON.
    }
    return { status: response.status(), body, text, headers: response.headers() };
  }

  get = (path: string, o?: CallOptions) => this.call('GET', path, o);
  post = (path: string, o?: CallOptions) => this.call('POST', path, o);
  put = (path: string, o?: CallOptions) => this.call('PUT', path, o);
  patch = (path: string, o?: CallOptions) => this.call('PATCH', path, o);
  delete = (path: string, o?: CallOptions) => this.call('DELETE', path, o);

  login(identifier: string, password: string): Promise<Reply> {
    return this.post('/auth/login', { data: { identifier, password } });
  }
}

// Assert status, showing the response on failure.
export function expectStatus(reply: Reply, ...allowed: number[]) {
  expect(allowed, `got ${reply.status}: ${reply.text.slice(0, 400)}`).toContain(reply.status);
}

// Refresh cookie as a Cookie header value.
export function refreshCookie(reply: Reply): string {
  const match = /cpintel_refresh=([^;]*)/.exec(reply.headers['set-cookie'] ?? '');
  expect(match, 'a refresh cookie was set').not.toBeNull();
  return `cpintel_refresh=${match![1]}`;
}

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function decodeJwt(token: string): Record<string, any> {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

// Hand-built JWT for forgery tests.
export function forgeJwt(claims: object, options: { secret?: string; alg?: 'HS256' | 'none' } = {}) {
  const alg = options.alg ?? 'HS256';
  const head = `${base64url({ alg })}.${base64url(claims)}`;
  if (alg === 'none') return `${head}.`;
  const signature = createHmac('sha256', options.secret ?? stackEnv().jwtSecret)
    .update(head).digest('base64url');
  return `${head}.${signature}`;
}
