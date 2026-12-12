// Types and constants shared by the API and the web app.
import type { Role } from './roles.ts';

export * from './roles.ts';

export interface PracticeMembership {
  id: string;
  name: string;
  /** Every role the person holds in this practice (at least one). */
  roles: Role[];
  /** The person's own practitioner registration here: null when none has been entered. */
  registration: RegistrationStatus | null;
}

/** checked: the platform owner checked it and it has not expired, so the person may verify visits. */
export type RegistrationStatus = 'checked' | 'not_checked' | 'expired';

/** A practitioner's registration with their council, as entered in a practice. */
export interface Registration {
  userId: string;
  council: string;
  registrationNumber: string;
  /** YYYY-MM-DD, the last day it is valid. */
  validUntil: string;
  status: RegistrationStatus;
  checkedAt: string | null;
  updatedAt: string;
}

export interface RegistrationList {
  registrations: Registration[];
}

export interface RegistrationInput {
  council: string;
  registrationNumber: string;
  validUntil: string;
}

export interface MeResponse {
  userId: string;
  email: string | null;
  practices: PracticeMembership[];
}

export interface DevLoginResponse {
  accessToken: string;
  expiresInSeconds: number;
}

export interface PatientSummary {
  id: string;
  code: string;
  createdAt: string;
  visitCount: number;
  lastVisitDate: string | null;
  /** Whether name, phone or address are recorded. Null for data entry, who cannot see identity details. */
  hasIdentity: boolean | null;
}

/** Name, phone and address: practitioners and admins only. Kept apart from every other record. */
export interface PatientIdentity {
  fullName: string | null;
  phone: string | null;
  address: string | null;
  updatedAt: string | null;
}

export interface IdentitySearchResult {
  patientId: string;
  code: string;
  fullName: string;
}

export interface PatientList {
  patients: PatientSummary[];
  /** Pass as `after` to get the next page; null when there are no more. */
  nextAfter: string | null;
}

export const CONSENT_PURPOSES = ['care_record', 'ai_decision_support', 'ai_model_training', 'pooled_training'] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
export type ConsentStatus = 'given' | 'withdrawn';
export type ConsentGivenBy = 'patient' | 'parent_or_guardian';

export interface ConsentRecord {
  purpose: ConsentPurpose;
  status: ConsentStatus;
  givenBy: ConsentGivenBy;
  noticeVersion: string;
  recordedBy: string;
  recordedAt: string;
}

export interface PatientDetail extends PatientSummary {
  /** Latest consent per purpose. A purpose with no record has never been asked. */
  consents: ConsentRecord[];
}

export interface ConsentHistory {
  current: ConsentRecord[];
  /** Every record, newest first. Records are never changed; a withdrawal is a new record. */
  history: ConsentRecord[];
}

export type VisitType = 'first_visit' | 'follow_up';
export type EntryMode = 'new' | 'historical';
export type VisitStatus = 'draft' | 'verified';

/** Form data for one visit, shaped by the visit schema of its version (option codes, not labels). */
export type VisitData = Record<string, unknown>;

export interface Visit {
  id: string;
  patientId: string;
  patientCode: string;
  visitDate: string;
  visitType: VisitType;
  entryMode: EntryMode;
  status: VisitStatus;
  schemaVersion: string;
  data: VisitData;
  sourceText: string | null;
  sourcePageRef: string | null;
  dataOrigin: string;
  enteredBy: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  createdAt: string;
  /** Send back unchanged when editing; if someone else saved in between, the edit is refused. */
  version: string;
  /** Verifications, returns to draft and send-backs, oldest first. Never changed. */
  reviews: VisitReview[];
  /** Scanned pages that belong to this visit. */
  scanIds: string[];
  /** The branch of the practice where the visit took place. */
  branchId: string;
  /**
   * Practitioners and admins only: places whose text contains the patient's recorded name or phone number,
   * such as "complaints.notes" or "source_text". Always null for data entry operators.
   */
  possibleIdentifiers: string[] | null;
}

export type ReviewAction = 'verified' | 'reopened' | 'sent_back';

export interface VisitReview {
  action: ReviewAction;
  note: string | null;
  byUser: string | null;
  at: string;
}

export interface SentBack {
  note: string;
  byUser: string | null;
  at: string;
  /** The visit was changed after it was sent back. */
  changedSince: boolean;
}

