// @vitest-environment node
// A production build must not contain the development sign-in, the dummy users, or any secrets.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_USERS } from '@practice/shared';
import { CONTENT_SECURITY_POLICY, WEB_SECURITY_HEADERS, contentSecurityPolicy } from '../security-headers.ts';

const FRONTEND = fileURLToPath(new URL('..', import.meta.url));
const out = mkdtempSync(join(tmpdir(), 'practice-web-build-'));
// Built as AWS will build it: with Cognito settings (dummy values).
const COGNITO = {
  VITE_COGNITO_DOMAIN: 'practice-test.auth.ap-south-1.amazoncognito.com',
  VITE_COGNITO_CLIENT_ID: 'build-test-client',
  VITE_SIGNIN_REDIRECT: 'https://web.example.test/signed-in',
};
let bundle = '';

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(join(dir, e.name)) : [join(dir, e.name)]));
}

beforeAll(() => {
  execFileSync(process.execPath, [join(FRONTEND, '../node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: FRONTEND,
    env: { ...process.env, NODE_ENV: 'production', ...COGNITO },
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

  it('has nothing the content security policy would block', () => {
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [, attrs, body] of scripts) {
      expect(attrs, 'every script comes from a file on this site').toMatch(/\bsrc="\/[^"]+"/);
      expect(body!.trim(), 'no inline script').toBe('');
    }
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\son[a-z]+="/);
    expect(html).not.toMatch(/\sstyle="/);
  });

  it('has a content security policy that allows only this site', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
    expect(WEB_SECURITY_HEADERS['X-Frame-Options']).toBe('DENY');
  });

  it('signs in with Cognito', () => {
    expect(bundle).toContain(COGNITO.VITE_COGNITO_DOMAIN);
    expect(bundle).toContain('/oauth2/authorize');
    expect(bundle).toContain('/oauth2/revoke');
  });

  it("allows connections to that one Cognito address and nothing else, and refuses odd addresses", () => {
    const policy = contentSecurityPolicy(COGNITO.VITE_COGNITO_DOMAIN);
    expect(policy).toContain(`connect-src 'self' https://${COGNITO.VITE_COGNITO_DOMAIN};`);
    expect(policy).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
    // Production uses the company's own sign-in address, auth.<domain>.
    expect(contentSecurityPolicy('auth.records.example.in')).toContain("connect-src 'self' https://auth.records.example.in;");
    for (const bad of ['evil.example', 'x.auth.ap-south-1.amazoncognito.com.evil.example', '*.amazoncognito.com', "a.auth.b.amazoncognito.com 'unsafe-inline'",
      'auth.', 'auth.example', 'notauth.example.in', 'auth.example.in;', 'auth.Example.in']) {
      expect(() => contentSecurityPolicy(bad), bad).toThrow(/Not a Cognito sign-in address/);
    }
  });

  it('has no database or AWS settings', () => {
    expect(bundle).not.toMatch(/practice_app|APP_DB_|PGPASSWORD|postgres(ql)?:\/\/|AKIA[0-9A-Z]{12}|aws_secret/i);
  });
});
