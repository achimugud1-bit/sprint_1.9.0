// Address classification for outbound requests. Only globally routable unicast addresses are public.
// Everything else is refused: private, loopback, link-local, multicast, reserved, documentation,
// shared (CGNAT), benchmarking, cloud metadata (169.254.169.254), and IPv4 embedded in IPv6
// (IPv4-mapped, IPv4-compatible, NAT64, 6to4) when the embedded IPv4 address is itself non-public.
import { isIP } from 'node:net';

const IPV4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

// IPv6 prefixes that are never public. 2000::/3 (global unicast) is the only allowed range.
const IPV6_BLOCKED = [
  ['::', 96], // unspecified, loopback, and deprecated IPv4-compatible space
  ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['5f00::', 16],
  ['64:ff9b:1::', 48], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
];

/** Parses strict dotted-quad IPv4 to an unsigned 32-bit integer, or null. */
export function parseIpv4(value) {
  if (typeof value !== 'string' || isIP(value) !== 4) return null;
  return value.split('.').reduce((acc, part) => (acc * 256) + Number(part), 0);
}

/** Parses an IPv6 literal (with optional embedded IPv4 tail) to a 128-bit BigInt, or null. */
export function parseIpv6(value) {
  if (typeof value !== 'string' || isIP(value) !== 6) return null;
  let s = value.toLowerCase();
  if (s.includes('.')) {
    const cut = s.lastIndexOf(':');
    const v4 = parseIpv4(s.slice(cut + 1));
    if (v4 === null) return null;
    s = `${s.slice(0, cut + 1)}${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  let out = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out = (out << 16n) | BigInt(parseInt(g, 16));
  }
  return out;
}

function inPrefix(value, prefixAddr, bits, width) {
  const shift = BigInt(width - bits);
  return (value >> shift) === (prefixAddr >> shift);
}

const V4_BLOCKED = IPV4_BLOCKED.map(([addr, bits]) => [parseIpv4(addr), bits]);
const V6_BLOCKED = IPV6_BLOCKED.map(([addr, bits]) => [parseIpv6(addr), bits]);

/** True only for an IPv4 address outside every non-public range. */
export function isPublicIpv4(value) {
  const n = typeof value === 'number' ? value : parseIpv4(value);
  if (n === null) return false;
  return !V4_BLOCKED.some(([base, bits]) => inPrefix(BigInt(n), BigInt(base), bits, 32));
}

/**
 * True only for public unicast IPv6. Embedded IPv4 forms are judged by the IPv4 address they carry:
 * ::ffff:a.b.c.d (mapped), ::a.b.c.d (compatible, always refused), 64:ff9b::/96 (NAT64),
 * and 2002::/16 (6to4, which is blocked outright above).
 */
export function isPublicIpv6(value) {
  const v = typeof value === 'bigint' ? value : parseIpv6(value);
  if (v === null) return false;
  if (inPrefix(v, parseIpv6('::ffff:0:0'), 96, 128)) return isPublicIpv4(Number(v & 0xffffffffn));
  if (inPrefix(v, parseIpv6('64:ff9b::'), 96, 128)) return isPublicIpv4(Number(v & 0xffffffffn));
  if (V6_BLOCKED.some(([base, bits]) => inPrefix(v, base, bits, 128))) return false;
  return inPrefix(v, parseIpv6('2000::'), 3, 128);
}

/** Classifies an IP literal (v4 or v6). Non-IP input is never public. */
export function isPublicAddress(address) {
  const kind = isIP(String(address ?? ''));
  if (kind === 4) return isPublicIpv4(address);
  if (kind === 6) return isPublicIpv6(address);
  return false;
}
