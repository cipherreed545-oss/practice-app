// Draws a visit form from a form config. Answers are saved as option codes, never labels.
// Fields of the "visit" section sit at the top level of the data; every other section is an object.
import type { VisitData } from '@practice/shared';
import { VISIT_FIELDS, type FormConfig, type FormField, type FormOption } from './formConfig.ts';
import { TermPicker } from './TermPicker.tsx';

type Value = unknown;

interface Props {
  config: FormConfig;
  data: VisitData;
  visitType: string;
  readOnly?: boolean;
  /** The practice's medicine names, suggested in the Medicine box. */
  medicines?: string[];
  onChange: (data: VisitData) => void;
  /** Places whose saved text may contain the patient's name or phone (practitioners and admins only), such as "complaints.notes". */
  flagged?: string[];
}

export function VisitForm({ config, data, visitType, readOnly = false, medicines, onChange, flagged = [] }: Props) {
  const suggestions = medicines ?? config.formulary;
  const sections = config.sections.filter((s) => !(s.first_only && visitType === 'follow_up'));
  return (
    <div className="visit-form">
      {sections.map((s) => {
        const top = s.id === 'visit';
        const fields = top ? s.fields.filter((f) => !VISIT_FIELDS.includes(f.id)) : s.fields;
        if (fields.length === 0) return null;
        const values = (top ? data : ((data[s.id] as VisitData | undefined) ?? {})) as VisitData;
        const set = (id: string, v: Value) => {
          if (top) onChange({ ...data, [id]: v });
          else onChange({ ...data, [s.id]: { ...values, [id]: v } });
        };
        return (
          <fieldset key={s.id} className="card" disabled={readOnly}>
            <legend>
              {top ? 'Patient details' : s.title}
              {s.title_mr && <span lang="mr" className="muted"> · {s.title_mr}</span>}
              {s.first_only && <span className="muted"> (first visit only)</span>}
            </legend>
            <div className="grid">
              {fields.map((f) => {
                const place = top ? f.id : `${s.id}.${f.id}`;
                const isFlagged = flagged.some((p) => p === place || p.startsWith(`${place}.`));
                return (
                  f.type === 'term' ? (
                    <TermPicker key={f.id} kind={f.term_kind ?? ''} label={f.label} disabled={readOnly}
                      chosen={Array.isArray(values[f.id]) ? (values[f.id] as string[]) : []} onChange={(v) => set(f.id, v)} />
                  ) : (
                    <FieldInput key={f.id} field={f} value={values[f.id]} formulary={suggestions} onChange={(v) => set(f.id, v)} name={`${s.id}.${f.id}`}
                      flagged={isFlagged} />
                  )
                );
              })}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

function optionLabel(o: FormOption): string {
  return o.label_mr ? `${o.label_en} · ${o.label_mr}` : o.label_en;
}

/** Retired options are not offered, unless this record already uses one. */
function offered(options: FormOption[], chosen: unknown): FormOption[] {
  const used = new Set(Array.isArray(chosen) ? chosen : [chosen]);
  return options.filter((o) => !o.retired || used.has(o.code));
}

type InputProps = { field: FormField; value: Value; formulary: string[]; onChange: (v: Value) => void; name: string; flagged?: boolean };

/** Shown beside a box whose saved text may contain the patient's name or phone number. */
const FLAG_NOTE = <span className="flag-note"> · may contain a name or phone number</span>;
const flagClass = (base: string, flagged?: boolean) => (flagged ? `${base} flagged` : base);

function FieldInput({ field: f, value, formulary, onChange, name, flagged }: InputProps) {
  const label = (
    <span>
      {f.label}
      {f.label_mr && <span lang="mr"> · {f.label_mr}</span>}
      {f.required && ' *'}
      {flagged && FLAG_NOTE}
    </span>
  );
  switch (f.type) {
    case 'select':
      return (
        <label className="field">
          {label}
          <select value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || null)}>
            <option value="">—</option>
            {offered(f.options ?? [], value).map((o) => (
              <option key={o.code} value={o.code}>{optionLabel(o)}</option>
            ))}
          </select>
        </label>
      );
    case 'multi': {
      const chosen = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div className="field wide" role="group" aria-label={f.label}>
          {label}
          <div className="chips">
            {offered(f.options ?? [], chosen).map((o) => (
              <label key={o.code} className="chip">
                <input
                  type="checkbox"
                  checked={chosen.includes(o.code)}
                  onChange={(e) => onChange(e.target.checked ? [...chosen, o.code] : chosen.filter((c) => c !== o.code))}
                />
                {optionLabel(o)}
              </label>
            ))}
          </div>
        </div>
      );
    }
    case 'number':
      return (
        <label className="field">
          {label}
          <input
            type="number"
            inputMode={f.whole ? 'numeric' : 'decimal'}
            step={f.whole ? 1 : 'any'}
            min={f.min}
            max={f.max}
            value={value === null || value === undefined ? '' : String(value)}
            onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          />
        </label>
      );
    case 'textarea':
      return (
        <label className={flagClass('field wide', flagged)}>
          {label}
          <textarea rows={3} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />
        </label>
      );
    case 'date':
      return (
        <label className="field">
          {label}
          <input type="date" value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || null)} />
        </label>
      );
    case 'rows':
      return <RowsInput field={f} value={value} formulary={formulary} onChange={onChange} name={name} flagged={flagged} />;
    default:
      return (
        <label className={flagClass('field', flagged)}>
          {label}
          <input type="text" value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />
        </label>
      );
  }
}

function RowsInput({ field: f, value, formulary, onChange, name, flagged }: InputProps) {
  const rows = Array.isArray(value) && value.length > 0 ? (value as VisitData[]) : [{}];
  const singular = f.label.toLowerCase().replace(/s$/, '');
  const listId = `${name}-formulary`;
  return (
    <div className={flagClass('field wide rows', flagged)} role="group" aria-label={f.label}>
      <span>{f.label}{flagged && FLAG_NOTE}</span>
      {formulary.length > 0 && (f.cols ?? []).some((c) => c.id === 'medicine') && (
        <datalist id={listId}>
          {formulary.map((m) => <option key={m} value={m} />)}
        </datalist>
      )}
      {rows.map((row, i) => (
        <div key={i} className="row" role="group" aria-label={`${f.label} ${i + 1}`}>
          {(f.cols ?? []).map((c) =>
            c.id === 'medicine' && formulary.length > 0 ? (
              <label key={c.id} className="field">
                <span>{c.label}</span>
                <input list={listId} value={(row[c.id] as string) ?? ''} onChange={(e) => onChange(rows.map((r, j) => (j === i ? { ...r, [c.id]: e.target.value } : r)))} />
              </label>
            ) : (
              <FieldInput key={c.id} field={c} value={row[c.id]} formulary={formulary} name={`${name}.${i}.${c.id}`}
                onChange={(v) => onChange(rows.map((r, j) => (j === i ? { ...r, [c.id]: v } : r)))} />
            ),
          )}
          <button type="button" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove ${singular} ${i + 1}`}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rows, {}])}>
        Add {singular}
      </button>
    </div>
  );
}
