// Types and constants shared by the API and the web app.
export type Role = 'admin' | 'practitioner' | 'data_entry';

export interface PracticeMembership {
  id: string;
  name: string;
  role: Role;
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

export { DEV_PRACTICES, DEV_USERS, type DevUser } from './devUsers.ts';
