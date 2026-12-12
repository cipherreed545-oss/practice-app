// Shared pieces of the appointment screens (clinic suite step 2): days and times in India time,
// and the look-ups every schedule screen needs. Dummy data only in tests.
import { useQuery } from '@tanstack/react-query';
import type { Appointment, PatientList, RoomList, ScheduleStaff } from '@practice/shared';
import { api } from './api.ts';

const INDIA = 'Asia/Kolkata';

/** Today's date in India (YYYY-MM-DD), whatever this computer's time zone. */
export function indiaToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: INDIA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The India date of a moment (YYYY-MM-DD). */
export function indiaDay(iso: string): string {
  return indiaToday(new Date(iso));
}

/** A clock time in India, such as "9:30 am". */
export function indiaTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', { timeZone: INDIA, hour: 'numeric', minute: '2-digit' });
}

/** The India clock time of a moment as HH:MM, for a time input. */
export function indiaClock(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: INDIA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

/** A moment from an India date and clock time (HH:MM). */
export function atIndia(day: string, clock: string): string {
  return `${day}T${clock}:00+05:30`;
}

export function addMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}

/** The Monday of the week that holds this day. */
export function weekStart(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const weekday = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();   // 0 is Sunday
  return addDays(day, -((weekday + 6) % 7));
}

/** A day heading, such as "Monday 14 Dec 2026". */
export function dayHeading(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
}

export function useScheduleStaff(orgId: string) {
  return useQuery({
    queryKey: ['schedule-staff', orgId],
    queryFn: () => api<{ staff: ScheduleStaff[] }>(`/api/practices/${orgId}/schedule-staff`),
    staleTime: 5 * 60_000,
    select: (r) => r.staff,
  });
}

export function useRooms(orgId: string) {
  return useQuery({
    queryKey: ['rooms', orgId],
    queryFn: () => api<RoomList>(`/api/practices/${orgId}/rooms`),
    staleTime: 5 * 60_000,
    select: (r) => r.rooms,
  });
}

/** The person's name, or a plain stand-in when the list does not have them. */
export function staffName(staff: ScheduleStaff[] | undefined, id: string | null): string {
  if (!id) return 'Anyone free';
  return staff?.find((s) => s.userId === id)?.displayName ?? 'A former member of staff';
}

/** How the patient is shown: their name where this person may see names, else their code. */
export function patientLabel(a: Appointment): string {
  return a.patientName ? `${a.patientName} (${a.patientCode})` : a.patientCode;
}

/** Finds a patient by their exact code. Codes are stored in capitals. */
export async function patientByCode(orgId: string, code: string): Promise<{ id: string; code: string }> {
  const wanted = code.trim().toUpperCase();
  const r = await api<PatientList>(`/api/practices/${orgId}/patients?${new URLSearchParams({ code: wanted, limit: '5' })}`);
  const p = r.patients.find((x) => x.code.toUpperCase() === wanted);
  if (!p) throw new Error(`No patient has the code ${wanted}. Add them on the Patients page first.`);
  return p;
}
