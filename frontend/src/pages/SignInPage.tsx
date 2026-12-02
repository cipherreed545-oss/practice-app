import { Suspense, lazy, useState } from 'react';
import { useNavigate } from 'react-router';
import { takeSignOutReason } from '../auth.ts';
import { cognitoConfig, startSignIn } from '../cognito.ts';

// `import.meta.env.DEV` is replaced by `false` in production builds, so the bundler removes the
// development sign-in and the dummy user list entirely.
const DevSignIn = import.meta.env.DEV ? lazy(() => import('./DevSignIn.tsx')) : null;

export function SignInPage() {
  const navigate = useNavigate();
  const [idle] = useState(() => takeSignOutReason() === 'idle');
  const [leaving, setLeaving] = useState(false);
  const cognito = cognitoConfig();
  return (
    <main className="narrow">
      <h1>Sign in</h1>
      {idle && <p className="card" role="status">You were signed out after 15 minutes without activity.</p>}
      {cognito && (
        <section className="card" aria-label="Sign in with your account">
          <p>You will sign in with your email address, your password and a code from your authenticator app.</p>
          <button type="button" className="primary" disabled={leaving}
            onClick={() => { setLeaving(true); void startSignIn(cognito); }}>
            Sign in
          </button>
        </section>
      )}
      {DevSignIn && (
        <Suspense fallback={<p>Loading…</p>}>
          <DevSignIn onSignedIn={() => navigate('/', { replace: true })} />
        </Suspense>
      )}
      {!cognito && !DevSignIn && <p>Sign-in is not set up for this site yet.</p>}
    </main>
  );
}