export interface NewVisit {
  visitDate: string;
  visitType: VisitType;
  entryMode: EntryMode;
  schemaVersion: string;
  data: VisitData;
  sourceText?: string | null;
  sourcePageRef?: string | null;
  scanIds?: string[];
  /** Where the visit took place. Left out: the practice's main branch. */
  branchId?: string;
  /** The appointment this visit was started from (its consultation is linked to the visit). */
  appointmentId?: string;
}

export interface VisitEdit {
  version: string;
  visitDate?: string;
  visitType?: VisitType;
  data?: VisitData;
  sourceText?: string | null;
  sourcePageRef?: string | null;
  scanIds?: string[];
  /** Move the visit to another open branch. A verified visit then goes back to draft. */
  branchId?: string;
  /** Practitioners only: save the changes and verify the result, in one step. */
  verify?: boolean;
}

export interface SavedVisit {
  visit: Visit;
  /** Things worth a second look that do not stop the save, in plain English. */
  warnings: string[];
}

export interface TimelineEntry {
  id: string;
  branchId: string;
  visitDate: string;
  visitType: VisitType;
  entryMode: EntryMode;
  status: VisitStatus;
  schemaVersion: string;
  enteredBy: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  /** The practitioner's note, when the latest review sent this draft back. */
  sentBack: SentBack | null;
  /** Days since the previous visit in date order; null for the earliest. */
  daysSincePrevious: number | null;
  complaints: string[];
  medicines: string[];
  scanCount: number;
}

export interface Timeline {
  patient: { id: string; code: string };
  /** Oldest first, whatever order they were entered in. */
  visits: TimelineEntry[];
}

export interface QueueEntry {
  id: string;
  patientId: string;
  patientCode: string;
  visitDate: string;
  visitType: VisitType;
  entryMode: EntryMode;
  enteredBy: string | null;
  createdAt: string;
  sentBack: SentBack | null;
}

export interface ReviewQueue {
  /** All drafts waiting in this practice. */
  waiting: number;
  /** Grouped by patient code, each patient's visits oldest first. */
  visits: QueueEntry[];
  /** Pass as `offset` for the next page; null when there are no more. */
  nextOffset: number | null;
}

export interface StaffMember {
  userId: string;
  displayName: string;
}

export interface StaffList {
  staff: StaffMember[];
}

/** One scanned page image. The image itself is fetched from /api/practices/:orgId/scans/:id/image. */
export interface Scan {
  id: string;
  patientId: string;
  pageNumber: number | null;
  rotation: 0 | 90 | 180 | 270;
  /** Identity pages (such as page 1) open only for practitioners and admins. */
  isIdentityPage: boolean;
  status: 'active' | 'withdrawn';
  contentType: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  uploadedBy: string | null;
  uploadedAt: string;
  /** Visits this page is linked to, oldest first. */
  visitIds: string[];
}

export interface ScanList {
  scans: Scan[];
}

/** Someone who is or was in the practice. Shown to the practice's admins only. */
export interface Member {
  userId: string;
  displayName: string | null;
  email: string | null;
  roles: Role[];
  status: 'active' | 'removed';
  updatedAt: string;
}

export interface MemberList {
  members: Member[];
}

export interface NewMember {
  email: string;
  displayName: string;
  roles: Role[];
}

/** Development only: everyone who can use the "Choose a dummy user" sign-in. */
export interface DevAccountList {
  accounts: { id: string; label: string }[];
}

export type AccessKind = 'patient' | 'timeline' | 'visit' | 'identity' | 'identity_search' | 'scans' | 'scan_image'
  | 'consents' | 'members' | 'review_queue' | 'access_log' | 'schedule' | 'queue';

/** One view of a record. Search words are never kept, only how many results a search returned. */
export interface AccessLogEntry {
  id: number;
  at: string;
  userId: string;
  kind: AccessKind;
  patientId: string | null;
  patientCode: string | null;
  objectId: string | null;
  resultCount: number | null;
}

export interface AccessLog {
  entries: AccessLogEntry[];
  /** Pass as `before` for older entries; null when there are no more. */
  nextBefore: number | null;
}

