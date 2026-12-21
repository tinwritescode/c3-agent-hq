import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';

export interface ProxyAwareRequest {
  readonly socket?: { readonly remoteAddress?: string | undefined };
  readonly ip?: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly secure?: boolean;
}

/**
 * Strips IPv4-mapped IPv6 prefix (`::ffff:1.2.3.4` -> `1.2.3.4`) and brackets/ports.
 */
export function normalizeIp(raw: string | undefined): string {
  if (!raw) {
    return '';
  }
  let ip = raw.trim();
  // Strip IPv6 brackets with optional port: [::1]:1234 -> ::1
  if (ip.startsWith('[')) {
    const close = ip.indexOf(']');
    if (close !== -1) {
      ip = ip.slice(1, close);
    }
  } else {
    // Strip IPv4 port: 1.2.3.4:1234 -> 1.2.3.4
    const firstColon = ip.indexOf(':');
    const lastColon = ip.lastIndexOf(':');
    if (firstColon !== -1 && firstColon === lastColon) {
      ip = ip.slice(0, firstColon);
    }
  }

  if (ip.toLowerCase().startsWith('::ffff:')) {
    const v4 = ip.slice(7);
    if (isIP(v4) === 4) {
      return v4;
    }
  }

  return ip;
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  let result = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    result = ((result << 8) | n) >>> 0;
  }
  return result;
}

function inCidrV4(ipNum: number, network: number, prefixLen: number): boolean {
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipNum & mask) === (network & mask);
}

const TRUSTED_V4_RANGES: readonly [number, number][] = [
  [0x7f000000, 8], // 127.0.0.0/8 loopback
  [0x0a000000, 8], // 10.0.0.0/8 RFC 1918 private
  [0xac100000, 12], // 172.16.0.0/12 RFC 1918 private
  [0xc0a80000, 16], // 192.168.0.0/16 RFC 1918 private
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local
  [0x64400000, 10], // 100.64.0.0/10 RFC 6598 CGNAT (cloud / PaaS edge proxies)
];

function parseIpv6Part(part: string): number[] | null {
  if (part === '') return [];
  const tokens = part.split(':');
  const out: number[] = [];
  for (const tok of tokens) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
    out.push(Number.parseInt(tok, 16));
  }
  return out;
}

function parseIpv6Groups(ip: string): number[] | null {
  const withoutZone = ip.split('%')[0] ?? ip;
  const halves = withoutZone.split('::');
  if (halves.length > 2) {
    return null;
  }

  const left = parseIpv6Part(halves[0] ?? '');
  if (!left) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseIpv6Part(halves[1] ?? '');
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/**
 * Reports whether an IP belongs to trusted proxy ranges:
 * loopback, RFC 1918 private, link-local, or RFC 6598 CGNAT (`100.64.0.0/10`).
 * Matches Go C3's `echo.TrustIPRange(100.64.0.0/10)` + default private/loopback trust.
 */
export function isTrustedProxyIp(rawIp: string): boolean {
  const ip = normalizeIp(rawIp);
  const version = isIP(ip);
  if (version === 4) {
    const num = ipv4ToUint32(ip);
    if (num === null) return false;
    return TRUSTED_V4_RANGES.some(([net, prefix]) => inCidrV4(num, net, prefix));
  }
  if (version === 6) {
    const groups = parseIpv6Groups(ip);
    if (!groups) return false;
    const g0 = groups[0] ?? 0;
    const isLoopback =
      g0 === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0 &&
      groups[6] === 0 &&
      groups[7] === 1;
    const isUniqueLocal = (g0 & 0xfe00) === 0xfc00; // fc00::/7
    const isLinkLocal = (g0 & 0xffc0) === 0xfe80; // fe80::/10
    return isLoopback || isUniqueLocal || isLinkLocal;
  }
  return false;
}

/**
 * Extracts the real client IP safely:
 *   - When `trustProxyHeaders` is false: direct socket IP only.
 *   - When `trustProxyHeaders` is true: if the direct peer is a trusted proxy hop,
 *     walks `X-Forwarded-For` from right to left and returns the rightmost untrusted IP,
 *     defeating leftmost XFF spoofing attacks.
 */
export function extractRealIp(req: ProxyAwareRequest, trustProxyHeaders: boolean): string {
  const remoteIp = normalizeIp(req.socket?.remoteAddress ?? req.ip ?? '127.0.0.1');
  if (!trustProxyHeaders || !isTrustedProxyIp(remoteIp)) {
    return remoteIp || '127.0.0.1';
  }

  const xffHeader = req.headers['x-forwarded-for'];
  const xffRaw = Array.isArray(xffHeader) ? xffHeader.join(',') : (xffHeader ?? '');
  if (xffRaw.trim() === '') {
    return remoteIp;
  }

  const hops = xffRaw
    .split(',')
    .map((entry) => normalizeIp(entry))
    .filter((entry) => entry !== '' && isIP(entry) !== 0);

  // Walk right-to-left: the proxy appends the real client IP on the right.
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i];
    if (hop && !isTrustedProxyIp(hop)) {
      return hop;
    }
  }

  return hops[0] ?? remoteIp;
}

/**
 * Determines whether the incoming request arrived over HTTPS, honoring
 * `X-Forwarded-Proto: https` ONLY when `trustProxyHeaders` is enabled and the
 * direct peer is in a trusted proxy range.
 */
export function isRequestSecure(req: ProxyAwareRequest, trustProxyHeaders: boolean): boolean {
  if (req.secure) {
    return true;
  }
  if (!trustProxyHeaders) {
    return false;
  }
  const remoteIp = normalizeIp(req.socket?.remoteAddress ?? '');
  if (!isTrustedProxyIp(remoteIp)) {
    return false;
  }
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
  return (proto ?? '').split(',')[0]?.trim().toLowerCase() === 'https';
}
