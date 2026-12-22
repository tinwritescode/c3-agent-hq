import { describe, expect, test } from 'bun:test';

import {
  assertSsrfSafeUrl,
  isBlockedIpAddress,
  SsrfBlockedError,
  validateStaticConnectorUrl,
} from './ssrf-guard';

describe('ssrf-guard', () => {
  test('blocks IPv4 loopback, RFC1918 private, link-local, cloud metadata, CGNAT, and unspecified ranges', () => {
    const blocked = [
      '0.0.0.0',
      '0.1.2.3',
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.0.1',
      '192.168.255.254',
      '169.254.169.254',
      '169.254.0.1',
      '100.64.0.1',
      '100.127.255.254',
      '224.0.0.1',
      '255.255.255.255',
    ];
    for (const ip of blocked) {
      expect(isBlockedIpAddress(ip)).toBeDefined();
    }

    // Public IPv4 addresses are allowed.
    expect(isBlockedIpAddress('1.1.1.1')).toBeUndefined();
    expect(isBlockedIpAddress('8.8.8.8')).toBeUndefined();
    expect(isBlockedIpAddress('93.184.216.34')).toBeUndefined();
    expect(isBlockedIpAddress('172.15.255.255')).toBeUndefined();
    expect(isBlockedIpAddress('172.32.0.1')).toBeUndefined();
    expect(isBlockedIpAddress('100.63.255.255')).toBeUndefined();
    expect(isBlockedIpAddress('100.128.0.1')).toBeUndefined();
  });

  test('blocks IPv6 loopback, unique local, link-local, multicast, and IPv4-mapped metadata/loopback', () => {
    const blocked = [
      '::',
      '::1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'fe80::1%en0',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.5',
      '64:ff9b::169.254.169.254',
      '::127.0.0.1',
      '::169.254.169.254',
      '::a9fe:a9fe',
      '2002:7f00:0001::1',
      '2002:a9fe:a9fe::1',
      '2001::1',
      '2001:0000:4136:e378:8000:63bf:3fff:fdd2',
      'fec0::1',
      'feff::1',
    ];
    for (const ip of blocked) {
      expect(isBlockedIpAddress(ip)).toBeDefined();
    }

    // URL forms for deprecated IPv4-compatible, 6to4, Teredo, and site-local IPv6 are also blocked.
    for (const url of [
      'http://[::127.0.0.1]/secret',
      'http://[::169.254.169.254]/latest/meta-data/',
      'http://[2002:a9fe:a9fe::1]/latest/meta-data/',
      'http://[2001::1]/internal',
      'http://[fec0::1]/internal',
    ]) {
      expect(() => validateStaticConnectorUrl(url)).toThrow(SsrfBlockedError);
    }

    // Public IPv6 address is allowed.
    expect(isBlockedIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBeUndefined();
  });

  test('validates URL protocols, embedded credentials, and internal/loopback hostnames', () => {
    const badUrls = [
      '',
      'not-a-url',
      'file:///etc/passwd',
      'ftp://example.com/file',
      'gopher://127.0.0.1:70/',
      'javascript:alert(1)',
      'https://user:pass@example.com/hook',
      'http://localhost:8080/hook',
      'http://sub.localhost/hook',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://service.internal/api',
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:3000/mcp',
      'http://[::1]:3000/mcp',
      'http://2130706433/secret', // decimal 127.0.0.1
    ];
    for (const url of badUrls) {
      expect(() => validateStaticConnectorUrl(url)).toThrow(SsrfBlockedError);
    }

    const ok = validateStaticConnectorUrl('https://hooks.example.com/v1/events');
    expect(ok.hostname).toBe('hooks.example.com');
  });

  test('blocks DNS hostnames resolving to private, loopback, or metadata IP addresses', async () => {
    await expect(
      assertSsrfSafeUrl('https://rebind.example.com/hook', {
        lookup: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    await expect(
      assertSsrfSafeUrl('https://dual-stack.example.com/hook', {
        lookup: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.12', family: 4 },
        ],
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    await expect(
      assertSsrfSafeUrl('https://v6-private.example.com/hook', {
        lookup: async () => [{ address: 'fd00::1', family: 6 }],
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    const safe = await assertSsrfSafeUrl('https://api.example.com/webhook', {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(safe.resolvedAddresses).toEqual(['93.184.216.34']);
  });

  test('permits loopback only when explicitly opted in for controlled fixtures', async () => {
    await expect(assertSsrfSafeUrl('http://127.0.0.1:41234/hook')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );

    const allowed = await assertSsrfSafeUrl('http://127.0.0.1:41234/hook', {
      allowedLoopbackHosts: ['127.0.0.1:41234'],
    });
    expect(allowed.resolvedAddresses).toEqual(['127.0.0.1']);

    // Even when one loopback port is allowed, cloud metadata & other loopback hosts remain blocked.
    await expect(
      assertSsrfSafeUrl('http://169.254.169.254/latest/meta-data', {
        allowedLoopbackHosts: ['127.0.0.1:41234'],
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(
      assertSsrfSafeUrl('http://127.0.0.1:9999/other', {
        allowedLoopbackHosts: ['127.0.0.1:41234'],
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });
});
