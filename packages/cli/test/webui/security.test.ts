import { describe, expect, it } from 'vitest';
import { encodeQrMatrix, renderQrSvg, renderQrTerminal } from '../../src/webui/qr.ts';
import {
  SECURITY_HEADERS,
  WEBUI_SESSION_COOKIE,
  constantTimeTokenEqual,
  extractRequestToken,
  isAllowedHost,
  isSameOriginMutation,
  parseCookies,
  sessionCookieHeader,
  sortAndFilterLanAddresses,
} from '../../src/webui/security.ts';

describe('Web UI security helpers', () => {
  it('compares tokens in constant time and rejects empty or mismatched tokens', () => {
    const token = 'a'.repeat(64);
    expect(constantTimeTokenEqual(token, token)).toBe(true);
    expect(constantTimeTokenEqual('a'.repeat(63) + 'b', token)).toBe(false);
    expect(constantTimeTokenEqual('short', token)).toBe(false);
    expect(constantTimeTokenEqual('', '')).toBe(false);
    expect(constantTimeTokenEqual('', token)).toBe(false);
  });

  it('parses cookies and builds HttpOnly SameSite=Strict session cookies', () => {
    const header = sessionCookieHeader('abc123');
    expect(header).toContain(`${WEBUI_SESSION_COOKIE}=abc123`);
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Strict');
    expect(header).toContain('Path=/');

    const cleared = sessionCookieHeader('', true);
    expect(cleared).toContain('Max-Age=0');

    expect(parseCookies(`other=1; ${WEBUI_SESSION_COOKIE}=tok%20en`)).toEqual({
      other: '1',
      [WEBUI_SESSION_COOKIE]: 'tok en',
    });
  });

  it('extracts tokens from Bearer header, x-momonga-token, and session cookie', () => {
    expect(extractRequestToken({ authorization: 'Bearer tok1' })).toBe('tok1');
    expect(extractRequestToken({ 'x-momonga-token': 'tok2' })).toBe('tok2');
    expect(extractRequestToken({ cookie: `${WEBUI_SESSION_COOKIE}=tok3` })).toBe('tok3');
    expect(extractRequestToken({})).toBeUndefined();
  });

  it('validates Host headers against DNS rebinding in loopback and LAN modes', () => {
    expect(isAllowedHost('127.0.0.1:3742', { port: 3742, lan: false, lanAddresses: ['192.168.1.50'] })).toBe(true);
    expect(isAllowedHost('localhost:3742', { port: 3742, lan: false, lanAddresses: ['192.168.1.50'] })).toBe(true);
    expect(isAllowedHost('[::1]:3742', { port: 3742, lan: false, lanAddresses: ['192.168.1.50'] })).toBe(true);
    expect(isAllowedHost('127.0.0.1:9999', { port: 3742, lan: false, lanAddresses: ['192.168.1.50'] })).toBe(false);
    expect(isAllowedHost('evil.example:3742', { port: 3742, lan: false, lanAddresses: ['192.168.1.50'] })).toBe(false);
    expect(isAllowedHost('192.168.1.50:3742', { port: 3742, lan: false, lanAddresses: ['192.168.1.50'] })).toBe(false);

    expect(isAllowedHost('192.168.1.50:3742', { port: 3742, lan: true, lanAddresses: ['192.168.1.50'] })).toBe(true);
    expect(isAllowedHost('macbook.local:3742', { port: 3742, lan: true, lanAddresses: ['192.168.1.50'] })).toBe(true);
    expect(isAllowedHost('evil.example:3742', { port: 3742, lan: true, lanAddresses: ['192.168.1.50'] })).toBe(false);
    expect(isAllowedHost(undefined, { port: 3742, lan: true, lanAddresses: ['192.168.1.50'] })).toBe(false);
  });

  it('rejects cross-origin mutations', () => {
    expect(isSameOriginMutation(undefined, '127.0.0.1:3742')).toBe(true);
    expect(isSameOriginMutation('http://127.0.0.1:3742', '127.0.0.1:3742')).toBe(true);
    expect(isSameOriginMutation('http://evil.example:3742', '127.0.0.1:3742')).toBe(false);
    expect(isSameOriginMutation('not-a-url', '127.0.0.1:3742')).toBe(false);
  });

  it('defines strict CSP and anti-framing headers', () => {
    expect(SECURITY_HEADERS['content-security-policy']).toContain("script-src 'self'");
    expect(SECURITY_HEADERS['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(SECURITY_HEADERS['x-frame-options']).toBe('DENY');
    expect(SECURITY_HEADERS['x-content-type-options']).toBe('nosniff');
  });
  it('filters link-local/loopback and orders private LAN IPv4 addresses cleanly', () => {
    expect(
      sortAndFilterLanAddresses(['169.254.12.3', '127.0.0.1', '100.64.0.1', '172.20.10.2', '10.0.0.5', '192.168.1.25', '192.168.1.25']),
    ).toEqual(['192.168.1.25', '10.0.0.5', '172.20.10.2', '100.64.0.1']);
  });
});

describe('QR code encoder', () => {
  it('places ISO/IEC 18004 finder patterns, timing lines, and dark module at (size-8, 8)', () => {
    const matrix = encodeQrMatrix('http://192.168.1.50:3742/#token=' + 'a'.repeat(64));
    const size = matrix.length;
    expect(size).toBeGreaterThanOrEqual(21);
    // Top-left 7x7 finder corners and center
    expect(matrix[0]![0]).toBe(true);
    expect(matrix[0]![6]).toBe(true);
    expect(matrix[6]![0]).toBe(true);
    expect(matrix[3]![3]).toBe(true);
    expect(matrix[1]![1]).toBe(false);
    // Dark module at (size - 8, 8)
    expect(matrix[size - 8]![8]).toBe(true);
    // Timing pattern alternating on row 6
    expect(matrix[6]![8]).toBe(true);
    expect(matrix[6]![9]).toBe(false);
  });

  it('renders crisp SVG and compact terminal QR codes', () => {
    const payload = 'http://192.168.1.10:3742/#token=testtoken';
    const svg = renderQrSvg(payload);
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('fill="#000000"');

    const term = renderQrTerminal(payload);
    expect(term.split('\n').length).toBeGreaterThan(10);
    expect(term).toMatch(/[█▀▄]/);
  });
});
