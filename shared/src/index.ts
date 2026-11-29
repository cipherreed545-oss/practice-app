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

export { DEV_PRACTICES, DEV_USERS, type DevUser } from './devUsers.ts';
