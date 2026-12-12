// The People page and the dummy-user sign-in list, with a fake API. Dummy people only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Member, MeResponse } from '@practice/shared';
import { A, fakeApi, meA, renderAt, signedIn } from './helpers.tsx';

const ADMIN = 'a1000000-0000-0000-0000-000000000001';
const meAdmin: MeResponse = { userId: ADMIN, email: 'a.admin@example.test', practices: [{ id: A, name: 'Practice A (dummy)', roles: ['admin'], registration: null }] };
const membersApi = `/api/practices/${A}/members`;
const member = (over: Partial<Member>): Member => ({
  userId: 'x', displayName: 'Someone (dummy)', email: 'someone@example.test', roles: ['data_entry'], status: 'active', updatedAt: '2026-01-05T10:00:00Z', ...over,
});
const list = [
  member({ userId: ADMIN, displayName: 'Admin A (dummy)', email: 'a.admin@example.test', roles: ['admin'] }),
  member({ userId: 'p1', displayName: 'Dr Practitioner A (dummy)', email: 'a.practitioner@example.test', roles: ['practitioner'] }),
  member({ userId: 'gone', displayName: 'Leaver (dummy)', email: 'leaver@example.test', status: 'removed', updatedAt: '2026-02-01T10:00:00Z' }),
];

function setup(extra: Parameters<typeof fakeApi>[0] = {}) {
  signedIn();
  return fakeApi({
    'GET /api/me': { body: meAdmin },
    [`GET ${membersApi}`]: { body: { members: list } },
    [`GET /api/practices/${A}/review-queue`]: { body: { waiting: 0, visits: [], nextOffset: null } },
    ...extra,
  });
}

