// Add a visit (new, or an old one from a paper record), or open an existing visit to view, edit,
// or (for practitioners) review it: verify, save and verify, or send it back with a note.
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { can, type EntryMode, type NewVisit, type PatientDetail, type PracticeMembership, type SavedVisit, type Visit, type VisitData, type VisitEdit, type VisitType, type Timeline } from '@practice/shared';
import { ApiError, api } from '../api.ts';
import { CURRENT_VERSION, configFor, copyableData, dataToSave, placeLabel, type FormConfig } from '../formConfig.ts';
import { useNames } from '../session.ts';
import { ErrorMessage, NotFound, RegistrationNeeded, formatDate, useCurrentPractice } from '../ui.tsx';
import { VisitForm } from '../VisitForm.tsx';
import { ScanViewer, pageReference, useScans } from '../scans.tsx';
import { useMedicines } from './MedicinesPage.tsx';
import { useBranches } from './BranchesPage.tsx';
import { FieldCheckPanel, useAiRun, useFieldCheck } from '../aiReading.tsx';

/** Passed to the page we return to after saving, so it can say what happened. */
export interface NoticeState {
  notice: { message: string; warnings: string[] };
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
      practice={practice}
      patient={{ id: patient.data.id, code: patient.data.code, visitCount: patient.data.visitCount }}
      config={config}
      mode={mode}
      existing={null}
    />
  );
}

/** /practices/:orgId/visits/:visitId (add ?from=review to return to the review queue) */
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
  return (
    <VisitEditor
      key={v.version}
      practice={practice}
      patient={{ id: v.patientId, code: v.patientCode, visitCount: 0 }}
      config={config}
      mode={v.entryMode}
      existing={v}
    />
  );
}

interface EditorProps {
  practice: PracticeMembership;
  patient: { id: string; code: string; visitCount: number };
  config: FormConfig;
  mode: EntryMode;
  existing: Visit | null;
}

const REVIEW_WORDS = { verified: 'Verified', reopened: 'Changed after verification, back to draft', sent_back: 'Sent back' } as const;

