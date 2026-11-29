// Small shared pieces of the interface.
import { useParams } from 'react-router';
import type { PracticeMembership } from '@practice/shared';
import { ApiError } from './api.ts';
import { useMe } from './session.ts';

export function ErrorMessage({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : 'Something went wrong. Please try again.';
  const details = error instanceof ApiError ? error.details : [];
  return (
    <div role="alert" className="error">
      <p>{message}</p>
      {details.length > 0 && (
        <ul>
          {details.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function NotFound() {
  return (
    <main className="narrow">
      <h1>Not found</h1>
      <p>This page does not exist, or you do not have access to it.</p>
    </main>
  );
}

/** The practice named in the address, if the signed-in person is a member of it. */
export function useCurrentPractice(): { practice: PracticeMembership | null; loading: boolean; error: unknown } {
  const { orgId } = useParams();
  const me = useMe();
  return {
    practice: me.data?.practices.find((p) => p.id === orgId) ?? null,
    loading: me.isPending,
    error: me.error,
  };
}

export function formatDate(isoDate: string | null): string {
  if (!isoDate) return '—';
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
