// Where Cognito sends people back after signing in (/signed-in?code=...&state=...).
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { setTokens } from '../auth.ts';
import { cognitoConfig, completeSignIn, SignInFailed } from '../cognito.ts';

export function SignedInPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);   // the one-time code works once; never send it twice

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const c = cognitoConfig();
    if (!c) {
      setError('Sign-in is not set up for this site yet.');
      return;
    }
    const search = window.location.search;
    // Take the one-time code out of the address bar and the browser history straight away.
    window.history.replaceState(null, '', '/signed-in');
    completeSignIn(c, search)
      .then((tokens) => {
        setTokens(tokens);
        navigate('/', { replace: true });
      })
      .catch((e: unknown) => setError(e instanceof SignInFailed ? e.message : 'Sign-in did not complete. Please sign in again.'));
  }, [navigate]);

  return (
    <main className="narrow">
      <h1>Signing in</h1>
      {error ? (
        <>
          <p className="card error" role="alert">{error}</p>
          <p><Link to="/sign-in">Back to sign in</Link></p>
        </>
      ) : (
        <p>Just a moment…</p>
      )}
    </main>
  );
}