function VisitEditor({ practice, patient, config, mode, existing }: EditorProps) {
  const orgId = practice.id;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const appointmentId = !existing && mode === 'new' ? params.get('appointment') : null;
  const queryClient = useQueryClient();
  const nameOf = useNames(orgId);
  const scans = useScans(orgId, patient.id);
  const medicines = useMedicines(orgId);

  const initial = {
    visitDate: existing?.visitDate ?? (mode === 'new' ? todayLocal() : ''),
    visitType: existing?.visitType ?? ((patient.visitCount === 0 ? 'first_visit' : 'follow_up') as VisitType),
    data: existing?.data ?? {},
    sourceText: existing?.sourceText ?? '',
    sourcePageRef: existing?.sourcePageRef ?? '',
    scanIds: existing?.scanIds ?? [],
    branchId: existing?.branchId ?? '',
  };
  const [visitDate, setVisitDate] = useState(initial.visitDate);
  const [visitType, setVisitType] = useState<VisitType>(initial.visitType);
  const [data, setData] = useState<VisitData>(initial.data);
  const [sourceText, setSourceText] = useState(initial.sourceText);
  const [sourcePageRef, setSourcePageRef] = useState(initial.sourcePageRef);
  const [scanIds, setScanIds] = useState<string[]>(initial.scanIds);
  // Empty means the practice's main branch.
  const [branchId, setBranchId] = useState(initial.branchId);
  const branches = useBranches(orgId);
  // The page reference fills itself from the linked pages, until someone types their own.
  const [autoRef, setAutoRef] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [sendBackNote, setSendBackNote] = useState('');
  // Verifying a visit that may contain a name or phone number asks first (security review F3).
  const [confirmVerify, setConfirmVerify] = useState<null | 'verify' | 'save'>(null);
  // A visit filled in by AI: every field that was read is ticked by the practitioner before verifying (step 5).
  const location = useLocation();
  const arrived = (location.state as NoticeState | null)?.notice;
  const aiRun = useAiRun(orgId, existing?.aiRunId);
  const fieldCheck = useFieldCheck(existing?.aiRunId ? (aiRun.data?.output?.data ?? undefined) : undefined, dataToSave(config, data, visitType));

  const historical = mode === 'historical';
  // Open branches, plus the visit's own branch if it has since closed. Shown only when there is a choice.
  const branchChoices = (branches.data ?? []).filter((b) => b.status === 'active' || b.id === existing?.branchId);
  const mainBranch = branches.data?.find((b) => b.isMain)?.id ?? '';
  const isPractitioner = can(practice.roles, 'verify');
  // Only while their registration has been checked and is current (migration 014).
  const verified = existing?.status === 'verified';
  const fromAi = !!existing?.aiRunId;
  const mustTick = fromAi && !fieldCheck.allTicked;
  const canVerifyNow = isPractitioner && practice.registration === 'checked';
  const readOnly = verified && !can(practice.roles, 'editVerified');
  const fromReview = params.get('from') === 'review';
  const backUrl = fromReview ? `/practices/${orgId}/review` : `/practices/${orgId}/patients/${patient.id}`;
  const snapshot = (d: typeof initial) =>
    JSON.stringify([d.visitDate, d.visitType, dataToSave(config, d.data, d.visitType), d.sourceText.trim(), d.sourcePageRef.trim(), [...d.scanIds].sort(), d.branchId]);
  const dirty = snapshot({ visitDate, visitType, data, sourceText, sourcePageRef, scanIds, branchId }) !== snapshot(initial);
  const canSeeIdentity = can(practice.roles, 'identity');
  // Practitioners and admins only; the API always sends null to data entry.
  const flagged = existing?.possibleIdentifiers ?? [];
  const flaggedWords = flagged.map((p) => placeLabel(config, p)).join('; ');
  function askThenVerify(how: 'verify' | 'save') {
    if (flagged.length > 0) setConfirmVerify(how);
    else void (how === 'verify' ? verifyOnly() : save(true));
  }

  function linkPages(ids: string[]) {
    setScanIds(ids);
    const ref = pageReference(patient.code, scans.data ?? [], ids);
    if (!sourcePageRef.trim() || sourcePageRef === autoRef) setSourcePageRef(ref);
    setAutoRef(ref);
  }
  const lastReview = existing?.reviews.at(-1);
  const sentBack = existing && !verified && lastReview?.action === 'sent_back' ? lastReview : null;

  function done(message: string, warnings: string[] = []) {
    const state: NoticeState = { notice: { message, warnings } };
    navigate(backUrl, { state });
  }

  async function run(work: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await work();
      await queryClient.invalidateQueries();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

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

  function save(verify: boolean) {
    return run(async () => {
      if (!visitDate) throw new Error('Enter the visit date.');
      const toSave = dataToSave(config, data, visitType);
      let saved: SavedVisit;
      if (existing) {
        const edit: VisitEdit = {
          version: existing.version, visitDate, visitType, data: toSave,
          sourceText: sourceText.trim() || null, sourcePageRef: sourcePageRef.trim() || null, scanIds,
          ...(branchId && branchId !== existing.branchId ? { branchId } : {}),
          ...(verify ? { verify: true, ...(fromAi ? { checkedFields: fieldCheck.checkedFields } : {}) } : {}),
        };
        saved = await api<SavedVisit>(`/api/practices/${orgId}/visits/${existing.id}`, { method: 'PATCH', body: edit });
      } else {
        const body: NewVisit = {
          visitDate, visitType, entryMode: mode, schemaVersion: config.version, data: toSave,
          sourceText: historical ? sourceText.trim() || null : null,
          sourcePageRef: historical ? sourcePageRef.trim() || null : null,
          scanIds,
          ...(branchId ? { branchId } : {}),
          // Opened with Start visit from the queue: the visit is linked to that appointment.
          ...(appointmentId ? { appointmentId } : {}),
        };
        saved = await api<SavedVisit>(`/api/practices/${orgId}/patients/${patient.id}/visits`, { method: 'POST', body });
      }
      const day = formatDate(saved.visit.visitDate);
      const message = saved.visit.status === 'verified'
        ? `Saved and verified the visit on ${day} (patient ${patient.code}).`
        : `Saved the visit on ${day} as a draft (patient ${patient.code}).`;
      done(message, saved.warnings);
    });
  }

  function verifyOnly() {
    return run(async () => {
      const v = await api<Visit>(`/api/practices/${orgId}/visits/${existing!.id}/verify`, {
        method: 'POST', body: { version: existing!.version, ...(fromAi ? { checkedFields: fieldCheck.checkedFields } : {}) },
      });
      done(`Verified the visit on ${formatDate(v.visitDate)} (patient ${patient.code}).`);
    });
  }

  function sendBack() {
    return run(async () => {
      if (!sendBackNote.trim()) throw new Error('Write a note saying what needs checking.');
      await api<Visit>(`/api/practices/${orgId}/visits/${existing!.id}/send-back`, {
        method: 'POST', body: { version: existing!.version, note: sendBackNote.trim() },
      });
      done(`Sent the visit on ${formatDate(existing!.visitDate)} back with your note (patient ${patient.code}).`);
    });
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void save(false);
  }

  const title = existing ? `Visit on ${formatDate(existing.visitDate)}` : historical ? 'Add old visit from paper' : 'Add new visit';
  const showOriginalBeside = !!existing && isPractitioner && historical && !!existing.sourceText;
  const hasScans = (scans.data?.length ?? 0) > 0;
  const showSidePanel = (historical && hasScans) || showOriginalBeside || scanIds.length > 0;

  return (
    <main className={showSidePanel ? 'wide' : undefined}>
      <p><Link to={backUrl}>{fromReview ? '← Review queue' : `← Patient ${patient.code}`}</Link></p>
      <h1>{title}</h1>
      {existing && (
        <p className="muted">
          Patient {patient.code} · {verified ? 'Verified' : 'Draft'} · {existing.entryMode === 'historical' ? 'entered from paper' : 'new visit'}
          {' · '}entered by {nameOf(existing.enteredBy)} on {formatDate(existing.createdAt)}
          {verified && <> · verified by {nameOf(existing.verifiedBy)} on {formatDate(existing.verifiedAt)}</>}
          {' · '}form version {existing.schemaVersion}
          {fromAi && <> · {existing.dataOrigin === 'ai_extracted_edited' ? 'filled in by AI, then edited' : 'filled in by AI'}</>}
          {verified && can(practice.roles, 'dispense') && <> · <Link to={`/practices/${orgId}/dispensing/${existing.id}`}>Dispense medicines</Link></>}
        </p>
      )}
      {arrived && (
        <div className="card" role="status">
          <p>{arrived.message}</p>
          {arrived.warnings.length > 0 && <ul className="warnings">{arrived.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        </div>
      )}
      {fromAi && !verified && !isPractitioner && (
        <p className="card notice" role="note">AI filled in this visit from the pages. A practitioner checks every field before verifying it.</p>
      )}
      {sentBack && (
        <div className="card notice" role="note">
          <p><strong>Sent back by {nameOf(sentBack.byUser)} on {formatDate(sentBack.at)}:</strong> {sentBack.note}</p>
        </div>
      )}
      {flagged.length > 0 && (
        <div className="card notice" role="note">
          <p><strong>This visit may contain the patient's name or phone number</strong> in: {flaggedWords}.</p>
          <p className="muted">Replace any name with [name] and remove phone numbers before verifying. Names written in another script are not found, so still read the text.</p>
        </div>
      )}
      {readOnly && <p className="card">This visit has been verified. Only a practitioner or admin can change it.</p>}
      {existing && verified && !readOnly && (
        <p className="muted">Changing anything sends this visit back to draft{isPractitioner ? '. Use “Save changes and verify” if you have checked it.' : ' for a practitioner to verify again.'}</p>
      )}

      <div className={showSidePanel ? 'review-layout' : undefined}>
        {showSidePanel && (
          <aside className="card side" aria-label="Paper record">
            <h2>From the paper record</h2>
            {scans.data && scans.data.length > 0 && (
              <ScanViewer
                orgId={orgId}
                scans={scans.data}
                canSeeIdentity={canSeeIdentity}
                linked={scanIds}
                onLinkedChange={readOnly ? undefined : linkPages}
                startAt={scanIds[0]}
              />
            )}
            {scanIds.length > 0 && <p className="muted">{scanIds.length} {scanIds.length === 1 ? 'page' : 'pages'} linked to this visit.</p>}
            {showOriginalBeside && (
              <>
                <p className="muted">{existing!.sourcePageRef ?? 'No page reference'}</p>
                <pre className="source">{existing!.sourceText}</pre>
              </>
            )}
          </aside>
        )}
        <form onSubmit={onSubmit}>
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
              {branchChoices.length > 1 && (
                <label className="field">
                  <span>Branch</span>
                  <select value={branchId || mainBranch} onChange={(e) => setBranchId(e.target.value)}>
                    {branchChoices.map((b) => <option key={b.id} value={b.id}>{b.name}{b.status === 'closed' ? ' (closed)' : ''}</option>)}
                  </select>
                </label>
              )}
            </div>
            {!readOnly && <button type="button" onClick={copyPrevious}>Copy from previous visit</button>}
            {note && <p className="muted" role="status">{note}</p>}
          </fieldset>

          {historical && (
            <fieldset className="card" disabled={readOnly}>
              <legend>From the paper record</legend>
              <label className={flagged.includes('source_text') ? 'field wide flagged' : 'field wide'}>
                <span>Original text, as written{flagged.includes('source_text') && <span className="flag-note"> · may contain a name or phone number</span>}</span>
                <textarea rows={5} value={sourceText} onChange={(e) => setSourceText(e.target.value)} />
              </label>
              <p className="muted">Do not transcribe identity pages (such as page 1). Write [name] in place of any name.</p>
              <label className="field">
                <span>Page reference</span>
                <input value={sourcePageRef} onChange={(e) => setSourcePageRef(e.target.value)} placeholder="For example File 12, page 7" />
              </label>
            </fieldset>
          )}

          <VisitForm config={config} data={data} visitType={visitType} readOnly={readOnly} onChange={setData}
            medicines={medicines.data?.map((m) => m.name)} flagged={flagged} />

          {fromAi && !verified && isPractitioner && (aiRun.isError ? <ErrorMessage error={aiRun.error} />
            : aiRun.data ? <FieldCheckPanel config={config} check={fieldCheck} /> : <p>Loading what AI read…</p>)}

          {existing && existing.reviews.length > 0 && (
            <section className="card" aria-label="Review history">
              <h2>Review history</h2>
              <ol className="history">
                {existing.reviews.map((r, i) => (
                  <li key={i}>
                    {formatDate(r.at)} · {REVIEW_WORDS[r.action]} by {nameOf(r.byUser)}{r.note ? `: ${r.note}` : ''}
                  </li>
                ))}
              </ol>
            </section>
          )}

          {error !== null && <ErrorMessage error={error} />}
          {error instanceof ApiError && error.status === 409 && existing && (
            <button type="button" onClick={() => queryClient.invalidateQueries({ queryKey: ['visit', orgId, existing.id] })}>
              Reload the latest version
            </button>
          )}

          {!readOnly && (
            <div className="actions">
              {(!existing || dirty) && (
                <button type="submit" className={canVerifyNow && existing ? undefined : 'primary'} disabled={busy}>
                  {existing ? 'Save changes' : 'Save as draft'}
                </button>
              )}
              {canVerifyNow && existing && dirty && (
                <button type="button" className="primary" disabled={busy || mustTick} onClick={() => askThenVerify('save')}>Save changes and verify</button>
              )}
              {canVerifyNow && existing && !dirty && !verified && (
                <button type="button" className="primary" disabled={busy || mustTick} onClick={() => askThenVerify('verify')}>Verify</button>
              )}
              {isPractitioner && existing && !dirty && !verified && !sendBackOpen && (
                <button type="button" disabled={busy} onClick={() => setSendBackOpen(true)}>Send back with a note</button>
              )}
              <Link to={backUrl}>Cancel</Link>
            </div>
          )}
          {canVerifyNow && !verified && mustTick && (
            <p className="muted">Tick every field AI filled in before verifying ({fieldCheck.remaining} left).</p>
          )}
          {isPractitioner && !canVerifyNow && existing && !verified && <RegistrationNeeded orgId={orgId} />}
          {confirmVerify && (
            <div className="card notice" role="alertdialog" aria-label="Verify anyway?">
              <p>When it was last saved, this visit may have contained the patient's name or phone number in: {flaggedWords}. Verify anyway?</p>
              <div className="actions">
                <button type="button" className="primary" disabled={busy}
                  onClick={() => { const how = confirmVerify; setConfirmVerify(null); void (how === 'verify' ? verifyOnly() : save(true)); }}>
                  Verify anyway
                </button>
                <button type="button" onClick={() => setConfirmVerify(null)}>Go back</button>
              </div>
            </div>
          )}
          {sendBackOpen && (
            <div className="card">
              <label className="field wide">
                <span>What needs checking?</span>
                <textarea rows={3} value={sendBackNote} onChange={(e) => setSendBackNote(e.target.value)} placeholder="For example: dose unclear, check page 7" />
              </label>
              <div className="actions">
                <button type="button" className="primary" disabled={busy} onClick={sendBack}>Send back</button>
                <button type="button" onClick={() => setSendBackOpen(false)}>Cancel</button>
              </div>
            </div>
          )}
        </form>
      </div>
    </main>
  );
}

/** Today's date on this computer, as YYYY-MM-DD. */
function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
