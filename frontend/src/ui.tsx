// Small shared pieces of the interface.
import { Link, useParams } from 'react-router';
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

/** A moment for the screen, such as "5 Mar 2020, 3:04 pm", in this computer's time zone. */
export function formatDateTime(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * A date for the screen, such as "5 Mar 2020". A plain date (YYYY-MM-DD, like a visit date) is shown
 * as written. A timestamp (like "verified at") is shown in this computer's time zone, so a save at
 * 1 am in India is not shown as the day before.
 */
export function formatDate(value: string | null): string {
  if (!value) return '—';
  const opts = { day: 'numeric', month: 'short', year: 'numeric' } as const;
  if (value.length > 10) return new Date(value).toLocaleDateString('en-IN', opts);
  const [y, m, d] = value.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-IN', { ...opts, timeZone: 'UTC' });
}

/** Shown to a practitioner whose registration is not checked or has expired, where Verify would be. */
export function RegistrationNeeded({ orgId }: { orgId: string }) {
  return (
    <p className="card notice" role="note">
      You can verify visits once your registration has been checked and while it is current.{' '}
      <Link to={`/practices/${orgId}/registration`}>Enter or renew it on the Registration page</Link>.
    </p>
  );
}
