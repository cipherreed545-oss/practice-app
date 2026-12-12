import type { ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router';
import { signOut } from './auth.ts';
import { can, roleList } from '@practice/shared';
import { useMe, useToken, useWaitingCount } from './session.ts';
import { ChoosePracticePage } from './pages/ChoosePracticePage.tsx';
import { PatientPage } from './pages/PatientPage.tsx';
import { PatientsPage } from './pages/PatientsPage.tsx';
import { SignInPage } from './pages/SignInPage.tsx';
import { SignedInPage } from './pages/SignedInPage.tsx';
import { ExistingVisitPage, NewVisitPage } from './pages/VisitPage.tsx';
import { ReviewQueuePage } from './pages/ReviewQueuePage.tsx';
import { PeoplePage } from './pages/PeoplePage.tsx';
import { MedicinesPage } from './pages/MedicinesPage.tsx';
import { AccessLogPage } from './pages/AccessLogPage.tsx';
import { BranchesPage } from './pages/BranchesPage.tsx';
import { PharmacyPage } from './pages/PharmacyPage.tsx';
import { DispensingPage } from './pages/DispensingPage.tsx';
import { RegistrationPage } from './pages/RegistrationPage.tsx';
import { AppointmentsPage } from './pages/AppointmentsPage.tsx';
import { QueuePage } from './pages/QueuePage.tsx';
import { RoomsPage } from './pages/RoomsPage.tsx';
import { ProgrammePage, ProgrammesPage, ProgrammeTemplatesPage } from './pages/ProgrammesPage.tsx';
import { BillingPage, NewInvoicePage } from './pages/BillingPage.tsx';
import { GstReportPage, PriceListPage } from './pages/PriceListPage.tsx';
import { NotFound } from './ui.tsx';
import { useIdleSignOut } from './idle.ts';

export function App() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/signed-in" element={<SignedInPage />} />
      <Route path="/" element={<SignedIn><ChoosePracticePage /></SignedIn>} />
      <Route path="/practices/:orgId/patients" element={<SignedIn><PatientsPage /></SignedIn>} />
      <Route path="/practices/:orgId/patients/:patientId" element={<SignedIn><PatientPage /></SignedIn>} />
      <Route path="/practices/:orgId/patients/:patientId/visits/new" element={<SignedIn><NewVisitPage /></SignedIn>} />
      <Route path="/practices/:orgId/visits/:visitId" element={<SignedIn><ExistingVisitPage /></SignedIn>} />
      <Route path="/practices/:orgId/review" element={<SignedIn><ReviewQueuePage /></SignedIn>} />
      <Route path="/practices/:orgId/people" element={<SignedIn><PeoplePage /></SignedIn>} />
      <Route path="/practices/:orgId/medicines" element={<SignedIn><MedicinesPage /></SignedIn>} />
      <Route path="/practices/:orgId/pharmacy" element={<SignedIn><PharmacyPage /></SignedIn>} />
      <Route path="/practices/:orgId/dispensing" element={<SignedIn><DispensingPage /></SignedIn>} />
      <Route path="/practices/:orgId/dispensing/:visitId" element={<SignedIn><DispensingPage /></SignedIn>} />
      <Route path="/practices/:orgId/branches" element={<SignedIn><BranchesPage /></SignedIn>} />
      <Route path="/practices/:orgId/appointments" element={<SignedIn><AppointmentsPage /></SignedIn>} />
      <Route path="/practices/:orgId/queue" element={<SignedIn><QueuePage /></SignedIn>} />
      <Route path="/practices/:orgId/rooms" element={<SignedIn><RoomsPage /></SignedIn>} />
      <Route path="/practices/:orgId/billing" element={<SignedIn><BillingPage /></SignedIn>} />
      <Route path="/practices/:orgId/billing/new" element={<SignedIn><NewInvoicePage /></SignedIn>} />
      <Route path="/practices/:orgId/billing/invoices/:invoiceId" element={<SignedIn><BillingPage /></SignedIn>} />
      <Route path="/practices/:orgId/price-list" element={<SignedIn><PriceListPage /></SignedIn>} />
      <Route path="/practices/:orgId/gst-report" element={<SignedIn><GstReportPage /></SignedIn>} />
      <Route path="/practices/:orgId/registration" element={<SignedIn><RegistrationPage /></SignedIn>} />
      <Route path="/practices/:orgId/programmes" element={<SignedIn><ProgrammesPage /></SignedIn>} />
      <Route path="/practices/:orgId/programmes/:programmeId" element={<SignedIn><ProgrammePage /></SignedIn>} />
      <Route path="/practices/:orgId/programme-templates" element={<SignedIn><ProgrammeTemplatesPage /></SignedIn>} />
      <Route path="/practices/:orgId/access-log" element={<SignedIn><AccessLogPage /></SignedIn>} />
      <Route path="*" element={<SignedIn><NotFound /></SignedIn>} />
    </Routes>
  );
}

