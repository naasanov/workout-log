import type { Request } from 'express';

/**
 * Public origin of this app for links. Prefers PUBLIC_APP_URL; otherwise
 * derives it from the request, since index.ts sets no `trust proxy` and req.protocol would report
 * Heroku's internal http rather than what the client used.
 */
export function resolveBaseUrl(req: Request): string {
  const configured = process.env.PUBLIC_APP_URL;
  if (configured) return configured.replace(/\/+$/, '');
  return requestOrigin(req);
}

/**
 * The origin this request arrived on. OAuth redirects use it rather than PUBLIC_APP_URL, because the
 * state cookie is bound to this host and a callback on any other host could not read it.
 */
export function requestOrigin(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() ?? req.protocol;
  return `${proto}://${req.headers.host}`;
}
