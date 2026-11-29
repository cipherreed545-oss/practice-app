import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MeResponse, PracticeMembership } from '@practice/shared';
import { api } from './api.ts';
import { getToken, onTokenChange } from './auth.ts';

/** The current access token; re-renders when someone signs in or out. */
export function useToken(): string | null {
  return useSyncExternalStore(onTokenChange, getToken);
}

/** Who am I, and which practices am I a member of? */
export function useMe() {
  const token = useToken();
  return useQuery({ queryKey: ['me', token], queryFn: () => api<MeResponse>('/api/me'), enabled: !!token });
}

export const ROLE_LABELS: Record<PracticeMembership['role'], string> = {
  admin: 'Admin',
  practitioner: 'Practitioner',
  data_entry: 'Data entry',
};
