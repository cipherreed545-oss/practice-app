// @vitest-environment node
// CloudFront sends the web app's protective headers in AWS (security review F8). They are written in
// Terraform (infra/modules/web/main.tf); this test keeps them identical to security-headers.ts, the
// headers the web app is built and tested against, so the two can never drift apart.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HTTPS_ONLY_HEADERS, WEB_SECURITY_HEADERS, contentSecurityPolicy } from '../security-headers.ts';

const tf = readFileSync(fileURLToPath(new URL('../../infra/modules/web/main.tf', import.meta.url)), 'utf8');
const DOMAIN = 'practice-staging.auth.ap-south-1.amazoncognito.com';

describe('CloudFront security headers', () => {
  it('send the same content security policy, with the Cognito address', () => {
    const list = /content_security_policy = join\("; ", \[([\s\S]*?)\]\)/.exec(tf)?.[1];
    expect(list, 'CSP list in infra/modules/web/main.tf').toBeTruthy();
    const parts = [...list!.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.replaceAll('${var.cognito_domain}', DOMAIN));
    expect(parts.join('; ')).toBe(contentSecurityPolicy(DOMAIN));
  });

  it('send the other protective headers with the same values', () => {
    expect(tf).toMatch(/frame_options \{\s*frame_option = "DENY"/);
    expect(WEB_SECURITY_HEADERS['X-Frame-Options']).toBe('DENY');
    expect(tf).toMatch(/referrer_policy \{\s*referrer_policy = "no-referrer"/);
    expect(WEB_SECURITY_HEADERS['Referrer-Policy']).toBe('no-referrer');
    expect(tf).toContain('content_type_options {');
    expect(WEB_SECURITY_HEADERS['X-Content-Type-Options']).toBe('nosniff');
    for (const name of ['Permissions-Policy', 'Cross-Origin-Opener-Policy']) {
      expect(tf, name).toMatch(new RegExp(`header\\s*=\\s*"${name}"\\s*\\n\\s*value\\s*=\\s*"${WEB_SECURITY_HEADERS[name]!.replace(/[()]/g, '\\$&')}"`));
    }
    // HSTS: max-age=31536000; includeSubDomains
    expect(HTTPS_ONLY_HEADERS['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains');
    expect(tf).toMatch(/access_control_max_age_sec = 31536000\s*\n\s*include_subdomains\s*= true/);
  });
});
