// Reading pages with AI and checking what was read (step 5d), with a fake API. Dummy data only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AiRun, MeResponse, Scan, Visit } from '@practice/shared';
import { A, MAIN_BRANCH, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const PID = 'a2000000-0000-0000-0000-000000000001';
const VID = 'a3000000-0000-0000-0000-000000000009';
const RUN = 'a7000000-0000-0000-0000-000000000001';
const patientApi = `/api/practices/${A}/patients/${PID}`;
const visitApi = `/api/practices/${A}/visits/${VID}`;
const mePract: MeResponse = { userId: 'a1000000-0000-0000-0000-000000000002', email: 'p@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['practitioner'], registration: 'checked' }] };
const patient = { id: PID, code: 'P001', createdAt: '2026-01-05T10:00:00Z', visitCount: 1, lastVisitDate: '2023-01-01', consents: [] };
const ON = { available: true, reason: null, maxPages: 6 };

function scan(n: number, over: Partial<Scan> = {}): Scan {
  return { id: `s${n}`, patientId: PID, pageNumber: n, rotation: 0, isIdentityPage: false, status: 'active', contentType: 'image/jpeg',
    byteSize: 1000, width: 300, height: 400, uploadedBy: meA.userId, uploadedAt: '2026-01-05T10:00:00Z', visitIds: [], ...over };
}
const READ = { complaints: { items: [{ complaint: 'Acidity (made-up)', score: 6 }] }, prescription: { items: [{ medicine: 'Avipattikar churna', frequency: 'twice_daily' }] } };
const run: AiRun = { id: RUN, provider: 'fake', model: 'fake-reader-1', status: 'succeeded', scanIds: ['s4'], error: null, inputTokens: 1500, outputTokens: 80,
  costUsd: null, durationMs: 12, requestedBy: meA.userId, requestedAt: '2026-01-05T10:00:00Z' };
function aiDraft(over: Partial<Visit> = {}): Visit {
  return {
    id: VID, patientId: PID, patientCode: 'P001', visitDate: '2023-05-10', visitType: 'follow_up', entryMode: 'historical', status: 'draft',
    schemaVersion: '2.0', data: { schema_version: '2.0', patient_id: 'P001', visit_date: '2023-05-10', visit_type: 'follow_up', ...READ },
    sourceText: 'MADE-UP PAGE', sourcePageRef: 'Page 4', dataOrigin: 'ai_extracted', aiRunId: RUN, enteredBy: meA.userId, verifiedBy: null, verifiedAt: null,
    createdAt: '2026-01-05T10:00:00Z', version: 'v1', reviews: [], scanIds: ['s4'], branchId: MAIN_BRANCH.id, possibleIdentifiers: [], ...over,
  };
}
const visitRoutes = (visit: Visit) => ({
  [`GET ${visitApi}`]: { body: visit },
  [`GET /api/practices/${A}/ai-runs/${RUN}`]: { body: { run, output: { visit_date: null, source_text: 'MADE-UP PAGE', data: READ } } },
  [`GET ${patientApi}/scans`]: { body: { scans: [scan(4)] } },
});

describe('reading pages with AI on a patient\'s page', () => {
  it('is not shown while reading is switched off', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET ${patientApi}`]: { body: patient }, [`GET ${patientApi}/timeline`]: { body: { patientCode: 'P001', visits: [] } },
      [`GET ${patientApi}/scans`]: { body: { scans: [scan(2)] } } });
    renderAt(`/practices/${A}/patients/${PID}`);
    expect(await screen.findByRole('heading', { name: 'Patient P001' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Read pages with AI' })).not.toBeInTheDocument());
  });

  it('says why when the practice is not set up', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET ${patientApi}`]: { body: patient }, [`GET ${patientApi}/timeline`]: { body: { patientCode: 'P001', visits: [] } },
      [`GET /api/practices/${A}/scan-reading`]: { body: { available: false, reason: 'This practice has not been set up to read pages with AI.', maxPages: 6 } } });
    renderAt(`/practices/${A}/patients/${PID}`);
    expect(await screen.findByText('This practice has not been set up to read pages with AI.')).toBeInTheDocument();
  });

  it('offers only pages that may be sent, and opens the draft with its warnings', async () => {
    signedIn();
    const calls = fakeApi({
      'GET /api/me': { body: meA }, [`GET ${patientApi}`]: { body: patient }, [`GET ${patientApi}/timeline`]: { body: { patientCode: 'P001', visits: [] } },
      [`GET /api/practices/${A}/scan-reading`]: { body: ON },
      [`GET ${patientApi}/scans`]: { body: { scans: [scan(1), scan(2, { isIdentityPage: true }), scan(5), scan(4), scan(6, { status: 'withdrawn' })] } },
      [`POST ${patientApi}/scan-readings`]: { status: 201, body: { visit: aiDraft(), run, warnings: ['Filled in by AI from the pages. A practitioner must check every field before this visit can be verified.'] } },
      [`GET ${visitApi}`]: { body: aiDraft() },
      [`GET /api/practices/${A}/ai-runs/${RUN}`]: { body: { run, output: { data: READ } } },
    });
    renderAt(`/practices/${A}/patients/${PID}`);
    const card = within(await screen.findByRole('region', { name: 'Read pages with AI' }));
    expect(card.getAllByRole('checkbox').map((c) => c.parentElement!.textContent)).toEqual(['Page 5', 'Page 4']);
    await userEvent.click(card.getByRole('button', { name: 'Read with AI' }));
    expect(await card.findByText('Choose the pages of one visit.')).toBeInTheDocument();
    await userEvent.click(card.getByRole('checkbox', { name: 'Page 4' }));
    await userEvent.click(card.getByRole('checkbox', { name: 'Page 5' }));
    await userEvent.type(card.getByLabelText('Visit date *'), '2023-05-10');
    await userEvent.click(card.getByRole('button', { name: 'Read with AI' }));
    expect(await screen.findByText('AI filled in a draft from the pages. Check every field against the page.')).toBeInTheDocument();
    expect(screen.getByText(/A practitioner must check every field/)).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({ scanIds: ['s5', 's4'], visitDate: '2023-05-10', visitType: 'follow_up', schemaVersion: '2.0' });
  });

  it('shows what the API says when it refuses, such as missing consent', async () => {
    signedIn();
    fakeApi({
      'GET /api/me': { body: meA }, [`GET ${patientApi}`]: { body: patient }, [`GET ${patientApi}/timeline`]: { body: { patientCode: 'P001', visits: [] } },
      [`GET /api/practices/${A}/scan-reading`]: { body: ON }, [`GET ${patientApi}/scans`]: { body: { scans: [scan(4)] } },
      [`POST ${patientApi}/scan-readings`]: { status: 403, body: { error: 'The patient has not agreed to their pages being read with AI. Record their consent first.' } },
    });
    renderAt(`/practices/${A}/patients/${PID}`);
    const card = within(await screen.findByRole('region', { name: 'Read pages with AI' }));
    await userEvent.click(card.getByRole('checkbox', { name: 'Page 4' }));
    await userEvent.type(card.getByLabelText('Visit date *'), '2023-05-10');
    await userEvent.click(card.getByRole('button', { name: 'Read with AI' }));
    expect(await card.findByText(/has not agreed/)).toBeInTheDocument();
  });
});