/** Shows the page only to someone signed in; everyone else goes to the sign-in page. */
function SignedIn({ children }: { children: ReactNode }) {
  const token = useToken();
  if (!token) return <Navigate to="/sign-in" replace />;
  return (
    <>
      <IdleGuard />
      <Header />
      {children}
    </>
  );
}

/** Signs out after 15 minutes without activity, with a warning a minute before. */
function IdleGuard() {
  const { warning, stay } = useIdleSignOut(() => signOut('idle'));   // the sign-in page says why
  if (!warning) return null;
  return (
    <div className="idle-warning" role="alertdialog" aria-label="You will be signed out soon">
      <p>You will be signed out in one minute because nothing has happened for a while.</p>
      <button type="button" className="primary" onClick={stay}>Stay signed in</button>
    </div>
  );
}

function Header() {
  const me = useMe();
  const { orgId } = useParams();
  const navigate = useNavigate();
  const practice = me.data?.practices.find((p) => p.id === orgId);
  const manyPractices = (me.data?.practices.length ?? 0) > 1;
  const waiting = useWaitingCount(practice?.id, practice?.roles);

  return (
    <header className="top no-print">
      <Link to={practice ? `/practices/${practice.id}/patients` : '/'} className="brand">
        Practice records
      </Link>
      {practice && (
        <span>
          {practice.name} · {roleList(practice.roles)}
          {manyPractices && <> · <Link to="/">Change practice</Link></>}
        </span>
      )}
      {practice && waiting.data !== undefined && (
        <Link to={`/practices/${practice.id}/review`}>Review queue ({waiting.data})</Link>
      )}
      {practice && can(practice.roles, 'seeSchedule') && <Link to={`/practices/${practice.id}/queue`}>Today's queue</Link>}
      {practice && can(practice.roles, 'seeSchedule') && <Link to={`/practices/${practice.id}/appointments`}>Appointments</Link>}
      {practice && can(practice.roles, 'seeProgrammes') && <Link to={`/practices/${practice.id}/programmes`}>Panchakarma</Link>}
      {practice && <Link to={`/practices/${practice.id}/medicines`}>Medicines</Link>}
      {practice && can(practice.roles, 'stock') && <Link to={`/practices/${practice.id}/pharmacy`}>Pharmacy</Link>}
      {practice && can(practice.roles, 'dispense') && <Link to={`/practices/${practice.id}/dispensing`}>Dispensing</Link>}
      {practice && can(practice.roles, 'bill') && <Link to={`/practices/${practice.id}/billing`}>Billing</Link>}
      {practice && can(practice.roles, 'admin') && <Link to={`/practices/${practice.id}/people`}>People</Link>}
      {practice && can(practice.roles, 'admin') && <Link to={`/practices/${practice.id}/branches`}>Branches</Link>}
      {practice && (can(practice.roles, 'verify') || can(practice.roles, 'admin')) && <Link to={`/practices/${practice.id}/registration`}>Registration</Link>}
      {practice && can(practice.roles, 'admin') && <Link to={`/practices/${practice.id}/access-log`}>Access log</Link>}
      <span className="spacer" />
      {me.data?.email && <span className="muted">{me.data.email}</span>}
      <button
        type="button"
        onClick={() => {
          signOut();
          navigate('/sign-in');
        }}
      >
        Sign out
      </button>
    </header>
  );
}
