// Consent by purpose on the patient page. Practitioners and admins record it; everyone sees the
// current status. Records are never changed: a withdrawal is a new record.
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CONSENT_PURPOSES, CURRENT_NOTICES, type ConsentGivenBy, type ConsentHistory, type ConsentPurpose, type ConsentStatus } from '@practice/shared';
import { api } from './api.ts';
import { useNames } from './session.ts';
import { ErrorMessage, formatDate } from './ui.tsx';

export const PURPOSE_LABELS: Record<ConsentPurpose, string> = {
  care_record: 'Keeping a care record',
  ai_decision_support: 'AI decision support',
  ai_model_training: 'Training our own AI model',
  pooled_training: 'Pooled training across practices',
  ai_scan_reading: 'Reading scanned pages with AI',
};
const GIVEN_BY: Record<ConsentGivenBy, string> = { patient: 'the patient', parent_or_guardian: 'a parent or guardian' };

export function ConsentSection({ orgId, patientId, canRecord }: { orgId: string; patientId: string; canRecord: boolean }) {
  const queryClient = useQueryClient();
  const nameOf = useNames(orgId);
  const consents = useQuery({
    queryKey: ['consents', orgId, patientId],
    queryFn: () => api<ConsentHistory>(`/api/practices/${orgId}/patients/${patientId}/consents`),
  });
  const [purpose, setPurpose] = useState<ConsentPurpose>('care_record');
  const [status, setStatus] = useState<ConsentStatus>('given');
  const [givenBy, setGivenBy] = useState<ConsentGivenBy>('patient');
  const [notice, setNotice] = useState(CURRENT_NOTICES[0]?.version ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [showHistory, setShowHistory] = useState(false);

  async function record(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/api/practices/${orgId}/patients/${patientId}/consents`, { method: 'POST', body: { purpose, status, givenBy, noticeVersion: notice } });
      setMessage(`Recorded: ${PURPOSE_LABELS[purpose]}, ${status === 'given' ? 'given' : 'withdrawn'} by ${GIVEN_BY[givenBy]}.`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['consents', orgId, patientId] }),
        queryClient.invalidateQueries({ queryKey: ['patient', orgId, patientId] }),
      ]);
    } catch (err) {
      setError(err);
    }
  }

  if (consents.isPending) return <section className="card"><h2>Consent</h2><p>Loading…</p></section>;
  if (consents.isError) return <section className="card"><h2>Consent</h2><ErrorMessage error={consents.error} /></section>;
  const current = new Map(consents.data.current.map((c) => [c.purpose, c]));
  const chosenNotice = CURRENT_NOTICES.find((n) => n.version === notice);

  return (
    <section className="card" aria-label="Consent">
      <h2>Consent</h2>
      <table>
        <thead><tr><th>Purpose</th><th>Now</th><th>Recorded</th></tr></thead>
        <tbody>
          {CONSENT_PURPOSES.map((p) => {
            const c = current.get(p);
            return (
              <tr key={p}>
                <td>{PURPOSE_LABELS[p]}</td>
                <td>{c ? (c.status === 'given' ? 'Given' : 'Withdrawn') : 'Not asked yet'}</td>
                <td className="muted">{c ? `${formatDate(c.recordedAt)} by ${nameOf(c.recordedBy)}, given by ${GIVEN_BY[c.givenBy]}, notice ${c.noticeVersion}` : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {canRecord ? (
        <form onSubmit={record} aria-label="Record consent">
          <div className="grid">
            <label className="field"><span>Purpose</span>
              <select value={purpose} onChange={(e) => setPurpose(e.target.value as ConsentPurpose)}>
                {CONSENT_PURPOSES.map((p) => <option key={p} value={p}>{PURPOSE_LABELS[p]}</option>)}
              </select>
            </label>
            <label className="field"><span>Consent</span>
              <select value={status} onChange={(e) => setStatus(e.target.value as ConsentStatus)}>
                <option value="given">Given</option>
                <option value="withdrawn">Withdrawn</option>
              </select>
            </label>
            <label className="field"><span>Given by</span>
              <select value={givenBy} onChange={(e) => setGivenBy(e.target.value as ConsentGivenBy)}>
                <option value="patient">The patient</option>
                <option value="parent_or_guardian">A parent or guardian (for a minor)</option>
              </select>
            </label>
            <label className="field"><span>Notice shown to them</span>
              <select value={notice} onChange={(e) => setNotice(e.target.value)}>
                {CURRENT_NOTICES.map((n) => <option key={n.version} value={n.version}>{n.label}</option>)}
              </select>
            </label>
          </div>
          {chosenNotice?.draft && <p className="note">This notice is a draft that a lawyer has not approved yet. Use dummy patients only until it is approved.</p>}
          <button type="submit" className="primary">Record consent</button>
          {message && <p role="status">{message}</p>}
          {error !== null && <ErrorMessage error={error} />}
        </form>
      ) : (
        <p className="muted">Only practitioners and admins record consent.</p>
      )}

      {consents.data.history.length > 0 && (
        <>
          <button type="button" onClick={() => setShowHistory(!showHistory)}>{showHistory ? 'Hide history' : `Show history (${consents.data.history.length})`}</button>
          {showHistory && (
            <ol className="history" aria-label="Consent history">
              {consents.data.history.map((c, i) => (
                <li key={i}>{formatDate(c.recordedAt)} · {PURPOSE_LABELS[c.purpose]}: {c.status === 'given' ? 'given' : 'withdrawn'} by {GIVEN_BY[c.givenBy]} (notice {c.noticeVersion}), recorded by {nameOf(c.recordedBy)}</li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
