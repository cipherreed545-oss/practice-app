import { Link, Navigate } from 'react-router';
import { roleList } from '@practice/shared';
import { useMe } from '../session.ts';
import { ErrorMessage } from '../ui.tsx';

export function ChoosePracticePage() {
  const me = useMe();
  if (me.isPending) return <p>Loading…</p>;
  if (me.isError) return <ErrorMessage error={me.error} />;

  const practices = me.data.practices;
  if (practices.length === 1) return <Navigate to={`/practices/${practices[0]!.id}/patients`} replace />;

  return (
    <main className="narrow">
      <h1>Choose a practice</h1>
      {practices.length === 0 ? (
        <p>You are not a member of any practice yet. Ask your practice admin to add you.</p>
      ) : (
        <ul className="choices">
          {practices.map((p) => (
            <li key={p.id}>
              <Link className="button" to={`/practices/${p.id}/patients`}>
                {p.name} <span className="muted">({roleList(p.roles)})</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
