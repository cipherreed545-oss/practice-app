// Render the app at an address, with a fake API. Dummy data only.
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi } from 'vitest';
import { DEV_PRACTICES, type MeResponse } from '@practice/shared';
import { App } from '../src/App.tsx';

export const A = DEV_PRACTICES.A;
export const B = DEV_PRACTICES.B;

export const meA: MeResponse = {
  userId: 'a1000000-0000-0000-0000-000000000003',
  email: 'a.entry@example.test',
  practices: [{ id: A, name: 'Practice A (dummy)', roles: ['data_entry'], registration: null }],
};

/** Practice A's main branch: the only branch unless a test says otherwise. */
export const MAIN_BRANCH = { id: 'a6000000-0000-0000-0000-000000000001', name: 'Main branch', isMain: true, status: 'active' as const, createdAt: '2026-01-01T00:00:00Z', invoicePrefix: null, gstin: null };

/** Dummy staff names, returned for any practice's /staff unless a test says otherwise. */
export const STAFF = [
  { userId: 'a1000000-0000-0000-0000-000000000002', displayName: 'Dr Practitioner A (dummy)' },
  { userId: 'a1000000-0000-0000-0000-000000000003', displayName: 'Data entry A (dummy)' },
];

/** Answers every test gets unless it says otherwise: the dummy staff, and no scanned pages. */
function defaultRoute(method: string, path: string): Reply | undefined {
  if (method !== 'GET') return undefined;
  if (path === '/api/dev/accounts') return { status: 404, body: { error: 'Not found.' } };   // sign-in keeps its fixed list
  if (path.endsWith('/staff')) return { body: { staff: STAFF } };
  if (/\/patients\/[^/]+\/scans$/.test(path)) return { body: { scans: [] } };
  if (/\/patients\/[^/]+\/consents$/.test(path)) return { body: { current: [], history: [] } };
  if (/\/formulary$/.test(path)) return { body: { medicines: [] } };
  if (path.endsWith('/branches')) return { body: { branches: [MAIN_BRANCH] } };
  // Reading pages with AI is off unless a test says otherwise (step 5).
  if (path.endsWith('/scan-reading')) return { body: { available: false, reason: 'Reading pages with AI is switched off.', maxPages: 6 } };
  return undefined;
}

type Reply = { status?: number; body?: unknown } | ((url: URL, init: RequestInit) => { status?: number; body?: unknown });

/** Replace fetch. Keys are "METHOD /path" (query string ignored); unknown calls fail the test. */
export function fakeApi(routes: Record<string, Reply>) {
  const calls: { method: string; url: URL; body: unknown; auth: string | null; contentType: string | null }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = (init.headers ?? {}) as Record<string, string>;
    // JSON bodies are parsed; form bodies (Cognito's token requests) stay as text; uploads stay as files.
    const body = typeof init.body === 'string' ? (() => { try { return JSON.parse(init.body as string); } catch { return init.body; } })() : init.body;
    calls.push({ method, url, body, auth: headers.authorization ?? null, contentType: headers['content-type'] ?? null });
    const route = routes[`${method} ${url.pathname}`] ?? defaultRoute(method, url.pathname);
    if (!route) throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    const r = typeof route === 'function' ? route(url, init) : route;
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

export function signedIn(token = 'dummy-token') {
  sessionStorage.setItem('practice.accessToken', token);
}

export function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
