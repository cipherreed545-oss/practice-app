// Automatic sign-out after 15 minutes without activity, with a warning a minute before.
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const MIN = 60_000;

describe('automatic sign-out', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  async function open() {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA }, [`GET /api/practices/${A}/patients`]: { body: { patients: [], nextAfter: null } } });
    renderAt(`/practices/${A}/patients`);
    await screen.findByRole('heading', { name: 'Patients' });
  }

  it('warns after 14 minutes and signs out after 15, saying why', async () => {
    await open();
    await act(async () => { vi.advanceTimersByTime(14 * MIN - 1000); });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(screen.getByRole('alertdialog', { name: 'You will be signed out soon' })).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(MIN); });
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('You were signed out after 15 minutes without activity.');
    expect(sessionStorage.getItem('practice.accessToken')).toBeNull();
  });

  it('"Stay signed in" starts the 15 minutes again', async () => {
    await open();
    await act(async () => { vi.advanceTimersByTime(14 * MIN + 1000); });
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(14 * MIN); });
    expect(screen.getByRole('heading', { name: 'Patients' })).toBeInTheDocument();
  });

  it('typing or moving the mouse counts as activity', async () => {
    await open();
    for (let i = 0; i < 3; i++) {
      await act(async () => { vi.advanceTimersByTime(10 * MIN); });
      fireEvent.keyDown(window, { key: 'a' });
    }
    await act(async () => { vi.advanceTimersByTime(10 * MIN); });
    fireEvent.mouseMove(window);
    await act(async () => { vi.advanceTimersByTime(10 * MIN); });
    expect(screen.getByRole('heading', { name: 'Patients' })).toBeInTheDocument();
    expect(sessionStorage.getItem('practice.accessToken')).not.toBeNull();
  });
});
