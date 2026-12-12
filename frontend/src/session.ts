import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { can, type MeResponse, type Role, type StaffList } from '@practice/shared';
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

export { ROLE_LABELS } from '@practice/shared';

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

/** How many drafts wait for review (people whose roles include the review queue). */
export function useWaitingCount(orgId: string | undefined, roles: readonly Role[] | undefined) {
  return useQuery({
    queryKey: ['queue', orgId, 'count'],
    queryFn: () => api<{ waiting: number }>(`/api/practices/${orgId}/review-queue?limit=1`),
    enabled: !!orgId && can(roles, 'reviewQueue'),
    select: (q) => q.waiting,
  });
}
