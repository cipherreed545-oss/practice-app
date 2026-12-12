// Panchakarma programmes (clinic suite step 7, migration 040): templates, a patient's programme planned
// from one, its sessions booked as therapy appointments, procedure consent and session notes.

export const PROGRAMME_PHASES = ['preparation', 'main', 'recovery'] as const;
export type ProgrammePhase = (typeof PROGRAMME_PHASES)[number];

export const PHASE_LABELS: Record<ProgrammePhase, string> = {
  preparation: 'Preparation',
  main: 'Main therapy',
  recovery: 'Recovery',
};

export type ProgrammeStatus = 'active' | 'completed' | 'stopped';
export type SessionStatus = 'planned' | 'done' | 'cancelled';

/**
 * Procedure consent forms that can be chosen when recording a patient's consent to a programme. The
 * wording is the practice's own signed form until a lawyer has reviewed it. Add new versions; never
 * remove or rename one, because recorded consents keep the version they were given under.
 */
export const PROCEDURE_CONSENT_FORMS = [
  {
    version: 'practice-form-2026-12',
    label: "The practice's own signed consent form (not yet reviewed by a lawyer)",
    current: true,
  },
] as const;
export const CURRENT_PROCEDURE_FORMS = PROCEDURE_CONSENT_FORMS.filter((f) => f.current).map((f) => f.version);

export interface TemplateItem {
  dayNo: number;
  position: number;
  phase: ProgrammePhase;
  therapy: string;
  minutes: number;
  oilMedicineId: string | null;
  oilMedicine: string | null;
  oilQuantity: number | null;
}

export interface ProgrammeTemplate {
  id: string;
  name: string;
  days: number;
  description: string | null;
  status: 'active' | 'retired';
  items: TemplateItem[];
}

export interface NewTemplateItem {
  dayNo: number;
  phase: ProgrammePhase;
  therapy: string;
  minutes: number;
  oilMedicineId?: string | null;
  oilQuantity?: number | null;
}

export interface NewTemplate {
  name: string;
  days: number;
  description?: string | null;
  items: NewTemplateItem[];
}

export interface ProgrammeBalance {
  /** Sessions in the package when the programme was planned. */
  included: number;
  done: number;
  cancelled: number;
  /** Planned and not given yet. */
  remaining: number;
  /** Of the remaining, how many hold a booked appointment. */
  booked: number;
}

export interface ProgrammeSummary {
  id: string;
  branchId: string;
  patientId: string;
  patientCode: string;
  templateId: string;
  name: string;
  days: number;
  startDate: string;
  endDate: string;
  status: ProgrammeStatus;
  stopReason: string | null;
  consentGiven: boolean;
  balance: ProgrammeBalance;
}

export interface ProgrammeSession {
  id: string;
  dayNo: number;
  date: string;
  position: number;
  phase: ProgrammePhase;
  therapy: string;
  minutes: number;
  oilMedicineId: string | null;
  oilMedicine: string | null;
  oilQuantity: number | null;
  status: SessionStatus;
  cancelReason: string | null;
  doneAt: string | null;
  /** Oil taken from pharmacy stock when the session started, per batch, less any taken back (migration 041). */
  oilUsed: { batchId: string; batchNo: string; unit: string; used: number }[];
  /** The session's current appointment, if it has one (it may be cancelled or a no-show). */
  appointment: {
    id: string;
    staffId: string | null;
    roomId: string | null;
    startsAt: string;
    endsAt: string;
    status: string;
  } | null;
}

export interface ProgrammeConsent {
  status: 'given' | 'withdrawn';
  givenBy: 'patient' | 'guardian';
  noticeVersion: string;
  scanId: string | null;
  recordedBy: string | null;
  recordedAt: string;
}

export interface SessionNote {
  id: string;
  sessionId: string;
  note: string;
  createdBy: string | null;
  createdAt: string;
}

export interface ProgrammeDetail extends ProgrammeSummary {
  sessions: ProgrammeSession[];
  consents: ProgrammeConsent[];
  notes: SessionNote[];
}

/** One session on a day's list for therapists: which therapy, for which patient and programme. */
export interface SessionListItem {
  sessionId: string;
  programmeId: string;
  programmeName: string;
  patientId: string;
  patientCode: string;
  dayNo: number;
  days: number;
  phase: ProgrammePhase;
  therapy: string;
  minutes: number;
  status: SessionStatus;
  consentGiven: boolean;
  appointmentId: string;
  staffId: string | null;
  roomId: string | null;
  startsAt: string;
  endsAt: string;
  appointmentStatus: string;
}
