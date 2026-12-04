/**
 * Helper to determine if insecure HTTP on localhost is allowed in production mode.
 *
 * In production deployments (e.g. Netlify/Vercel), HTTPS is mandatory and cookies
 * must carry the `secure: true` attribute. However, when running the production
 * container locally (via Docker Compose) over plain HTTP, forcing HTTPS redirects
 * loops or breaks, and `secure: true` cookies are rejected by browsers over HTTP.
 *
 * When ALLOW_INSECURE_LOCALHOST is set to "true", HTTPS redirects are bypassed
 * and cookies are set without `secure: true`.
 * When unset or false, production security behavior remains 100% strict and unchanged.
 */

export function isAllowInsecureLocalhost(): boolean {
  return process.env.ALLOW_INSECURE_LOCALHOST === "true";
}

export function isSecureCookie(): boolean {
  return process.env.NODE_ENV === "production" && !isAllowInsecureLocalhost();
}
