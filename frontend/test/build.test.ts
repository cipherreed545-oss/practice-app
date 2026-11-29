// @vitest-environment node
// A production build must not contain the development sign-in, the dummy users, or any secrets.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_USERS } from '@practice/shared';

const FRONTEND = fileURLToPath(new URL('..', import.meta.url));
const out = mkdtempSync(join(tmpdir(), 'practice-web-build-'));
let bundle = '';

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(join(dir, e.name)) : [join(dir, e.name)]));
}

beforeAll(() => {
  execFileSync(process.execPath, [join(FRONTEND, '../node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: FRONTEND,
    env: { ...process.env, NODE_ENV: 'production' },
  });
  bundle = filesIn(out).filter((f) => /\.(js|html|css)$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
}, 120_000);
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('production build', () => {
  it('builds', () => {
    expect(bundle).toContain('Practice records');
  });

  it('has no development sign-in or dummy users', () => {
    expect(bundle).not.toContain('Choose a dummy user');
    expect(bundle).not.toContain('/api/dev/login');
    for (const u of DEV_USERS) expect(bundle, u.key).not.toContain(u.id);
  });

  it('has no database or AWS settings', () => {
    expect(bundle).not.toMatch(/practice_app|APP_DB_|PGPASSWORD|postgres(ql)?:\/\/|AKIA[0-9A-Z]{12}|aws_secret/i);
  });
});