describe('checking a visit filled in by AI', () => {
  it('lets a practitioner verify only after ticking every field, and sends the ticks', async () => {
    signedIn();
    const calls = fakeApi({ 'GET /api/me': { body: mePract }, ...visitRoutes(aiDraft()),
      [`POST ${visitApi}/verify`]: { body: aiDraft({ status: 'verified', verifiedBy: mePract.userId, verifiedAt: '2026-01-06T10:00:00Z' }) } });
    renderAt(`/practices/${A}/visits/${VID}`);
    const panel = within(await screen.findByRole('region', { name: 'Check what AI read' }));
    expect(screen.getByText(/filled in by AI/)).toBeInTheDocument();
    const boxes = panel.getAllByRole('checkbox');
    expect(boxes).toHaveLength(4);
    expect(panel.getAllByText('Twice daily')).toHaveLength(2);     // option codes shown as their words
    const verify = screen.getByRole('button', { name: 'Verify' });
    expect(verify).toBeDisabled();
    expect(screen.getByText(/Tick every field AI filled in before verifying \(4 left\)/)).toBeInTheDocument();
    for (const b of boxes) await userEvent.click(b);
    expect(verify).toBeEnabled();
    await userEvent.click(verify);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const body = calls.find((c) => c.method === 'POST')!.body as { checkedFields: string[] };
    expect(body.checkedFields.sort()).toEqual(['complaints.items.0.complaint', 'complaints.items.0.score',
      'prescription.items.0.frequency', 'prescription.items.0.medicine']);
  });

  it('un-ticks a field when its value is changed, and shows what changed', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: mePract }, ...visitRoutes(aiDraft()) });
    renderAt(`/practices/${A}/visits/${VID}`);
    const panel = within(await screen.findByRole('region', { name: 'Check what AI read' }));
    const scoreBox = panel.getByRole('checkbox', { name: "Checked: Complaints: Score (0 none, 10 worst), row 1" });
    await userEvent.click(scoreBox);
    expect(scoreBox).toBeChecked();
    const score = screen.getAllByRole('spinbutton').find((i) => (i as HTMLInputElement).value === '6')!;
    await userEvent.clear(score);
    await userEvent.type(score, '3');
    expect(panel.getByRole('checkbox', { name: "Checked: Complaints: Score (0 none, 10 worst), row 1" })).not.toBeChecked();
    expect(panel.getByText('Changed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes and verify' })).toBeDisabled();
  });

  it('tells data entry that a practitioner will check it, without the tick list', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, ...visitRoutes(aiDraft()) });
    renderAt(`/practices/${A}/visits/${VID}`);
    expect(await screen.findByText('AI filled in this visit from the pages. A practitioner checks every field before verifying it.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Check what AI read' })).not.toBeInTheDocument();
  });
});
