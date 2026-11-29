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
  practices: [{ id: A, name: 'Practice A (dummy)', role: 'data_entry' }],
};

/** Dummy staff names, returned for any practice's /staff unless a test says otherwise. */
export const STAFF = [
  { userId: 'a1000000-0000-0000-0000-000000000002', displayName: 'Dr Practitioner A (dummy)' },
  { userId: 'a1000000-0000-0000-0000-000000000003', displayName: 'Data entry A (dummy)' },
];

type Reply = { status?: number; body?: unknown } | ((url: URL, init: RequestInit) => { status?: number; body?: unknown });

/** Replace fetch. Keys are "METHOD /path" (query string ignored); unknown calls fail the test. */
export function fakeApi(routes: Record<string, Reply>) {
  const calls: { method: string; url: URL; body: unknown; auth: string | null }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined, auth: headers.authorization ?? null });
    const route = routes[`${method} ${url.pathname}`] ?? (method === 'GET' && url.pathname.endsWith('/staff') ? { body: { staff: STAFF } } : undefined);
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
