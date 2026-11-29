// Add a visit (new, or an old one from a paper record), or open an existing visit to view or edit it.
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { EntryMode, NewVisit, PatientDetail, SavedVisit, Timeline, Visit, VisitData, VisitEdit, VisitType } from '@practice/shared';
import { ApiError, api } from '../api.ts';
import { CURRENT_VERSION, configFor, copyableData, dataToSave, type FormConfig } from '../formConfig.ts';
import { ErrorMessage, NotFound, formatDate, useCurrentPractice } from '../ui.tsx';
import { VisitForm } from '../VisitForm.tsx';

export interface SavedState {
  saved: { visitDate: string; warnings: string[] };
}

/** /practices/:orgId/patients/:patientId/visits/new?mode=historical|new */
export function NewVisitPage() {
  const { practice, loading } = useCurrentPractice();
  const { patientId } = useParams();
  const [params] = useSearchParams();
  const mode: EntryMode = params.get('mode') === 'new' ? 'new' : 'historical';
  const patient = useQuery({
    queryKey: ['patient', practice?.id, patientId],
    queryFn: () => api<PatientDetail>(`/api/practices/${practice!.id}/patients/${patientId}`),
    enabled: !!practice && !!patientId,
    retry: false,
  });
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (patient.isPending) return <p>Loading…</p>;
  if (patient.isError) return <NotFound />;
  const config = configFor(CURRENT_VERSION);
  if (!config) return <ErrorMessage error={new Error(`Form version ${CURRENT_VERSION} is missing from this build.`)} />;
  return (
    <VisitEditor
      key={mode}
      orgId={practice.id}
      patient={{ id: patient.data.id, code: patient.data.code, visitCount: patient.data.visitCount }}
      config={config}
      mode={mode}
      existing={null}
      readOnly={false}
    />
  );
}

/** /practices/:orgId/visits/:visitId */
export function ExistingVisitPage() {
  const { practice, loading } = useCurrentPractice();
  const { visitId } = useParams();
  const visit = useQuery({
    queryKey: ['visit', practice?.id, visitId],
    queryFn: () => api<Visit>(`/api/practices/${practice!.id}/visits/${visitId}`),
    enabled: !!practice && !!visitId,
    retry: false,
  });
  if (loading) return <p>Loading…</p>;
  if (!practice) return <NotFound />;
  if (visit.isPending) return <p>Loading…</p>;
  if (visit.isError) return <NotFound />;
  const v = visit.data;
  const config = configFor(v.schemaVersion);
  if (!config) return <ErrorMessage error={new Error(`Form version ${v.schemaVersion} is missing from this build.`)} />;
  const readOnly = v.status === 'verified' && practice.role === 'data_entry';
  return (
    <VisitEditor
      key={v.version}
      orgId={practice.id}
      patient={{ id: v.patientId, code: v.patientCode, visitCount: 0 }}
      config={config}
      mode={v.entryMode}
      existing={v}
      readOnly={readOnly}
    />
  );
}

interface EditorProps {
  orgId: string;
  patient: { id: string; code: string; visitCount: number };
  config: FormConfig;
  mode: EntryMode;
  existing: Visit | null;
  readOnly: boolean;
}

