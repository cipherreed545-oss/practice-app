// Who viewed which records, newest first. Admins of the practice only. Search words are never kept.
import { Link, useSearchParams } from 'react-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { can, type AccessKind, type AccessLog, type AccessLogEntry, type StaffList } from '@practice/shared';
import { api } from '../api.ts';
import { useNames } from '../session.ts';
import { ErrorMessage, NotFound, formatDateTime, useCurrentPractice } from '../ui.tsx';

export const KIND_LABELS: Record<AccessKind, string> = {
  patient: 'Opened patient page',
  timeline: 'Viewed timeline',
  visit: 'Opened a visit',
  identity: 'Viewed name, phone and address',
  identity_search: 'Searched by name',
  scans: 'Listed scanned pages',
  scan_image: 'Opened a scanned page',
  consents: 'Viewed consent',
  members: 'Viewed the people list',
  review_queue: 'Opened the review queue',
  access_log: 'Viewed the access log',
  schedule: 'Viewed appointments with names',
  queue: 'Viewed the queue with names',
  prescriptions: 'Viewed prescriptions to dispense',
  billing: 'Viewed invoices',
  programmes: 'Viewed panchakarma programmes',
};

export function useAccessLog(orgId: string, filters: { userId?: string; patientId?: string }, limit = 100) {
  return useInfiniteQuery({
    queryKey: ['access-log', orgId, filters, limit],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ limit: String(limit) });
      if (filters.userId) q.set('userId', filters.userId);
      if (filters.patientId) q.set('patientId', filters.patientId);
      if (pageParam) q.set('before', String(pageParam));
      return api<AccessLog>(`/api/practices/${orgId}/access-log?${q}`);
    },
    getNextPageParam: (last) => last.nextBefore,
  });
}

export function AccessLogPage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'admin')) {
    return <main className="narrow"><h1>Access log</h1><p>Only admins can see the access log.</p></main>;
  }
  return <Log orgId={practice.id} />;
}

function Log({ orgId }: { orgId: string }) {
  const [params, setParams] = useSearchParams();
  const userId = params.get('userId') ?? undefined;
  const patientId = params.get('patientId') ?? undefined;
  const staff = useQuery({ queryKey: ['staff', orgId], queryFn: () => api<StaffList>(`/api/practices/${orgId}/staff`) });
  const log = useAccessLog(orgId, { userId, patientId });
  const entries = log.data?.pages.flatMap((p) => p.entries) ?? [];

  function setFilter(key: 'userId' | 'patientId', value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next);
  }

  return (
    <main>
      <h1>Access log</h1>
      <p className="muted">Every view of a patient's records in this practice, newest first. Changes are kept separately in the audit log. Searches by name are recorded without the words searched.</p>
      <div className="grid">
        <label className="field">
          <span>Person</span>
          <select value={userId ?? ''} onChange={(e) => setFilter('userId', e.target.value)}>
            <option value="">Everyone</option>
            {(staff.data?.staff ?? []).map((s) => <option key={s.userId} value={s.userId}>{s.displayName}</option>)}
          </select>
        </label>
        {patientId && (
          <p className="field"><span>Patient</span><button type="button" onClick={() => setFilter('patientId', '')}>Show all patients</button></p>
        )}
      </div>
      {log.isPending ? <p>Loading…</p> : log.isError ? <ErrorMessage error={log.error} /> : entries.length === 0 ? <p>Nothing recorded yet.</p> : (
        <EntryTable orgId={orgId} entries={entries} />
      )}
      {log.hasNextPage && <button type="button" onClick={() => log.fetchNextPage()} disabled={log.isFetchingNextPage}>Show older</button>}
    </main>
  );
}

export function EntryTable({ orgId, entries, showPatient = true }: { orgId: string; entries: AccessLogEntry[]; showPatient?: boolean }) {
  const nameOf = useNames(orgId);
  return (
    <table aria-label="Access log entries">
      <thead><tr><th>When</th><th>Who</th><th>What</th>{showPatient && <th>Patient</th>}</tr></thead>
      <tbody>
        {entries.map((e) => (
          <tr key={e.id}>
            <td>{formatDateTime(e.at)}</td>
            <td>{nameOf(e.userId)}</td>
            <td>{KIND_LABELS[e.kind] ?? e.kind}{e.resultCount !== null && e.kind !== 'patient' ? ` (${e.resultCount} ${e.resultCount === 1 ? 'result' : 'results'})` : ''}</td>
            {showPatient && <td>{e.patientId ? <Link to={`/practices/${orgId}/patients/${e.patientId}`}>{e.patientCode}</Link> : '—'}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * On the patient page, for admins: one line per person who has looked at this patient's records,
 * with how often, when last, and whether they saw the name, phone and address. (Opening this page
 * logs several views by the admin too, so a plain "latest 10" list would show mostly them.)
 */
export function PatientViews({ orgId, patientId }: { orgId: string; patientId: string }) {
  const nameOf = useNames(orgId);
  const log = useAccessLog(orgId, { patientId }, 500);
  const entries = log.data?.pages[0]?.entries ?? [];
  const people = new Map<string, { views: number; last: string; identity: boolean }>();
  for (const e of entries) {
    const p = people.get(e.userId) ?? { views: 0, last: e.at, identity: false };
    p.views += 1;
    if (e.at > p.last) p.last = e.at;
    if (e.kind === 'identity') p.identity = true;
    people.set(e.userId, p);
  }
  const rows = [...people.entries()].sort((a, b) => b[1].last.localeCompare(a[1].last));
  return (
    <section className="card" aria-label="Who has viewed this patient">
      <h2>Who has viewed this patient</h2>
      {log.isPending ? <p>Loading…</p> : log.isError ? <ErrorMessage error={log.error} /> : (
        <>
          <table aria-label="People who viewed this patient">
            <thead><tr><th>Who</th><th>Views</th><th>Last viewed</th><th>Saw name, phone and address</th></tr></thead>
            <tbody>
              {rows.map(([userId, p]) => (
                <tr key={userId}>
                  <td>{nameOf(userId)}</td>
                  <td>{p.views}</td>
                  <td>{formatDateTime(p.last)}</td>
                  <td>{p.identity ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {log.data?.pages[0]?.nextBefore && <p className="muted">Showing the latest 500 views.</p>}
          <Link to={`/practices/${orgId}/access-log?patientId=${patientId}`}>See every view of this patient</Link>
        </>
      )}
    </section>
  );
}