export { CONSENT_NOTICES, CURRENT_NOTICES, type ConsentNotice } from './consentNotices.ts';
/** One medicine on a practice's list (formulary). Retired medicines stay for old records. */
/** A place the practice works from. Every practice has one main branch; others are closed, never deleted. */
export interface Branch {
  id: string;
  name: string;
  isMain: boolean;
  status: 'active' | 'closed';
  createdAt: string;
}

export interface BranchList {
  branches: Branch[];
}

export interface BranchEdit {
  name?: string;
  status?: 'active' | 'closed';
}

export interface Medicine {
  name: string;
  active: boolean;
  createdAt: string;
}

export interface MedicineList {
  medicines: Medicine[];
}

export interface MedicinesAdded {
  added: string[];
  /** Names already on the list (or repeated in the paste), left as they were. */
  skipped: string[];
}

export { DEV_PRACTICES, DEV_USERS, type DevUser } from './devUsers.ts';

/** A code from the shared vocabulary, such as a diagnosis code (migration 015). */
export interface Term {
  code: string;
  labelEn: string;
  labelMr: string | null;
  /** False once it is no longer offered; records that already have it keep it. */
  active: boolean;
}

export interface TermList {
  terms: Term[];
}

// ---- Appointments and the live queue (clinic suite step 2, migration 016) -----------------------

export const APPOINTMENT_KINDS = ['in_clinic', 'video', 'new_patient', 'therapy'] as const;
export type AppointmentKind = (typeof APPOINTMENT_KINDS)[number];
export const APPOINTMENT_KIND_LABELS: Record<AppointmentKind, string> = {
  in_clinic: 'In clinic',
  video: 'Video',
  new_patient: 'New patient',
  therapy: 'Therapy',
};

export type AppointmentStatus = 'booked' | 'checked_in' | 'in_consult' | 'done' | 'cancelled' | 'no_show';
export const APPOINTMENT_STATUS_LABELS: Record<AppointmentStatus, string> = {
  booked: 'Booked',
  checked_in: 'Waiting',
  in_consult: 'In consultation',
  done: 'Done',
  cancelled: 'Cancelled',
  no_show: 'Did not come',
};

export interface Room {
  id: string;
  branchId: string;
  name: string;
  status: 'active' | 'closed';
  createdAt: string;
}

export interface RoomList {
  rooms: Room[];
}

/** Someone who can be booked: practitioners, visiting practitioners and therapists. */
export interface ScheduleStaff {
  userId: string;
  displayName: string | null;
  roles: Role[];
}

export interface Appointment {
  id: string;
  branchId: string;
  patientId: string;
  patientCode: string;
  /** Shown only to roles that may see names (admins, practitioners, front desk); null for others. */
  patientName: string | null;
  kind: AppointmentKind;
  walkIn: boolean;
  staffId: string | null;
  roomId: string | null;
  startsAt: string;
  endsAt: string;
  status: AppointmentStatus;
  queueNumber: number | null;
  checkedInAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** The visit opened from this appointment; shown only to roles that read visits. */
  visitId: string | null;
}

export interface AppointmentList {
  appointments: Appointment[];
}

export interface NewAppointment {
  branchId: string;
  patientId: string;
  kind: AppointmentKind;
  staffId: string;
  roomId?: string | null;
  startsAt: string;
  endsAt: string;
}

export interface NewWalkIn {
  branchId: string;
  patientId: string;
  kind: Exclude<AppointmentKind, 'video'>;
  staffId?: string | null;
  roomId?: string | null;
}

export interface AppointmentMove {
  branchId?: string;
  kind?: AppointmentKind;
  staffId?: string;
  roomId?: string | null;
  startsAt?: string;
  endsAt?: string;
}

export interface BlockedTime {
  id: string;
  staffId: string | null;
  roomId: string | null;
  kind: 'leave' | 'blocked';
  startsAt: string;
  endsAt: string;
  status: 'active' | 'cancelled';
}

export interface BlockedTimeList {
  blockedTimes: BlockedTime[];
}

export interface NewBlockedTime {
  staffId?: string | null;
  roomId?: string | null;
  kind: 'leave' | 'blocked';
  startsAt: string;
  endsAt: string;
}

/** Saved leave or blocked time, with the appointments still booked inside it (they are not cancelled). */
export interface SavedBlockedTime {
  blockedTime: BlockedTime;
  clashes: Appointment[];
}

/** The live queue of one branch for today (India time). */
export interface Queue {
  day: string;
  branchId: string;
  appointments: Appointment[];
}
