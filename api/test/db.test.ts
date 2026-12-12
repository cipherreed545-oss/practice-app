// The user id set for row-level security must never outlive its transaction or reach another request.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PRACTICES, DEV_USERS } from '@practice/shared';
import { createDb } from '../src/db.ts';
import { bearer, devApp, user } from './helpers.ts';

// A pool of ONE connection, so every request below reuses the same connection.
let t: Awaited<ReturnType<typeof devApp>>;
beforeAll(async () => { t = await devApp({ poolSize: 1 }); });
afterAll(() => t.close());

async function settingOnPooledConnection() {
  const r = await t.pool.query("select coalesce(current_setting('app.user_id', true), '') as v");
  return r.rows[0].v as string;
}

describe('app.user_id', () => {
  it('is empty on the connection after a request finishes', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/me', headers: bearer(await t.login('a_pract')) });
    expect(res.statusCode).toBe(200);
    expect(await settingOnPooledConnection()).toBe('');
  });

  it('is empty after work that fails, and the work is rolled back', async () => {
    const db = createDb(t.pool);
    await expect(
      db.withUser(user('a_pract'), async (tx) => {
        await tx.query("insert into patients(org_id, code) values ($1, 'ROLLBACK-TEST')", [DEV_PRACTICES.A]);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await settingOnPooledConnection()).toBe('');
    const after = await db.withUser(user('a_pract'), (tx) => tx.query("select 1 from patients where code = 'ROLLBACK-TEST'"));
    expect(after.rowCount).toBe(0);
  });

  it('cannot be used after its transaction has finished', async () => {
    const db = createDb(t.pool);
    let saved: { query: (s: string) => Promise<unknown> } | undefined;
    await db.withUser(user('a_pract'), async (tx) => { saved = tx; });
    expect(() => saved!.query('select 1')).toThrow(/already finished/);
  });

  it('refuses a user id that is not a uuid', async () => {
    const db = createDb(t.pool);
    await expect(db.withUser("x'); select 1; --", async () => 1)).rejects.toThrow(/valid user id/);
  });

  it('is never mixed up between people making requests at the same time', async () => {
    const people = DEV_USERS.filter((u) => u.practice);
    const tokens = new Map(await Promise.all(people.map(async (p) => [p.key, await t.login(p.key)] as const)));
    const calls = Array.from({ length: 60 }, (_, i) => people[i % people.length]!);
    const results = await Promise.all(
      calls.map(async (p) => {
        const res = await t.app.inject({ method: 'GET', url: '/api/me', headers: bearer(tokens.get(p.key)!) });
        return { p, body: res.json() };
      }),
    );
    for (const { p, body } of results) {
      expect(body.userId).toBe(p.id);
      expect(body.practices).toEqual([expect.objectContaining({ id: p.practice, roles: p.roles })]);
    }
    expect(await settingOnPooledConnection()).toBe('');
  });
});

// Security review F14: with the deployed settings the pool insists on TLS. The local test database has
// no TLS, so the connection must be refused rather than quietly falling back to an unencrypted one.
describe('database connection with TLS settings', () => {
  it('refuses a server that does not offer TLS', async () => {
    const { createPool } = await import('../src/db.ts');
    const { dbSettings } = await import('./helpers.ts');
    const pool = createPool({ ...dbSettings, ssl: { ca: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n', rejectUnauthorized: true } }, 1);
    try {
      await expect(pool.query('select 1')).rejects.toThrow(/SSL|TLS/i);
    } finally {
      await pool.end();
    }
  });
});
