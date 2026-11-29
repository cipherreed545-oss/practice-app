// Scanned pages: the image component, the page viewer, and the "Scanned pages" section.
// Images come only from the API (with the access token) and live in memory while shown.
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Scan, ScanList } from '@practice/shared';
import { ApiError, api, apiImage, apiUpload } from './api.ts';
import { ErrorMessage } from './ui.tsx';

export function useScans(orgId: string, patientId: string) {
  return useQuery({
    queryKey: ['scans', orgId, patientId],
    queryFn: () => api<ScanList>(`/api/practices/${orgId}/patients/${patientId}/scans`),
    select: (r) => r.scans,
  });
}

export function pageLabel(scan: Scan): string {
  return scan.pageNumber ? `Page ${scan.pageNumber}` : 'Page (no number)';
}

/** "File P001, pages 7–8" for the pages linked to a visit, in page order. */
export function pageReference(patientCode: string, scans: Scan[], ids: string[]): string {
  const nums = scans.filter((s) => ids.includes(s.id)).map((s) => s.pageNumber).filter((n): n is number => n !== null).sort((a, b) => a - b);
  if (nums.length === 0) return '';
  const runs: string[] = [];
  let start = nums[0]!;
  let prev = start;
  for (const n of [...nums.slice(1), NaN]) {
    if (n === prev + 1) { prev = n; continue; }
    runs.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = n; prev = n;
  }
  return `File ${patientCode}, ${nums.length === 1 ? 'page' : 'pages'} ${runs.join(', ')}`;
}

/** One scan image, fetched with the access token. Identity pages are not fetched for people who may not open them. */
export function ScanImage({ orgId, scan, canSeeIdentity, className, style }: {
  orgId: string; scan: Scan; canSeeIdentity: boolean; className?: string; style?: React.CSSProperties;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hidden = scan.isIdentityPage && !canSeeIdentity;
  useEffect(() => {
    if (hidden) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    setError(null);
    apiImage(`/api/practices/${orgId}/scans/${scan.id}/image`)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : 'The page could not be shown.'));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [orgId, scan.id, hidden]);

  if (hidden) return <div className={`scan-placeholder ${className ?? ''}`}>Identity page: practitioners and admins only</div>;
  if (error) return <div className={`scan-placeholder ${className ?? ''}`} role="alert">{error}</div>;
  if (!url) return <div className={`scan-placeholder ${className ?? ''}`}>Loading page…</div>;
  return <img src={url} alt={`Scanned ${pageLabel(scan).toLowerCase()}`} className={className} style={style} draggable={false} />;
}

/**
 * Shows one page at a time, with zoom, fit to width, rotate and previous/next. Rotating is saved,
 * so a sideways page stays corrected for everyone. Optionally lets the person tick which pages
 * belong to the visit being entered.
 */
export function ScanViewer({ orgId, scans, canSeeIdentity, linked, onLinkedChange, startAt }: {
  orgId: string;
  scans: Scan[];
  canSeeIdentity: boolean;
  linked?: string[];
  onLinkedChange?: (ids: string[]) => void;
  startAt?: string;
}) {
  const queryClient = useQueryClient();
  const [index, setIndex] = useState(() => Math.max(0, scans.findIndex((s) => s.id === startAt)));
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState<unknown>(null);
  const scan = scans[Math.min(index, scans.length - 1)];
  if (!scan) return <p className="muted">No scanned pages for this patient yet. Upload them on the patient page.</p>;

  const rotated = scan.rotation === 90 || scan.rotation === 270;
  const w = scan.width ?? 3;
  const h = scan.height ?? 4;

  async function rotate(by: 90 | -90) {
    setError(null);
    try {
      await api<Scan>(`/api/practices/${orgId}/scans/${scan!.id}`, { method: 'PATCH', body: { rotation: (scan!.rotation + by + 360) % 360 } });
      await queryClient.invalidateQueries({ queryKey: ['scans', orgId] });
    } catch (e) {
      setError(e);
    }
  }

  const isLinked = linked?.includes(scan.id) ?? false;
  return (
    <div className="viewer" aria-label="Page viewer" role="region">
      <div className="viewer-bar">
        <button type="button" onClick={() => setIndex(index - 1)} disabled={index === 0} aria-label="Previous page">‹</button>
        <span>{pageLabel(scan)} ({index + 1} of {scans.length}){scan.isIdentityPage ? ' · identity page' : ''}</span>
        <button type="button" onClick={() => setIndex(index + 1)} disabled={index >= scans.length - 1} aria-label="Next page">›</button>
        <span className="spacer" />
        <button type="button" onClick={() => setZoom(Math.max(0.5, zoom - 0.25))} aria-label="Zoom out">−</button>
        <span aria-label="Zoom level">{Math.round(zoom * 100)}%</span>
        <button type="button" onClick={() => setZoom(Math.min(4, zoom + 0.25))} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => setZoom(1)}>Fit to width</button>
        <button type="button" onClick={() => rotate(-90)} aria-label="Rotate left">⟲</button>
        <button type="button" onClick={() => rotate(90)} aria-label="Rotate right">⟳</button>
      </div>
      {onLinkedChange && (
        <label className="link-page">
          <input
            type="checkbox"
            checked={isLinked}
            onChange={(e) => onLinkedChange(e.target.checked ? [...(linked ?? []), scan.id] : (linked ?? []).filter((id) => id !== scan.id))}
          />
          This page belongs to this visit
        </label>
      )}
      {error !== null && <ErrorMessage error={error} />}
      <div className="viewer-frame">
        {/* The box takes the rotated shape; the image is turned inside it. Width follows the zoom. */}
        <div className="page-box" data-testid="page-box"
          style={{ width: `${zoom * 100}%`, aspectRatio: rotated ? `${h} / ${w}` : `${w} / ${h}` }}>
          <ScanImage orgId={orgId} scan={scan} canSeeIdentity={canSeeIdentity} className="page-image"
            style={{ width: rotated ? `${(w / h) * 100}%` : '100%', transform: `translate(-50%, -50%) rotate(${scan.rotation}deg)` }} />
        </div>
      </div>
    </div>
  );
}

