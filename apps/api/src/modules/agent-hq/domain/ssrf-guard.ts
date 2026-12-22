import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export interface DnsAddressRecord {
  readonly address: string;
  readonly family: number;
}

export type SsrfLookupFn = (hostname: string) => Promise<readonly DnsAddressRecord[]>;

export interface SsrfGuardOptions {
  /**
   * Explicitly permits loopback targets (`127.0.0.0/8`, `::1`, `localhost`).
   * Defaults to `false` everywhere in production and runtime; set `true` ONLY for
   * the built-in loopback MCP server or controlled local test fixtures.
   */
  readonly allowLoopback?: boolean | undefined;
  /**
   * Optional allowlist of `host:port` (or bare `hostname`) loopback targets permitted in tests.
   */
  readonly allowedLoopbackHosts?: readonly string[] | undefined;
  /**
   * Injectable DNS lookup seam for deterministic SSRF unit tests.
   */
  readonly lookup?: SsrfLookupFn | undefined;
}

export interface SsrfValidatedUrl {
  readonly url: URL;
  readonly resolvedAddresses: readonly string[];
}

export class SsrfBlockedError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`SSRF protection blocked URL: ${reason}`);
    this.name = 'SsrfBlockedError';
    this.reason = reason;
  }
}

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

function parseIpv4Octets(ip: string): readonly [number, number, number, number] | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return undefined;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return undefined;
    }
    const n = Number.parseInt(part, 10);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return undefined;
    }
    nums.push(n);
  }
  const [a, b, c, d] = nums;
  if (a === undefined || b === undefined || c === undefined || d === undefined) {
    return undefined;
  }
  return [a, b, c, d];
}

/**
 * Checks whether an IPv4 address falls inside any non-public / SSRF-dangerous CIDR range.
 * Returns a human-readable block reason, or `undefined` when public/routable.
 */
export function isBlockedIpv4(
  ip: string,
  options?: { readonly allowLoopback?: boolean | undefined },
): string | undefined {
  const octets = parseIpv4Octets(ip);
  if (octets === undefined) {
    return 'invalid IPv4 address';
  }
  const [a, b, c] = octets;

  // 0.0.0.0/8 ("this host / current network")
  if (a === 0) {
    return 'unspecified network 0.0.0.0/8 is blocked';
  }
  // 127.0.0.0/8 (loopback)
  if (a === 127) {
    return options?.allowLoopback === true ? undefined : 'loopback address 127.0.0.0/8 is blocked';
  }
  // 10.0.0.0/8 (RFC 1918 private)
  if (a === 10) {
    return 'private network 10.0.0.0/8 is blocked';
  }
  // 100.64.0.0/10 (CGNAT / RFC 6598)
  if (a === 100 && b >= 64 && b <= 127) {
    return 'shared CGNAT range 100.64.0.0/10 is blocked';
  }
  // 169.254.0.0/16 (link-local & AWS/GCP/Azure IMDS 169.254.169.254)
  if (a === 169 && b === 254) {
    return 'link-local and cloud metadata range 169.254.0.0/16 is blocked';
  }
  // 172.16.0.0/12 (RFC 1918 private)
  if (a === 172 && b >= 16 && b <= 31) {
    return 'private network 172.16.0.0/12 is blocked';
  }
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) {
    return 'reserved network 192.0.0.0/24 is blocked';
  }
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) {
    return 'documentation range 192.0.2.0/24 is blocked';
  }
  // 192.168.0.0/16 (RFC 1918 private)
  if (a === 192 && b === 168) {
    return 'private network 192.168.0.0/16 is blocked';
  }
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) {
    return 'benchmarking range 198.18.0.0/15 is blocked';
  }
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) {
    return 'documentation range 198.51.100.0/24 is blocked';
  }
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) {
    return 'documentation range 203.0.113.0/24 is blocked';
  }
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) {
    return 'multicast and reserved IPv4 range 224.0.0.0/3 is blocked';
  }

  return undefined;
}

function parseIpv6Segment(segment: string): number[] | undefined {
  if (segment === '') {
    return [];
  }
  const groups = segment.split(':');
  const out: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) {
      return undefined;
    }
    out.push(Number.parseInt(group, 16));
  }
  return out;
}

