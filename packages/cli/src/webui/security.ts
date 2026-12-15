import { timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export const WEBUI_SESSION_COOKIE = 'momonga_webui_token';
export const WEBUI_MAX_BODY_OCTETS = 16 * 1024 * 1024;
export const WEBUI_DEFAULT_PORT = 3742;

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

export const constantTimeTokenEqual = (given: string, expected: string): boolean => {
  if (given === '' || expected === '') return false;
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Compare against self to keep constant-time execution before returning false.
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
};

export const parseCookies = (cookieHeader: string | undefined): Record<string, string> => {
  const out: Record<string, string> = {};
  if (cookieHeader === undefined || cookieHeader === '') return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawValue = part.slice(eq + 1).trim();
    if (key === '') continue;
    try {
      out[key] = decodeURIComponent(rawValue);
    } catch {
      out[key] = rawValue;
    }
  }
  return out;
};

export const sessionCookieHeader = (token: string, clear = false): string =>
  clear
    ? `${WEBUI_SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
    : `${WEBUI_SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`;

export const extractRequestToken = (headers: IncomingHttpHeaders): string | undefined => {
  const auth = headers.authorization;
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match !== null && match[1] !== undefined) return match[1].trim();
  }
  const headerToken = headers['x-momonga-token'];
  if (typeof headerToken === 'string' && headerToken.trim() !== '') return headerToken.trim();
  const cookies = parseCookies(typeof headers.cookie === 'string' ? headers.cookie : undefined);
  const cookieToken = cookies[WEBUI_SESSION_COOKIE];
  return cookieToken === undefined || cookieToken === '' ? undefined : cookieToken;
};

const splitHostPort = (rawHost: string): { hostname: string; portText: string | undefined } | undefined => {
  const host = rawHost.trim().toLowerCase();
  if (host === '' || host.includes('/') || host.includes('\\') || host.includes('@') || /\s/.test(host)) return undefined;
  if (host.startsWith('[')) {
    const close = host.indexOf(']');
    if (close < 0) return undefined;
    const hostname = host.slice(1, close);
    const rest = host.slice(close + 1);
    if (rest === '') return { hostname, portText: undefined };
    if (!rest.startsWith(':')) return undefined;
    return { hostname, portText: rest.slice(1) };
  }
  const colon = host.indexOf(':');
  if (colon < 0) return { hostname: host, portText: undefined };
  if (host.indexOf(':', colon + 1) >= 0) return undefined;
  return { hostname: host.slice(0, colon), portText: host.slice(colon + 1) };
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const VALID_LAN_HOSTNAME = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;

export const isAllowedHost = (
  hostHeader: string | undefined,
  options: { readonly port: number; readonly lan: boolean; readonly lanAddresses: readonly string[] },
): boolean => {
  if (hostHeader === undefined) return false;
  const parsed = splitHostPort(hostHeader);
  if (parsed === undefined) return false;
  if (parsed.portText !== undefined) {
    if (!/^\d+$/.test(parsed.portText) || Number(parsed.portText) !== options.port) return false;
  } else if (options.port !== 80) {
    return false;
  }
  if (LOOPBACK_HOSTS.has(parsed.hostname)) return true;
  if (!options.lan) return false;
  if (options.lanAddresses.includes(parsed.hostname)) return true;
  return parsed.hostname.endsWith('.local') && VALID_LAN_HOSTNAME.test(parsed.hostname);
};

export const isSameOriginMutation = (originHeader: string | undefined, hostHeader: string | undefined): boolean => {
  if (originHeader === undefined) return true;
  if (hostHeader === undefined) return false;
  try {
    const parsed = new URL(originHeader);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host.toLowerCase() === hostHeader.trim().toLowerCase();
  } catch {
    return false;
  }
};

const lanPriorityTier = (ip: string): number => {
  if (ip.startsWith('192.168.')) return 0;
  if (ip.startsWith('10.')) return 1;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(ip)) return 2;
  return 3;
};

export const sortAndFilterLanAddresses = (addresses: readonly string[]): string[] =>
  [...new Set(addresses.filter((ip) => ip !== '' && !ip.startsWith('127.') && !ip.startsWith('169.254.')))].sort(
    (a, b) => lanPriorityTier(a) - lanPriorityTier(b) || a.localeCompare(b),
  );
