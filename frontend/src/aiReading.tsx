// Reading scanned pages with AI (step 5d): the "Read pages with AI" card on a patient's page, and the
// field-by-field check a practitioner does on a visit filled in by AI before verifying it.
// Everything here is shown only when the API says reading is available; it is off by default.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { compareFields, type AiRun, type FieldComparison, type ScanReadingResult, type ScanReadingStatus, type VisitData, type VisitType } from '@practice/shared';
import { api } from './api.ts';
import { placeLabel, type FormConfig, type FormField } from './formConfig.ts';
import { ErrorMessage } from './ui.tsx';
import { useScans } from './scans.tsx';
import type { NoticeState } from './pages/VisitPage.tsx';

const SWITCHED_OFF = 'Reading pages with AI is switched off.';

/** Whether this practice can read pages with AI now (and why not). */
export function useScanReading(orgId: string) {
  return useQuery({
    queryKey: ['scan-reading', orgId],
    queryFn: () => api<ScanReadingStatus>(`/api/practices/${orgId}/scan-reading`),
    staleTime: 60_000,
  });
}

/** On a patient's page: choose pages, a date and a visit type, and have AI fill in a draft visit. */
export function ReadWithAi({ orgId, patientId, visitCount, formVersion }: { orgId: string; patientId: string; visitCount: number; formVersion: string }) {
  const navigate = useNavigate();
  const status = useScanReading(orgId);
  const scans = useScans(orgId, patientId);
  const [chosen, setChosen] = useState<string[]>([]);
  const [visitDate, setVisitDate] = useState('');
  const [visitType, setVisitType] = useState<VisitType>(visitCount === 0 ? 'first_visit' : 'follow_up');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (!status.data || (!status.data.available && status.data.reason === SWITCHED_OFF)) return null;
  if (!status.data.available) {
    return <p className="muted" aria-label="Reading pages with AI">{status.data.reason}</p>;
  }
  // Identity pages and page 1 are never sent (CLAUDE.md rule 16); the API refuses them too.
  const readable = (scans.data ?? []).filter((s) => s.status === 'active' && !s.isIdentityPage && s.pageNumber !== 1);
  if (readable.length === 0) return null;
  const max = status.data.maxPages;

  function toggle(id: string) {
    setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  }

  async function read() {
    setError(null);
    if (chosen.length === 0) { setError(new Error('Choose the pages of one visit.')); return; }
    if (chosen.length > max) { setError(new Error(`Choose at most ${max} pages at a time.`)); return; }
    if (!visitDate) { setError(new Error('Enter the visit date written on the pages.')); return; }
    setBusy(true);
    try {
      const ordered = readable.filter((s) => chosen.includes(s.id)).map((s) => s.id);
      const r = await api<ScanReadingResult>(`/api/practices/${orgId}/patients/${patientId}/scan-readings`, {
        method: 'POST', body: { scanIds: ordered, visitDate, visitType, schemaVersion: formVersion },
      });
      const state: NoticeState = { notice: { message: 'AI filled in a draft from the pages. Check every field against the page.', warnings: r.warnings } };
      navigate(`/practices/${orgId}/visits/${r.visit.id}`, { state });
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-label="Read pages with AI">
      <h2>Read pages with AI</h2>
      <p className="muted">
        Choose the pages of one visit. AI fills in a draft, which a practitioner checks field by field before verifying.
        Identity pages and page 1 are never sent.
      </p>
      <fieldset>
        <legend>Pages (at most {max})</legend>
        {readable.map((s) => (
          <label key={s.id} className="check">
            <input type="checkbox" checked={chosen.includes(s.id)} onChange={() => toggle(s.id)} />
            {s.pageNumber ? `Page ${s.pageNumber}` : 'Page without a number'}
          </label>
        ))}
      </fieldset>
      <div className="grid">
        <label className="field">
          <span>Visit date *</span>
          <input type="date" value={visitDate} onChange={(e) => setVisitDate(e.target.value)} />
        </label>
        <label className="field">
          <span>Visit type *</span>
          <select value={visitType} onChange={(e) => setVisitType(e.target.value as VisitType)}>
            <option value="first_visit">First visit</option>
            <option value="follow_up">Follow-up</option>
          </select>
        </label>
      </div>
      {error !== null && <ErrorMessage error={error} />}
      <button type="button" className="primary" disabled={busy} onClick={read}>{busy ? 'Reading the pages…' : 'Read with AI'}</button>
    </section>
  );
}

/** What AI read for a visit, as logged. */
export function useAiRun(orgId: string, runId: string | null | undefined) {
  return useQuery({
    queryKey: ['ai-run', orgId, runId],
    queryFn: () => api<{ run: AiRun; output: { data?: VisitData } | null }>(`/api/practices/${orgId}/ai-runs/${runId}`),
    enabled: !!runId,
  });
}

/** A field's label: "Complaints: Complaint, row 2". */
export function fieldLabel(config: FormConfig, field: string): string {
  const row = field.match(/\.(\d+)\./);
  const label = placeLabel(config, field.replace(/\.\d+\./g, '.'));
  return row ? `${label}, row ${Number(row[1]) + 1}` : label;
}

function fieldDef(config: FormConfig, field: string): FormField | undefined {
  const [first, ...rest] = field.replace(/\.\d+\./g, '.').split('.');
  let fields = config.sections.find((s) => s.id === first)?.fields;
  let found: FormField | undefined;
  for (const id of rest) {
    found = fields?.find((f) => f.id === id);
    fields = found?.cols;
  }
  return found;
}

/** A value as the form shows it: option codes as their words, lists joined. */
export function shownValue(config: FormConfig, field: string, value: unknown): string {
  if (value === null || value === undefined) return '(empty)';
  const options = fieldDef(config, field)?.options;
  const one = (v: unknown) => options?.find((o) => o.code === v)?.label_en ?? String(v);
  return Array.isArray(value) ? value.map(one).join(', ') : one(value);
}

const OUTCOME_WORDS = { kept: 'As read', changed: 'Changed', removed: 'Removed', added: 'Added by you' } as const;

/** A tick stays only while the field holds the value that was ticked. */
const tickKey = (f: FieldComparison) => `${f.field}=${JSON.stringify(f.current)}`;

/** The fields to tick, and whether all are ticked, for the visit as it is in the form now. */
export function useFieldCheck(read: VisitData | undefined, current: VisitData) {
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const fields = read ? compareFields(read, current) : [];
  const toTick = fields.filter((f) => f.outcome !== 'added');
  const checked = toTick.filter((f) => ticked.has(tickKey(f)));
  return {
    fields,
    allTicked: !!read && checked.length === toTick.length,
    remaining: toTick.length - checked.length,
    checkedFields: checked.map((f) => f.field),
    isTicked: (f: FieldComparison) => ticked.has(tickKey(f)),
    toggle: (f: FieldComparison) => setTicked((t) => {
      const next = new Set(t);
      if (next.has(tickKey(f))) next.delete(tickKey(f)); else next.add(tickKey(f));
      return next;
    }),
  };
}

/** The practitioner's list: each field AI filled in, what was read beside what the visit says now, with a tick. */
export function FieldCheckPanel({ config, check }: { config: FormConfig; check: ReturnType<typeof useFieldCheck> }) {
  return (
    <section className="card" aria-label="Check what AI read">
      <h2>Check what AI read</h2>
      <p className="muted">
        Compare each field with the page and tick it. Correct anything wrong in the form first; a changed field needs ticking again.
        {check.remaining > 0 ? ` ${check.remaining} still to tick.` : ' All fields ticked.'}
      </p>
      <table className="field-check">
        <thead><tr><th>Checked</th><th>Field</th><th>Read from the page</th><th>In the visit now</th></tr></thead>
        <tbody>
          {check.fields.map((f) => (
            <tr key={f.field} className={f.outcome}>
              <td>
                {f.outcome === 'added' ? '·' : (
                  <input type="checkbox" aria-label={`Checked: ${fieldLabel(config, f.field)}`} checked={check.isTicked(f)} onChange={() => check.toggle(f)} />
                )}
              </td>
              <td>{fieldLabel(config, f.field)}<br /><span className="muted">{OUTCOME_WORDS[f.outcome]}</span></td>
              <td>{f.outcome === 'added' ? '' : shownValue(config, f.field, f.read)}</td>
              <td>{shownValue(config, f.field, f.current)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