/** The patient page's "Scanned pages" section: upload, thumbnails, identity pages, withdraw. */
export function ScanPages({ orgId, patientId, canSeeIdentity }: { orgId: string; patientId: string; canSeeIdentity: boolean }) {
  const queryClient = useQueryClient();
  const scans = useScans(orgId, patientId);
  const [firstPage, setFirstPage] = useState('');
  const [firstIsIdentity, setFirstIsIdentity] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);

  const nextPage = () => Math.max(0, ...(scans.data ?? []).map((s) => s.pageNumber ?? 0)) + 1;

  async function upload(e: ChangeEvent<HTMLInputElement>) {
    // Sorted by file name only so pages go in scanner order; names are never sent to the server.
    const files = [...(e.target.files ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (files.length === 0) return;
    const start = Number(firstPage) || nextPage();
    const failed: string[] = [];
    for (const [i, file] of files.entries()) {
      setProgress(`Uploading ${i + 1} of ${files.length}…`);
      const page = start + i;
      const q = new URLSearchParams({ pageNumber: String(page) });
      if (i === 0 && firstIsIdentity) q.set('identityPage', 'true');
      try {
        await apiUpload<Scan>(`/api/practices/${orgId}/patients/${patientId}/scans?${q}`, file);
      } catch (err) {
        failed.push(`Page ${page}: ${err instanceof ApiError ? err.message : 'could not be uploaded.'}`);
      }
    }
    setProgress(`Uploaded ${files.length - failed.length} of ${files.length} ${files.length === 1 ? 'page' : 'pages'}.`);
    setProblems(failed);
    setFirstPage('');
    setFirstIsIdentity(false);
    if (input.current) input.current.value = '';
    await queryClient.invalidateQueries({ queryKey: ['scans', orgId, patientId] });
  }

  async function change(scan: Scan, body: Partial<Pick<Scan, 'isIdentityPage' | 'status' | 'rotation'>>) {
    setError(null);
    try {
      await api<Scan>(`/api/practices/${orgId}/scans/${scan.id}`, { method: 'PATCH', body });
      await queryClient.invalidateQueries({ queryKey: ['scans', orgId, patientId] });
    } catch (e) {
      setError(e);
    }
  }

  return (
    <section className="card" aria-label="Scanned pages">
      <h2>Scanned pages</h2>
      <div className="grid">
        <label className="field">
          <span>Upload page images (JPEG, PNG or WebP)</span>
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={upload} disabled={!!progress?.startsWith('Uploading')} />
        </label>
        <label className="field">
          <span>Page number of the first file</span>
          <input type="number" min={1} value={firstPage} placeholder={String(nextPage())} onChange={(e) => setFirstPage(e.target.value)} />
        </label>
        <label className="chip">
          <input type="checkbox" checked={firstIsIdentity} onChange={(e) => setFirstIsIdentity(e.target.checked)} />
          The first file is an identity page (names, phone, address)
        </label>
      </div>
      <p className="muted">Files are uploaded in name order and numbered from the first page number. Only the images are sent, never the file names.</p>
      {progress && <p role="status">{progress}</p>}
      {problems.length > 0 && (
        <ul className="warnings">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      {error !== null && <ErrorMessage error={error} />}

      {scans.isPending ? <p>Loading pages…</p> : scans.isError ? <ErrorMessage error={scans.error} /> : scans.data.length === 0 ? (
        <p>No pages uploaded yet.</p>
      ) : (
        <ol className="thumbs">
          {scans.data.map((s) => (
            <li key={s.id} className="thumb">
              <div className="thumb-image" style={{ transform: `rotate(${s.rotation}deg)` }}>
                <ScanImage orgId={orgId} scan={s} canSeeIdentity={canSeeIdentity} />
              </div>
              <p>
                {pageLabel(s)}
                {s.isIdentityPage && <span className="badge">Identity page</span>}
                {s.visitIds.length > 0 && <span className="muted"> · {s.visitIds.length === 1 ? 'on 1 visit' : `on ${s.visitIds.length} visits`}</span>}
              </p>
              <div className="actions">
                <button type="button" onClick={() => change(s, { rotation: ((s.rotation + 90) % 360) as Scan['rotation'] })} aria-label={`Rotate ${pageLabel(s).toLowerCase()}`}>Rotate</button>
                {!s.isIdentityPage && (
                  <button type="button" onClick={() => change(s, { isIdentityPage: true })}>Mark as identity page</button>
                )}
                {s.isIdentityPage && canSeeIdentity && (
                  <button type="button" onClick={() => change(s, { isIdentityPage: false })}>Not an identity page</button>
                )}
                <button type="button" onClick={() => change(s, { status: 'withdrawn' })} aria-label={`Withdraw ${pageLabel(s).toLowerCase()}`}>Withdraw</button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