function expandIpv6Groups(rawIp: string): readonly number[] | undefined {
  // Strip optional zone index (e.g. fe80::1%en0) and surrounding brackets.
  const withoutBrackets = rawIp.startsWith('[') && rawIp.endsWith(']') ? rawIp.slice(1, -1) : rawIp;
  const zoneIndex = withoutBrackets.indexOf('%');
  const clean = (zoneIndex >= 0 ? withoutBrackets.slice(0, zoneIndex) : withoutBrackets)
    .trim()
    .toLowerCase();

  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) into two hex groups.
  let normalized = clean;
  const lastColon = clean.lastIndexOf(':');
  if (lastColon >= 0 && clean.slice(lastColon + 1).includes('.')) {
    const ipv4Part = clean.slice(lastColon + 1);
    const octets = parseIpv4Octets(ipv4Part);
    if (octets === undefined) {
      return undefined;
    }
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${clean.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) {
    return undefined;
  }

  if (doubleColonParts.length === 1) {
    const groups = parseIpv6Segment(doubleColonParts[0] ?? '');
    return groups !== undefined && groups.length === 8 ? groups : undefined;
  }

  const left = parseIpv6Segment(doubleColonParts[0] ?? '');
  const right = parseIpv6Segment(doubleColonParts[1] ?? '');
  if (left === undefined || right === undefined) {
    return undefined;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return undefined;
  }
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function groupsToIpv4(high: number, low: number): string {
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

/**
 * Checks whether an IPv6 address (including IPv4-mapped / NAT64 forms) is blocked by SSRF policy.
 */
export function isBlockedIpv6(
  ip: string,
  options?: { readonly allowLoopback?: boolean | undefined },
): string | undefined {
  const groups = expandIpv6Groups(ip);
  if (groups === undefined || groups.length !== 8) {
    return 'invalid IPv6 address';
  }
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if (
    g0 === undefined ||
    g1 === undefined ||
    g2 === undefined ||
    g3 === undefined ||
    g4 === undefined ||
    g5 === undefined ||
    g6 === undefined ||
    g7 === undefined
  ) {
    return 'invalid IPv6 address';
  }

  const allZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;

  // :: (unspecified)
  if (allZeroPrefix && g5 === 0 && g6 === 0 && g7 === 0) {
    return 'unspecified IPv6 address :: is blocked';
  }
  // ::1 (loopback)
  if (allZeroPrefix && g5 === 0 && g6 === 0 && g7 === 1) {
    return options?.allowLoopback === true ? undefined : 'IPv6 loopback address ::1 is blocked';
  }
  // ::/96 (deprecated IPv4-compatible IPv6, e.g. ::127.0.0.1, ::169.254.169.254)
  if (allZeroPrefix && g5 === 0) {
    return 'deprecated IPv4-compatible IPv6 range ::/96 is blocked';
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (allZeroPrefix && g5 === 0xffff) {
    const mappedV4 = groupsToIpv4(g6, g7);
    const reason = isBlockedIpv4(mappedV4, options);
    return reason !== undefined ? `IPv4-mapped IPv6 (${mappedV4}): ${reason}` : undefined;
  }
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    const mappedV4 = groupsToIpv4(g6, g7);
    const reason = isBlockedIpv4(mappedV4, options);
    return reason !== undefined ? `NAT64 IPv6 (${mappedV4}): ${reason}` : undefined;
  }
  // 2001::/32 (Teredo tunneling)
  if (g0 === 0x2001 && g1 === 0x0000) {
    return 'Teredo IPv6 range 2001::/32 is blocked';
  }
  // 2002::/16 (6to4 tunneling)
  if (g0 === 0x2002) {
    return '6to4 IPv6 range 2002::/16 is blocked';
  }
  // fc00::/7 (unique local private range)
  if ((g0 & 0xfe00) === 0xfc00) {
    return 'unique local IPv6 range fc00::/7 is blocked';
  }
  // fe80::/10 (link-local)
  if ((g0 & 0xffc0) === 0xfe80) {
    return 'link-local IPv6 range fe80::/10 is blocked';
  }
  // fec0::/10 (deprecated site-local)
  if ((g0 & 0xffc0) === 0xfec0) {
    return 'deprecated site-local IPv6 range fec0::/10 is blocked';
  }
  // ff00::/8 (multicast)
  if ((g0 & 0xff00) === 0xff00) {
    return 'multicast IPv6 range ff00::/8 is blocked';
  }
  // 100::/64 (discard-only)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
    return 'discard-only IPv6 range 100::/64 is blocked';
  }
  // 2001:db8::/32 (documentation)
  if (g0 === 0x2001 && g1 === 0x0db8) {
    return 'documentation IPv6 range 2001:db8::/32 is blocked';
  }

  return undefined;
}

export function isBlockedIpAddress(
  ip: string,
  options?: { readonly allowLoopback?: boolean | undefined },
): string | undefined {
  const clean = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip;
  const zoneIndex = clean.indexOf('%');
  const bare = zoneIndex >= 0 ? clean.slice(0, zoneIndex) : clean;
  const family = isIP(bare);
  if (family === 4) {
    return isBlockedIpv4(bare, options);
  }
  if (family === 6) {
    return isBlockedIpv6(bare, options);
  }
  return 'unrecognized IP address literal';
}

function isLoopbackPermittedForUrl(parsed: URL, options?: SsrfGuardOptions): boolean {
  if (options?.allowLoopback === true) {
    return true;
  }
  if (options?.allowedLoopbackHosts !== undefined && options.allowedLoopbackHosts.length > 0) {
    const normalizedHost = parsed.host.toLowerCase();
    const normalizedHostname = parsed.hostname.toLowerCase();
    return options.allowedLoopbackHosts.some((allowed) => {
      const target = allowed.trim().toLowerCase();
      return target === normalizedHost || target === normalizedHostname;
    });
  }
  return false;
}

/**
 * Performs synchronous static SSRF validation on a URL before any DNS resolution or network I/O.
 * Enforces `http:` / `https:` protocol, forbids embedded credentials, and blocks private/loopback/
 * link-local/metadata hostnames and IP literals.
 */
export function validateStaticConnectorUrl(rawUrl: string, options?: SsrfGuardOptions): URL {
  const trimmed = rawUrl.trim();
  if (trimmed === '') {
    throw new SsrfBlockedError('URL is required');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SsrfBlockedError('URL is malformed');
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new SsrfBlockedError(`protocol "${parsed.protocol}" is not permitted`);
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SsrfBlockedError('embedded URL credentials are not permitted');
  }

  const rawHostname = parsed.hostname.toLowerCase();
  if (rawHostname === '') {
    throw new SsrfBlockedError('URL hostname is required');
  }

  const allowLoopback = isLoopbackPermittedForUrl(parsed, options);
  const bareHost =
    rawHostname.startsWith('[') && rawHostname.endsWith(']')
      ? rawHostname.slice(1, -1)
      : rawHostname;

  const ipFamily = isIP(bareHost);
  if (ipFamily === 4 || ipFamily === 6) {
    const reason = isBlockedIpAddress(bareHost, { allowLoopback });
    if (reason !== undefined) {
      throw new SsrfBlockedError(reason);
    }
    return parsed;
  }

  const trimmedHost = bareHost.replace(/\.+$/, '');
  const isLocalhostName =
    trimmedHost === 'localhost' ||
    trimmedHost === 'localhost.localdomain' ||
    trimmedHost === 'ip6-localhost' ||
    trimmedHost === 'ip6-loopback' ||
    trimmedHost.endsWith('.localhost');

  if (isLocalhostName) {
    if (!allowLoopback) {
      throw new SsrfBlockedError(`loopback hostname "${trimmedHost}" is blocked`);
    }
    return parsed;
  }

  if (
    BLOCKED_HOSTNAMES.has(trimmedHost) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => trimmedHost.endsWith(suffix))
  ) {
    throw new SsrfBlockedError(`internal hostname "${trimmedHost}" is blocked`);
  }

  return parsed;
}

