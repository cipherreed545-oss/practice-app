import { Link, useLocation, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { PatientDetail, Timeline } from '@practice/shared';
import { api } from '../api.ts';
import { useMe } from '../session.ts';
import { ErrorMessage, NotFound, formatDate, useCurrentPractice } from '../ui.tsx';
import type { SavedState } from './VisitPage.tsx';

const PURPOSE_LABELS: Record<string, string> = {
  care_record: 'Keeping a care record',
  ai_decision_support: 'AI decision support',
  ai_model_training: 'Training our own AI model',
  pooled_training: 'Pooled training across practices',
};

export function PatientPage() {
  const { practice, loading } = useCurrentPractice();
  const { patientId } = useParams();
  const location = useLocation();
  const saved = (location.state as SavedState | null)?.saved;
  const patient = useQuery({
    queryKey: ['patient', practice?.id, patientId],
    queryFn: () => api<PatientDetail>(`/api/practices/${practice!.id}/patients/${patientId}`),
    enabled: !!practice && !!patientId,
    retry: false,
  });

  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (patient.isPending) return <p>Loading…</p>;
  if (patient.isError) return (patient.error as { status?: number }).status === 404 ? <NotFound /> : <ErrorMessage error={patient.error} />;

  const p = patient.data;
  const base = `/practices/${practice.id}/patients/${p.id}`;
  return (
    <main>
      <p><Link to={`/practices/${practice.id}/patients`}>← Patients</Link></p>
      <h1>Patient {p.code}</h1>
      <p className="muted">
        Added {formatDate(p.createdAt)} · {p.visitCount} {p.visitCount === 1 ? 'visit' : 'visits'} · last visit {formatDate(p.lastVisitDate)}
      </p>

      {saved && (
        <div className="card" role="status">
          <p>Saved the visit on {formatDate(saved.visitDate)} as a draft.</p>
          {saved.warnings.length > 0 && (
            <>
              <p>Please check:</p>
              <ul className="warnings">
                {saved.warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            </>
          )}
        </div>
      )}

      <p className="actions">
        <Link className="button primary" to={`${base}/visits/new?mode=historical`}>Add old visit from paper</Link>{' '}
        <Link className="button" to={`${base}/visits/new?mode=new`}>Add new visit</Link>
      </p>

      <TimelineList orgId={practice.id} patientId={p.id} />

      <section className="card">
        <h2>Consent</h2>
        {p.consents.length === 0 ? (
          <p>No consent recorded yet.</p>
        ) : (
          <ul>
            {p.consents.map((c) => (
              <li key={c.purpose}>
                {PURPOSE_LABELS[c.purpose] ?? c.purpose}: {c.status === 'given' ? 'given' : 'withdrawn'} ({formatDate(c.recordedAt)})
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function TimelineList({ orgId, patientId }: { orgId: string; patientId: string }) {
  const me = useMe();
  const tl = useQuery({
    queryKey: ['timeline', orgId, patientId],
    queryFn: () => api<Timeline>(`/api/practices/${orgId}/patients/${patientId}/timeline`),
  });
  if (tl.isPending) return <p>Loading visits…</p>;
  if (tl.isError) return <ErrorMessage error={tl.error} />;
  const visits = tl.data.visits;

  return (
    <section aria-label="Timeline">
      <h2>Timeline</h2>
      {visits.length === 0 ? (
        <p>No visits yet. Enter old visits from the paper record in date order, starting with the first visit.</p>
      ) : (
        <ol className="timeline">
          {visits.map((v) => (
            <li key={v.id} className="card">
              <div className="visit-head">
                <Link to={`/practices/${orgId}/visits/${v.id}`}>
                  <strong>{formatDate(v.visitDate)}</strong> · {v.visitType === 'first_visit' ? 'First visit' : 'Follow-up'}
                </Link>
                <span className={`badge ${v.status}`}>{v.status === 'verified' ? 'Verified' : 'Draft'}</span>
              </div>
              <p className="muted">
                {v.daysSincePrevious === null ? 'Earliest visit' : `${v.daysSincePrevious} days after the previous visit`}
                {' · '}
                {v.entryMode === 'historical' ? 'entered from paper' : 'new visit'}
                {' · '}
                entered by {v.enteredBy === me.data?.userId ? 'you' : 'a colleague'}
              </p>
              {v.complaints.length > 0 && <p>Complaints: {v.complaints.join(', ')}</p>}
              {v.medicines.length > 0 && <p>Medicines: {v.medicines.join(', ')}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
