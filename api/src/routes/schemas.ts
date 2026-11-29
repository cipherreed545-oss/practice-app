// Shared request and response schemas. Response schemas also act as filters: only the listed
// fields are ever sent, so a column added later (or an identity field) cannot leak by accident.
import { CONSENT_PURPOSES } from '@practice/shared';

export const uuid = { type: 'string', format: 'uuid' } as const;

export const practiceParams = {
  type: 'object',
  required: ['orgId'],
  additionalProperties: false,
  properties: { orgId: uuid },
} as const;

export const patientParams = {
  type: 'object',
  required: ['orgId', 'patientId'],
  additionalProperties: false,
  properties: { orgId: uuid, patientId: uuid },
} as const;

export const patientSummary = {
  type: 'object',
  required: ['id', 'code', 'createdAt', 'visitCount', 'lastVisitDate', 'hasIdentity'],
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    code: { type: 'string' },
    createdAt: { type: 'string', format: 'date-time' },
    visitCount: { type: 'integer' },
    lastVisitDate: { type: ['string', 'null'] },
    hasIdentity: { type: ['boolean', 'null'] },
  },
} as const;

export const consentRecord = {
  type: 'object',
  required: ['purpose', 'status', 'givenBy', 'noticeVersion', 'recordedBy', 'recordedAt'],
  additionalProperties: false,
  properties: {
    purpose: { type: 'string' },
    status: { type: 'string' },
    givenBy: { type: 'string' },
    noticeVersion: { type: 'string' },
    recordedBy: { type: 'string' },
    recordedAt: { type: 'string', format: 'date-time' },
  },
} as const;

export const consentBody = {
  type: 'object',
  required: ['purpose', 'status', 'givenBy', 'noticeVersion'],
  additionalProperties: false,
  properties: {
    purpose: { type: 'string', enum: [...CONSENT_PURPOSES] },
    status: { type: 'string', enum: ['given', 'withdrawn'] },
    givenBy: { type: 'string', enum: ['patient', 'parent_or_guardian'] },
    noticeVersion: { type: 'string', minLength: 1, maxLength: 40, pattern: '^[A-Za-z0-9._-]+$' },
  },
} as const;
