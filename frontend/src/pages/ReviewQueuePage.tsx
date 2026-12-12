// Draft visits waiting for a practitioner, grouped by patient, each patient's visits oldest first,
// so a patient's history is checked in order.
import { Link, useLocation } from 'react-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import { can, type QueueEntry, type ReviewQueue } from '@practice/shared';
import { api } from '../api.ts';
import { useNames } from '../session.ts';
import { ErrorMessage, NotFound, RegistrationNeeded, formatDate, useCurrentPractice } from '../ui.tsx';
import { Notice } from './PatientPage.tsx';

export function ReviewQueuePage() {
  const { practice, loading } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (!can(practice.roles, 'reviewQueue')) {
    return (
      <main className="narrow">
        <h1>Review queue</h1>
        <p>The review queue is for practitioners and admins.</p>
      </main>
    );
  }
  return <Queue orgId={practice.id} canVerify={can(practice.roles, 'verify')} registered={practice.registration === 'checked'} />;
}

function Queue({ orgId, canVerify, registered }: { orgId: string; canVerify: boolean; registered: boolean }) {
  const location = useLocation();
  const nameOf = useNames(orgId);
  const q = useInfiniteQuery({
    queryKey: ['queue', orgId],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<ReviewQueue>(`/api/practices/${orgId}/review-queue?limit=100&offset=${pageParam}`),
    getNextPageParam: (last) => last.nextOffset,
  });
  if (q.isPending) return <p>Loading…</p>;
  if (q.isError) return <ErrorMessage error={q.error} />;

  const visits = q.data.pages.flatMap((p) => p.visits);
  const waiting = q.data.pages[0]!.waiting;
  const groups: { code: string; patientId: string; visits: QueueEntry[] }[] = [];
  for (const v of visits) {
    const last = groups.at(-1);
    if (last && last.patientId === v.patientId) last.visits.push(v);
    else groups.push({ code: v.patientCode, patientId: v.patientId, visits: [v] });
  }

  return (
    <main>
      <h1>Review queue</h1>
      <Notice state={location.state} />
      <p className="muted">
        {waiting === 0 ? 'Nothing is waiting for review.' : `${waiting} ${waiting === 1 ? 'visit is' : 'visits are'} waiting for review.`}
        {!canVerify && ' Only practitioners can verify.'}
      </p>
      {canVerify && !registered && <RegistrationNeeded orgId={orgId} />}
      {groups.map((g) => (
        <section key={g.patientId} className="card" aria-label={`Patient ${g.code}`}>
          <h2><Link to={`/practices/${orgId}/patients/${g.patientId}`}>Patient {g.code}</Link></h2>
          <ol className="queue">
            {g.visits.map((v) => (
              <li key={v.id}>
                <Link to={`/practices/${orgId}/visits/${v.id}?from=review`}>
                  {formatDate(v.visitDate)} · {v.visitType === 'first_visit' ? 'First visit' : 'Follow-up'}
                </Link>
                <span className="muted">
                  {' · '}{v.entryMode === 'historical' ? 'entered from paper' : 'new visit'} by {nameOf(v.enteredBy)} on {formatDate(v.createdAt)}
                </span>
                {v.sentBack && (
                  <p className="note">
                    Sent back by {nameOf(v.sentBack.byUser)}: {v.sentBack.note}
                    {v.sentBack.changedSince ? ' (changed since)' : ' (not changed yet)'}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </section>
      ))}
      {q.hasNextPage && (
        <button type="button" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>Show more</button>
      )}
    </main>
  );
}
