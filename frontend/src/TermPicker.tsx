// Choosing codes from the shared vocabulary, such as diagnosis codes (migration 015). Only codes are
// saved; names are looked up for display. A code no longer offered stays on a record that has it.
import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Term, TermList } from '@practice/shared';
import { api } from './api.ts';

const MAX = 10;

function termLabel(t: Term): string {
  return t.labelMr ? `${t.labelEn} · ${t.labelMr}` : t.labelEn;
}

export function TermPicker({ kind, label, chosen, onChange, disabled }: {
  kind: string; label: string; chosen: string[]; onChange: (codes: string[]) => void; disabled?: boolean;
}) {
  const searchId = useId();
  const [q, setQ] = useState('');
  const query = q.trim();
  const names = useQuery({
    queryKey: ['terms', kind, [...chosen].sort().join(',')],
    queryFn: () => api<TermList>(`/api/terminology/${kind}?codes=${encodeURIComponent(chosen.join(','))}`),
    enabled: chosen.length > 0,
    staleTime: 60 * 60_000,
    select: (r) => new Map(r.terms.map((t) => [t.code, t])),
  });
  const found = useQuery({
    queryKey: ['term-search', kind, query.toLowerCase()],
    queryFn: () => api<TermList>(`/api/terminology/${kind}?q=${encodeURIComponent(query)}`),
    enabled: query.length >= 2 && !disabled,
    staleTime: 60 * 60_000,
    select: (r) => r.terms.filter((t) => !chosen.includes(t.code)),
  });

  return (
    <div className="field wide" role="group" aria-label={label}>
      <span>{label}</span>
      {chosen.length > 0 && (
        <ul className="chips" aria-label={`Chosen ${label.toLowerCase()}`}>
          {chosen.map((code) => {
            const t = names.data?.get(code);
            return (
              <li key={code} className="chip">
                {t ? termLabel(t) : code} <span className="muted">({code}{t && !t.active ? ', no longer offered' : ''})</span>
                {!disabled && (
                  <button type="button" onClick={() => onChange(chosen.filter((c) => c !== code))} aria-label={`Remove ${code}`}>
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!disabled && chosen.length < MAX && (
        <>
          <label htmlFor={searchId} className="muted">Find a code by name, synonym or code</label>
          <input id={searchId} type="search" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} />
          {query.length >= 2 && found.isSuccess && (
            found.data.length === 0 ? (
              <p className="muted">No codes match “{query}”.</p>
            ) : (
              <ul className="term-results" aria-label="Matching codes">
                {found.data.map((t) => (
                  <li key={t.code}>
                    <button type="button" onClick={() => { onChange([...chosen, t.code]); setQ(''); }}>
                      Add {termLabel(t)} ({t.code})
                    </button>
                  </li>
                ))}
              </ul>
            )
          )}
        </>
      )}
      {!disabled && chosen.length >= MAX && <p className="muted">Up to {MAX} codes.</p>}
    </div>
  );
}
