// The only way the web app talks to the server. Adds the access token, turns error replies into
// ApiError with the API's plain-English message, and signs out when the API says the token is no good.
import { freshToken, signOut } from './auth.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly details: string[];
  constructor(status: number, message: string, details: string[] = []) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

async function send(path: string, method: string, body: BodyInit | undefined, contentType?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  const token = await freshToken();   // renewed first if about to run out (Cognito sign-in)
  if (token) headers.authorization = `Bearer ${token}`;
  if (contentType) headers['content-type'] = contentType;
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }
  if (res.status === 401) {
    signOut();
    throw new ApiError(401, 'Please sign in again.');
  }
  return res;
}

async function failure(res: Response): Promise<ApiError> {
  const text = await res.text();
  let b: { error?: string; details?: string[] } = {};
  try {
    b = text ? JSON.parse(text) : {};
  } catch { /* not JSON */ }
  return new ApiError(res.status, b.error ?? 'Something went wrong. Please try again.', b.details ?? []);
}

/** A file the API sends (a scan image, a CSV), fetched with the access token. Kept in memory only. */
export async function apiBlob(path: string): Promise<Blob> {
  const res = await send(path, 'GET', undefined);
  if (!res.ok) throw await failure(res);
  return res.blob();
}

/** A scan image (an <img> tag cannot send the access token). */
export const apiImage = apiBlob;

/** Upload one file as the request body. The file's name is never sent (it may contain a patient's name). */
export async function apiUpload<T>(path: string, file: Blob): Promise<T> {
  const res = await send(path, 'POST', file, file.type || 'application/octet-stream');
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await send(path, options.method ?? 'GET',
    options.body === undefined ? undefined : JSON.stringify(options.body),
    options.body === undefined ? undefined : 'application/json');
  const text = await res.text();
  const body = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const b = (body ?? {}) as { error?: string; details?: string[] };
    throw new ApiError(res.status, b.error ?? 'Something went wrong. Please try again.', b.details ?? []);
  }
  return body as T;
}
