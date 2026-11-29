// Development only: sign in as one of the dummy users. This file is never part of a production
// build (see SignInPage and the build test).
import { useEffect, useState } from 'react';
import { DEV_USERS, type DevAccountList } from '@practice/shared';
import { signInAsDummyUser } from '../auth.ts';

export default function DevSignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The fixed dummy users, plus anyone an admin invited on this computer.
  const [accounts, setAccounts] = useState(DEV_USERS.map((u) => ({ id: u.id, label: u.label })));
  useEffect(() => {
    fetch('/api/dev/accounts')
      .then((r) => (r.ok ? (r.json() as Promise<DevAccountList>) : null))
      .then((list) => list && setAccounts(list.accounts))
      .catch(() => { /* keep the fixed list */ });
  }, []);

  async function choose(userId: string) {
    setBusy(true);
    setError(null);
    try {
      await signInAsDummyUser(userId);
      onSignedIn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Choose a dummy user</h2>
      <p className="muted">Development sign-in. Dummy data only. Each person sees only their own practice.</p>
      <ul className="choices">
        {accounts.map((u) => (
          <li key={u.id}>
            <button type="button" disabled={busy} onClick={() => choose(u.id)}>
              {u.label}
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}