describe('people page', () => {
  it('is linked for admins, and shows who is in the practice and who was removed', async () => {
    setup();
    renderAt(`/practices/${A}/people`);
    expect(await screen.findByRole('link', { name: 'People' })).toHaveAttribute('href', `/practices/${A}/people`);
    const inPractice = within(await screen.findByRole('region', { name: 'In this practice' }));
    expect(inPractice.getByText('a.practitioner@example.test')).toBeInTheDocument();
    expect(inPractice.getByText('(you)')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Removed' })).getByText(/Leaver \(dummy\) \(leaver@example.test\) · removed on 1 Feb 2026/)).toBeInTheDocument();
  });

  it('is not offered to anyone else', async () => {
    signedIn();
    fakeApi({ 'GET /api/me': { body: meA } });
    renderAt(`/practices/${A}/people`);
    expect(await screen.findByText('Only admins can manage the people of a practice.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'People' })).not.toBeInTheDocument();
  });

  it('adds a person', async () => {
    const calls = setup({ [`POST ${membersApi}`]: { status: 201, body: member({ userId: 'new', displayName: 'Dr New (dummy)', roles: ['practitioner'] }) } });
    renderAt(`/practices/${A}/people`);
    const form = within(await screen.findByRole('form', { name: 'Add a person' }));
    await userEvent.type(form.getByLabelText('Email'), 'new@example.test');
    await userEvent.type(form.getByLabelText('Name shown to colleagues'), 'Dr New (dummy)');
    const roles = within(form.getByRole('group', { name: 'Roles (tick one or more)' }));
    expect(roles.getAllByRole('checkbox')).toHaveLength(7);
    expect(roles.getByRole('checkbox', { name: /^Data entry/ })).toBeChecked();
    await userEvent.click(roles.getByRole('checkbox', { name: /^Data entry/ }));
    expect(form.getByRole('button', { name: 'Add person' })).toBeDisabled();
    await userEvent.click(roles.getByRole('checkbox', { name: /^Practitioner/ }));
    await userEvent.click(form.getByRole('button', { name: 'Add person' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Added Dr New (dummy) as practitioner. They can now sign in.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ email: 'new@example.test', displayName: 'Dr New (dummy)', roles: ['practitioner'] });
  });

  it("shows the reason when a person cannot be added", async () => {
    setup({ [`POST ${membersApi}`]: { status: 400, body: { error: 'This person is already in the practice. Change their role instead' } } });
    renderAt(`/practices/${A}/people`);
    const form = within(await screen.findByRole('form', { name: 'Add a person' }));
    await userEvent.type(form.getByLabelText('Email'), 'a.practitioner@example.test');
    await userEvent.type(form.getByLabelText('Name shown to colleagues'), 'X');
    await userEvent.click(form.getByRole('button', { name: 'Add person' }));
    expect(await form.findByRole('alert')).toHaveTextContent('already in the practice');
  });

  it('gives a person a second role, shown in the fixed order', async () => {
    const calls = setup({ [`PATCH ${membersApi}/p1`]: { body: member({ userId: 'p1', roles: ['admin', 'practitioner'] }) } });
    renderAt(`/practices/${A}/people`);
    await userEvent.click(await screen.findByRole('button', { name: 'Change roles of Dr Practitioner A (dummy)' }));
    const roles = within(screen.getByRole('group', { name: 'Roles of Dr Practitioner A (dummy)' }));
    expect(roles.getByRole('checkbox', { name: /^Practitioner/ })).toBeChecked();
    await userEvent.click(roles.getByRole('checkbox', { name: /^Admin/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save roles' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ roles: ['admin', 'practitioner'] }));
    expect(await screen.findByRole('status')).toHaveTextContent('Dr Practitioner A (dummy) is now admin, practitioner.');
  });

  it('does not save a person with no role', async () => {
    const calls = setup();
    renderAt(`/practices/${A}/people`);
    await userEvent.click(await screen.findByRole('button', { name: 'Change roles of Dr Practitioner A (dummy)' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Roles of Dr Practitioner A (dummy)' })).getByRole('checkbox', { name: /^Practitioner/ }));
    expect(screen.getByRole('button', { name: 'Save roles' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Change roles of Dr Practitioner A (dummy)' })).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('removes a person only after confirming', async () => {
    const calls = setup({ [`POST ${membersApi}/p1/remove`]: { body: member({ userId: 'p1', status: 'removed' }) } });
    renderAt(`/practices/${A}/people`);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Dr Practitioner A (dummy)' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    expect(screen.getByText('Remove Dr Practitioner A (dummy)? They lose access at once.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Removed Dr Practitioner A (dummy).');
    expect(calls.some((c) => c.method === 'POST' && c.url.pathname.endsWith('/p1/remove'))).toBe(true);
  });

  it('lets the admin retry when the sign-in account could not be turned off (F17)', async () => {
    let tries = 0;
    const calls = setup({
      [`POST ${membersApi}/p1/remove`]: () => (++tries === 1
        ? { status: 502, body: { error: 'Removed from the practice, but their sign-in account could not be turned off. Try removing them again.' } }
        : { body: member({ userId: 'p1', status: 'removed' }) }),
    });
    renderAt(`/practices/${A}/people`);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Dr Practitioner A (dummy)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));
    expect(await screen.findByText(/could not be turned off. Try removing them again./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Removed Dr Practitioner A (dummy).');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2);
  });

  it('shows why the last admin cannot step down', async () => {
    setup({ [`PATCH ${membersApi}/${ADMIN}`]: { status: 400, body: { error: 'A practice must keep at least one admin' } } });
    renderAt(`/practices/${A}/people`);
    await userEvent.click(await screen.findByRole('button', { name: 'Change roles of Admin A (dummy)' }));
    const roles = within(screen.getByRole('group', { name: 'Roles of Admin A (dummy)' }));
    await userEvent.click(roles.getByRole('checkbox', { name: /^Practitioner/ }));
    await userEvent.click(roles.getByRole('checkbox', { name: /^Admin/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save roles' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A practice must keep at least one admin');
  });

  it('renames a person', async () => {
    const calls = setup({ [`PATCH ${membersApi}/p1`]: { body: member({ userId: 'p1', displayName: 'Dr Kulkarni (dummy)' }) } });
    renderAt(`/practices/${A}/people`);
    await userEvent.click(await screen.findByRole('button', { name: 'Rename Dr Practitioner A (dummy)' }));
    const input = screen.getByLabelText('New name for Dr Practitioner A (dummy)');
    await userEvent.clear(input);
    await userEvent.type(input, 'Dr Kulkarni (dummy)');
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ displayName: 'Dr Kulkarni (dummy)' }));
  });
});

describe('dummy-user sign-in', () => {
  it('lists people invited on this computer', async () => {
    fakeApi({ 'GET /api/dev/accounts': { body: { accounts: [{ id: 'i1', label: 'invited@example.test (invited)' }] } } });
    renderAt('/sign-in');
    expect(await screen.findByRole('button', { name: 'invited@example.test (invited)' })).toBeInTheDocument();
  });
});
