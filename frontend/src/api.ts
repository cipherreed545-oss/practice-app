// The only way the web app talks to the server. Adds the access token, turns error replies into
// ApiError with the API's plain-English message, and signs out when the API says the token is no good.
import { getToken, signOut } from './auth.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly details: string[];
  constructor(status: number, message: string, details: string[] = []) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }

  if (res.status === 401) {
    signOut();
    throw new ApiError(401, 'Please sign in again.');
  }
  const text = await res.text();
  const body = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const b = (body ?? {}) as { error?: string; details?: string[] };
    throw new ApiError(res.status, b.error ?? 'Something went wrong. Please try again.', b.details ?? []);
  }
  return body as T;
}