async function defaultDnsLookup(hostname: string): Promise<readonly DnsAddressRecord[]> {
  const records = await dnsLookup(hostname, { all: true, order: 'verbatim' });
  return records.map((rec) => ({ address: rec.address, family: rec.family }));
}

/**
 * Full SSRF validation combining static URL checks with DNS resolution verification
 * across ALL returned A / AAAA records.
 */
export async function assertSsrfSafeUrl(
  rawUrl: string,
  options?: SsrfGuardOptions,
): Promise<SsrfValidatedUrl> {
  const parsed = validateStaticConnectorUrl(rawUrl, options);
  const allowLoopback = isLoopbackPermittedForUrl(parsed, options);
  const bareHost =
    parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;

  if (isIP(bareHost) !== 0) {
    return { url: parsed, resolvedAddresses: [bareHost] };
  }

  const lookup = options?.lookup ?? defaultDnsLookup;
  let records: readonly DnsAddressRecord[];
  try {
    records = await lookup(bareHost);
  } catch {
    throw new SsrfBlockedError(`unable to resolve hostname "${bareHost}"`);
  }

  if (records.length === 0) {
    throw new SsrfBlockedError(`hostname "${bareHost}" resolved to no IP addresses`);
  }

  const resolvedAddresses: string[] = [];
  for (const record of records) {
    const reason = isBlockedIpAddress(record.address, { allowLoopback });
    if (reason !== undefined) {
      throw new SsrfBlockedError(`hostname "${bareHost}" resolved to blocked address: ${reason}`);
    }
    resolvedAddresses.push(record.address);
  }

  return { url: parsed, resolvedAddresses };
}
