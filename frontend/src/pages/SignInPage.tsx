import { Suspense, lazy } from 'react';
import { useNavigate } from 'react-router';

// `import.meta.env.DEV` is replaced by `false` in production builds, so the bundler removes the
// development sign-in and the dummy user list entirely.
const DevSignIn = import.meta.env.DEV ? lazy(() => import('./DevSignIn.tsx')) : null;

export function SignInPage() {
  const navigate = useNavigate();
  return (
    <main className="narrow">
      <h1>Sign in</h1>
      {DevSignIn ? (
        <Suspense fallback={<p>Loading…</p>}>
          <DevSignIn onSignedIn={() => navigate('/', { replace: true })} />
        </Suspense>
      ) : (
        <p>Sign-in is not set up for this site yet.</p>
      )}
    </main>
  );
}
