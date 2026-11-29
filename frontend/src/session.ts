import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MeResponse, PracticeMembership, StaffList } from '@practice/shared';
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

/** Turns a user id into words for the screen: "you", a colleague's display name, or a fallback. */
export function useNames(orgId: string | undefined): (userId: string | null) => string {
  const me = useMe();
  const staff = useQuery({
    queryKey: ['staff', orgId],
    queryFn: () => api<StaffList>(`/api/practices/${orgId}/staff`),
    enabled: !!orgId,
    staleTime: 5 * 60_000,
  });
  return (userId) => {
    if (!userId) return 'unknown';
    if (userId === me.data?.userId) return 'you';
    if (!staff.data) return '…'; // names still loading: never show a wrong name
    return staff.data.staff.find((s) => s.userId === userId)?.displayName ?? 'a former colleague';
  };
}

/** How many drafts wait for review (practitioners and admins only). */
export function useWaitingCount(orgId: string | undefined, role: PracticeMembership['role'] | undefined) {
  return useQuery({
    queryKey: ['queue', orgId, 'count'],
    queryFn: () => api<{ waiting: number }>(`/api/practices/${orgId}/review-queue?limit=1`),
    enabled: !!orgId && (role === 'practitioner' || role === 'admin'),
    select: (q) => q.waiting,
  });
}