function VisitEditor({ orgId, patient, config, mode, existing, readOnly }: EditorProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [visitDate, setVisitDate] = useState(existing?.visitDate ?? (mode === 'new' ? todayLocal() : ''));
  const [visitType, setVisitType] = useState<VisitType>(existing?.visitType ?? (patient.visitCount === 0 ? 'first_visit' : 'follow_up'));
  const [data, setData] = useState<VisitData>(existing?.data ?? {});
  const [sourceText, setSourceText] = useState(existing?.sourceText ?? '');
  const [sourcePageRef, setSourcePageRef] = useState(existing?.sourcePageRef ?? '');
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const timelineUrl = `/practices/${orgId}/patients/${patient.id}`;
  const historical = mode === 'historical';

  async function copyPrevious() {
    setNote(null);
    setError(null);
    try {
      const tl = await api<Timeline>(`/api/practices/${orgId}/patients/${patient.id}/timeline`);
      const before = tl.visits.filter((v) => v.id !== existing?.id && (!visitDate || v.visitDate <= visitDate));
      const prev = before.at(-1);
      if (!prev) {
        setNote(visitDate ? 'There is no earlier visit to copy from.' : 'There is no visit to copy from yet.');
        return;
      }
      const full = await api<Visit>(`/api/practices/${orgId}/visits/${prev.id}`);
      setData(copyableData(config, full.data));
      setNote(`Copied from the visit on ${formatDate(prev.visitDate)}. Change anything that is different.`);
    } catch (e) {
      setError(e);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!visitDate) {
      setError(new Error('Enter the visit date.'));
      return;
    }
    setSaving(true);
    const toSave = dataToSave(config, data, visitType);
    try {
      let saved: SavedVisit;
      if (existing) {
        const edit: VisitEdit = { version: existing.version, visitDate, visitType, data: toSave, sourceText: sourceText.trim() || null, sourcePageRef: sourcePageRef.trim() || null };
        saved = await api<SavedVisit>(`/api/practices/${orgId}/visits/${existing.id}`, { method: 'PATCH', body: edit });
      } else {
        const body: NewVisit = {
          visitDate, visitType, entryMode: mode, schemaVersion: config.version, data: toSave,
          sourceText: historical ? sourceText.trim() || null : null,
          sourcePageRef: historical ? sourcePageRef.trim() || null : null,
        };
        saved = await api<SavedVisit>(`/api/practices/${orgId}/patients/${patient.id}/visits`, { method: 'POST', body });
      }
      await queryClient.invalidateQueries();
      const state: SavedState = { saved: { visitDate: saved.visit.visitDate, warnings: saved.warnings } };
      navigate(timelineUrl, { state });
    } catch (err) {
      setError(err);
      setSaving(false);
    }
  }

  const title = existing
    ? `Visit on ${formatDate(existing.visitDate)}`
    : historical ? 'Add old visit from paper' : 'Add new visit';

  return (
    <main>
      <p><Link to={timelineUrl}>← Patient {patient.code}</Link></p>
      <h1>{title}</h1>
      {existing && (
        <p className="muted">
          {existing.status === 'verified' ? 'Verified' : 'Draft'} · {existing.entryMode === 'historical' ? 'entered from paper' : 'new visit'} · form version {existing.schemaVersion}
        </p>
      )}
      {readOnly && <p className="card">This visit has been verified. Only a practitioner or admin can change it.</p>}
      <form onSubmit={save}>
        <fieldset className="card" disabled={readOnly}>
          <legend>Visit</legend>
          <div className="grid">
            <label className="field">
              <span>Visit date *</span>
              <input type="date" required value={visitDate} max={todayLocal()} onChange={(e) => setVisitDate(e.target.value)} />
            </label>
            <label className="field">
              <span>Visit type *</span>
              <select value={visitType} onChange={(e) => setVisitType(e.target.value as VisitType)}>
                <option value="first_visit">First visit · पहिली भेट</option>
                <option value="follow_up">Follow-up · पुढील भेट</option>
              </select>
            </label>
          </div>
          {!readOnly && (
            <button type="button" onClick={copyPrevious}>Copy from previous visit</button>
          )}
          {note && <p className="muted" role="status">{note}</p>}
        </fieldset>

        {historical && (
          <fieldset className="card" disabled={readOnly}>
            <legend>From the paper record</legend>
            <label className="field wide">
              <span>Original text, as written</span>
              <textarea rows={5} value={sourceText} onChange={(e) => setSourceText(e.target.value)} />
            </label>
            <p className="muted">Do not transcribe identity pages (such as page 1). Write [name] in place of any name.</p>
            <label className="field">
              <span>Page reference</span>
              <input value={sourcePageRef} onChange={(e) => setSourcePageRef(e.target.value)} placeholder="For example File 12, page 7" />
            </label>
          </fieldset>
        )}

        <VisitForm config={config} data={data} visitType={visitType} readOnly={readOnly} onChange={setData} />

        {error !== null && <ErrorMessage error={error} />}
        {error instanceof ApiError && error.status === 409 && (
          <button type="button" onClick={() => queryClient.invalidateQueries({ queryKey: ['visit', orgId, existing?.id] })}>
            Reload the latest version
          </button>
        )}
        {!readOnly && (
          <p className="actions">
            <button type="submit" className="primary" disabled={saving}>
              {saving ? 'Saving…' : existing ? 'Save changes' : 'Save as draft'}
            </button>{' '}
            <Link to={timelineUrl}>Cancel</Link>
          </p>
        )}
      </form>
    </main>
  );
}

/** Today's date on this computer, as YYYY-MM-DD. */
function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
