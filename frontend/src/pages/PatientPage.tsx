import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { PatientDetail } from '@practice/shared';
import { api } from '../api.ts';
import { ErrorMessage, NotFound, formatDate, useCurrentPractice } from '../ui.tsx';

const PURPOSE_LABELS: Record<string, string> = {
  care_record: 'Keeping a care record',
  ai_decision_support: 'AI decision support',
  ai_model_training: 'Training our own AI model',
  pooled_training: 'Pooled training across practices',
};

export function PatientPage() {
  const { practice, loading } = useCurrentPractice();
  const { patientId } = useParams();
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
  return (
    <main>
      <h1>Patient {p.code}</h1>
      <p className="muted">
        Added {formatDate(p.createdAt)} · {p.visitCount} {p.visitCount === 1 ? 'visit' : 'visits'} · last visit {formatDate(p.lastVisitDate)}
      </p>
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
      <section className="card">
        <h2>Visits</h2>
        <p className="muted">Visit entry and the timeline come in the next update.</p>
      </section>
    </main>
  );
}
