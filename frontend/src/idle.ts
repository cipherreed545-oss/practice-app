// Automatic sign-out after a period without activity (decision 2026-11-30: 15 minutes, with a
// warning a minute before). Clinic computers are often shared; a forgotten signed-in tab should not
// stay open to the next person.
import { useEffect, useRef, useState } from 'react';

export const IDLE_SIGN_OUT_MS = 15 * 60_000;
export const IDLE_WARNING_MS = 60_000;
const ACTIVITY = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'wheel'] as const;

export function useIdleSignOut(onTimeout: () => void, timeoutMs = IDLE_SIGN_OUT_MS, warningMs = IDLE_WARNING_MS) {
  const [warning, setWarning] = useState(false);
  const reset = useRef<() => void>(() => {});
  const timeout = useRef(onTimeout);
  timeout.current = onTimeout;

  useEffect(() => {
    let warnTimer: ReturnType<typeof setTimeout>;
    let outTimer: ReturnType<typeof setTimeout>;
    let last = 0;
    const schedule = () => {
      clearTimeout(warnTimer);
      clearTimeout(outTimer);
      setWarning(false);
      warnTimer = setTimeout(() => setWarning(true), timeoutMs - warningMs);
      outTimer = setTimeout(() => timeout.current(), timeoutMs);
    };
    const activity = () => {
      const now = Date.now();
      if (now - last < 1000) return;   // at most once a second
      last = now;
      schedule();
    };
    reset.current = schedule;
    schedule();
    for (const e of ACTIVITY) window.addEventListener(e, activity, { passive: true });
    return () => {
      clearTimeout(warnTimer);
      clearTimeout(outTimer);
      for (const e of ACTIVITY) window.removeEventListener(e, activity);
    };
  }, [timeoutMs, warningMs]);

  return { warning, stay: () => reset.current() };
}
