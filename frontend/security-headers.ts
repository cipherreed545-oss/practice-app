// Protective headers for the web app. CloudFront sends these in AWS (Phase 7); `vite preview`
// sends them locally, so a production build can be tried under the same rules.
// The content security policy lets the page run only its own code from its own site:
// - scripts, styles and fonts: this site only (the build has no inline scripts or styles; a test checks);
// - images: this site, plus blob: for scan images shown from memory;
// - connections: this site (the API is on the same site) and, in builds that sign in with Cognito,
//   that one Cognito sign-in address (to fetch, renew and revoke tokens);
// - nothing may put the app inside a frame, and forms post only here.
/**
 * A Cognito managed login address: Cognito's own (staging, for example
 * practice-staging.auth.ap-south-1.amazoncognito.com) or the company's auth.<domain> (production).
 */
const COGNITO_DOMAIN = /^(?:[a-z0-9-]+\.auth\.[a-z0-9-]+\.amazoncognito\.com|auth\.(?:[a-z0-9-]+\.)+[a-z]{2,})$/;

export function contentSecurityPolicy(cognitoDomain?: string): string {
  if (cognitoDomain && !COGNITO_DOMAIN.test(cognitoDomain)) {
    throw new Error(`Not a Cognito sign-in address: ${cognitoDomain}`);
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' blob:",
    cognitoDomain ? `connect-src 'self' https://${cognitoDomain}` : "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** The policy without Cognito (development and tests). */
export const CONTENT_SECURITY_POLICY = contentSecurityPolicy();

export function webSecurityHeaders(cognitoDomain?: string): Record<string, string> {
  return { ...WEB_SECURITY_HEADERS, 'Content-Security-Policy': contentSecurityPolicy(cognitoDomain) };
}

export const WEB_SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

/** Added only where the site is served over HTTPS (CloudFront), never locally. */
export const HTTPS_ONLY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};
