// Dummy people for local development and tests only. They match db/seed/dummy.sql.
// These ids are not secrets: they only work with the development login, which the API
// refuses to enable outside APP_ENV=local or APP_ENV=test.
import type { Role } from './index.ts';

export const DEV_PRACTICES = {
  A: 'a0000000-0000-0000-0000-00000000000a',
  B: 'b0000000-0000-0000-0000-00000000000b',
} as const;

export interface DevUser {
  key: string;
  id: string;
  label: string;
  practice: string | null;
  roles: Role[];
}

export const DEV_USERS: readonly DevUser[] = [
  { key: 'a_admin', id: 'a1000000-0000-0000-0000-000000000001', label: 'Practice A admin', practice: DEV_PRACTICES.A, roles: ['admin'] },
  { key: 'a_pract', id: 'a1000000-0000-0000-0000-000000000002', label: 'Practice A practitioner', practice: DEV_PRACTICES.A, roles: ['practitioner'] },
  { key: 'a_entry', id: 'a1000000-0000-0000-0000-000000000003', label: 'Practice A data entry', practice: DEV_PRACTICES.A, roles: ['data_entry'] },
  { key: 'b_admin', id: 'b1000000-0000-0000-0000-000000000001', label: 'Practice B admin', practice: DEV_PRACTICES.B, roles: ['admin'] },
  { key: 'b_pract', id: 'b1000000-0000-0000-0000-000000000002', label: 'Practice B practitioner', practice: DEV_PRACTICES.B, roles: ['practitioner'] },
  { key: 'b_entry', id: 'b1000000-0000-0000-0000-000000000003', label: 'Practice B data entry', practice: DEV_PRACTICES.B, roles: ['data_entry'] },
  { key: 'nobody', id: 'c1000000-0000-0000-0000-000000000009', label: 'Signed in, no practice', practice: null, roles: [] },
];
