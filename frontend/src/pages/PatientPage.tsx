import { Link, useLocation, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { can, type PatientDetail, type Timeline } from '@practice/shared';
import { api } from '../api.ts';
import { useNames } from '../session.ts';
import { ErrorMessage, NotFound, formatDate, useCurrentPractice } from '../ui.tsx';
import type { NoticeState } from './VisitPage.tsx';
import { ScanPages } from '../scans.tsx';
import { ConsentSection } from '../ConsentSection.tsx';
import { IdentitySection } from '../IdentitySection.tsx';
import { PatientViews } from './AccessLogPage.tsx';
import { useBranches } from './BranchesPage.tsx';
import { ReadWithAi } from '../aiReading.tsx';
import { CURRENT_VERSION } from '../formConfig.ts';

/** "Saved…", "Verified…" or "Sent back…" after returning from a visit, with any warnings. */
export function Notice({ state }: { state: unknown }) {
  const notice = (state as NoticeState | null)?.notice;
  if (!notice) return null;
  return (
    <div className="card" role="status">
      <p>{notice.message}</p>
      {notice.warnings.length > 0 && (
        <>
          <p>Please check:</p>
          <ul className="warnings">
            {notice.warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        </>
      )}
    </div>
  );
}


export function PatientPage() {
  const { practice, loading } = useCurrentPractice();
  const { patientId } = useParams();
  const location = useLocation();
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
  const clinical = can(practice.roles, 'clinical');
  return (
    <main>
      <p><Link to={`/practices/${practice.id}/patients`}>← Patients</Link></p>
      <h1>Patient {p.code}</h1>
      <p className="muted">
        Added {formatDate(p.createdAt)} · {p.visitCount} {p.visitCount === 1 ? 'visit' : 'visits'} · last visit {formatDate(p.lastVisitDate)}
      </p>

      <Notice state={location.state} />

      {can(practice.roles, 'schedule') && (
        <p><Link to={`/practices/${practice.id}/appointments?${new URLSearchParams({ patient: p.code })}`}>Book an appointment</Link></p>
      )}
      {can(practice.roles, 'bill') && (
        <p><Link to={`/practices/${practice.id}/billing/new?${new URLSearchParams({ patient: p.code })}`}>Make an invoice</Link></p>
      )}

      {clinical ? (
        <>
          <p className="actions">
            <Link className="button primary" to={`${base}/visits/new?mode=historical`}>Add old visit from paper</Link>{' '}
            <Link className="button" to={`${base}/visits/new?mode=new`}>Add new visit</Link>
          </p>

          <TimelineList orgId={practice.id} patientId={p.id} />

          <ScanPages orgId={practice.id} patientId={p.id} canSeeIdentity={can(practice.roles, 'identity')} />
          <ReadWithAi orgId={practice.id} patientId={p.id} visitCount={p.visitCount} formVersion={CURRENT_VERSION} />
        </>
      ) : (
        <p className="muted">Visits and scanned pages are shown to practitioners, admins and data entry only.</p>
      )}

      <IdentitySection orgId={practice.id} patientId={p.id} canSee={can(practice.roles, 'identity')} />

      {clinical && <ConsentSection orgId={practice.id} patientId={p.id} canRecord={can(practice.roles, 'consent')} />}

      {can(practice.roles, 'admin') && <PatientViews orgId={practice.id} patientId={p.id} />}
    </main>
  );
}

function TimelineList({ orgId, patientId }: { orgId: string; patientId: string }) {
  const nameOf = useNames(orgId);
  const branches = useBranches(orgId);
  // Name the branch only when the practice has more than one.
  const branchOf = (id: string) => ((branches.data?.length ?? 0) > 1 ? branches.data!.find((b) => b.id === id)?.name : undefined);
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
                {branchOf(v.branchId) && <> · at {branchOf(v.branchId)}</>}
                {v.scanCount > 0 && <> · {v.scanCount} scanned {v.scanCount === 1 ? 'page' : 'pages'}</>}
                {' · '}
                entered by {nameOf(v.enteredBy)}
                {v.status === 'verified' && <> · verified by {nameOf(v.verifiedBy)} on {formatDate(v.verifiedAt)}</>}
              </p>
              {v.sentBack && (
                <p className="note">
                  Sent back by {nameOf(v.sentBack.byUser)} on {formatDate(v.sentBack.at)}: {v.sentBack.note}
                  {v.sentBack.changedSince && ' (changed since)'}
                </p>
              )}
              {v.complaints.length > 0 && <p>Complaints: {v.complaints.join(', ')}</p>}
              {v.medicines.length > 0 && <p>Medicines: {v.medicines.join(', ')}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
