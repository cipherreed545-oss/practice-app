import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { PatientList, PatientSummary } from '@practice/shared';
import { api } from '../api.ts';
import { ErrorMessage, NotFound, formatDate, useCurrentPractice } from '../ui.tsx';

export function PatientsPage() {
  const { practice, loading, error } = useCurrentPractice();
  if (loading) return <p>Loading…</p>;
  if (error) return <ErrorMessage error={error} />;
  if (!practice) return <NotFound />;
  return <PatientsList orgId={practice.id} />;
}

function PatientsList({ orgId }: { orgId: string }) {
  const [search, setSearch] = useState('');
  const code = search.trim();
  const list = useInfiniteQuery({
    queryKey: ['patients', orgId, code],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ limit: '50' });
      if (code) q.set('code', code);
      if (pageParam) q.set('after', pageParam);
      return api<PatientList>(`/api/practices/${orgId}/patients?${q}`);
    },
    getNextPageParam: (last) => last.nextAfter,
  });
  const patients = list.data?.pages.flatMap((p) => p.patients) ?? [];

  return (
    <main>
      <h1>Patients</h1>
      <AddPatient orgId={orgId} />
      <label className="field">
        <span>Find by code</span>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="For example P001" />
      </label>
      {list.isPending ? (
        <p>Loading…</p>
      ) : list.isError ? (
        <ErrorMessage error={list.error} />
      ) : patients.length === 0 ? (
        <p>{code ? `No patient code starts with “${code.toUpperCase()}”.` : 'No patients yet. Add the first one above.'}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Visits</th>
              <th>Last visit</th>
              <th>Added</th>
            </tr>
          </thead>
          <tbody>
            {patients.map((p) => (
              <tr key={p.id}>
                <td>
                  <Link to={`/practices/${orgId}/patients/${p.id}`}>{p.code}</Link>
                </td>
                <td>{p.visitCount}</td>
                <td>{formatDate(p.lastVisitDate)}</td>
                <td>{formatDate(p.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {list.hasNextPage && (
        <button type="button" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
          Show more
        </button>
      )}
    </main>
  );
}

function AddPatient({ orgId }: { orgId: string }) {
  const [code, setCode] = useState('');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const add = useMutation({
    mutationFn: (c: string) => api<PatientSummary>(`/api/practices/${orgId}/patients`, { method: 'POST', body: { code: c } }),
    onSuccess: (p) => {
      queryClient.invalidateQueries({ queryKey: ['patients', orgId] });
      navigate(`/practices/${orgId}/patients/${p.id}`);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (code.trim()) add.mutate(code.trim());
  }

  return (
    <form className="card" onSubmit={submit}>
      <label className="field">
        <span>New patient code</span>
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="For example P001" autoComplete="off" />
      </label>
      <p className="muted">Use the patient's file code. Never a name, phone number or address.</p>
      <button type="submit" className="primary" disabled={add.isPending || !code.trim()}>
        Add patient
      </button>
      {add.isError && <ErrorMessage error={add.error} />}
    </form>
  );
}
