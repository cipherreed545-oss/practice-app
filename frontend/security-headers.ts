// Protective headers for the web app. CloudFront sends these in AWS (Phase 7); `vite preview`
// sends them locally, so a production build can be tried under the same rules.
// The content security policy lets the page run only its own code from its own site:
// - scripts, styles and fonts: this site only (the build has no inline scripts or styles; a test checks);
// - images: this site, plus blob: for scan images shown from memory;
// - connections: this site only (the API is on the same site);
// - nothing may put the app inside a frame, and forms post only here.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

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
