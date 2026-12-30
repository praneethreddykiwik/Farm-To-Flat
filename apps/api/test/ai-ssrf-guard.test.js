/**
 * SSRF / DNS-rebinding guard for the custom AI service (31 Dec 2026).
 *
 * AI_CUSTOM_BASE_URL is admin-set env, and safeBaseUrl already rejects IP literals / localhost /
 * internal names at config time. assertPublicHost adds the request-time check: a name that resolves
 * to an internal address (DNS rebinding) is refused before the POST, while a name that can't be
 * resolved at all is left to the fetch (so a network-less run is never blocked).
 */
import { describe, expect, it } from 'vitest';
import { isPrivateIp, assertPublicHost } from '../src/lib/ai-providers.js';

describe('isPrivateIp', () => {
  it('flags loopback, private, link-local and CGNAT IPv4', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254', // cloud metadata endpoint
      '100.64.0.1', // CGNAT
      '0.0.0.0',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('allows public IPv4', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '192.167.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('flags IPv6 loopback, ULA, link-local and IPv4-mapped-private', () => {
    for (const ip of ['::1', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('allows public IPv6 and treats a non-IP as unsafe', () => {
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false); // public (1.1.1.1 v6)
    expect(isPrivateIp('not-an-ip')).toBe(true);
  });
});

describe('assertPublicHost', () => {
  it('rejects a URL whose host is a private IP literal (no DNS needed)', async () => {
    await expect(assertPublicHost('https://127.0.0.1/v1/chat')).rejects.toThrow();
    await expect(assertPublicHost('https://169.254.169.254/latest/meta-data')).rejects.toThrow();
    await expect(assertPublicHost('https://[::1]/x')).rejects.toThrow();
  });

  it('allows a public IP literal', async () => {
    await expect(assertPublicHost('https://8.8.8.8/v1/chat')).resolves.toBeUndefined();
  });

  it('does not throw when a name cannot be resolved (left to the fetch)', async () => {
    // A name that will not resolve in a network-less run must pass through, not fail closed.
    await expect(
      assertPublicHost('https://nonexistent.invalid.example/v1/chat'),
    ).resolves.toBeUndefined();
  });
});
