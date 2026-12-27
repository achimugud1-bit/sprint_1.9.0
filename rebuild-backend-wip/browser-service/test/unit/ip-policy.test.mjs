// Address classification vectors. Expected values are written out here by hand, from the ranges
// in the IANA special-purpose registries, not computed from the module under test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress } from '../../src/net/ip-policy.mjs';

const PUBLIC_V4 = ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.255.255', '172.32.0.1', '100.63.255.255', '198.17.255.255', '223.255.255.255'];
const PRIVATE_V4 = [
  '0.0.0.0', '0.255.255.255', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.254',
  '127.0.0.1', '127.255.255.255', '169.254.169.254', '169.254.0.1', '172.16.0.1', '172.31.255.255',
  '192.0.0.8', '192.0.2.1', '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.19.255.255',
  '198.51.100.7', '203.0.113.9', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
];
const PUBLIC_V6 = ['2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001::200e', '2400:cb00::1'];
const PRIVATE_V6 = [
  '::', '::1', '::127.0.0.1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:169.254.169.254',
  '::ffff:a9fe:a9fe', '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:0001::1', '2002:c0a8:0101::1',
  'fc00::1', 'fd12:3456::1', 'fe80::1', 'fec0::1', 'ff02::1', '2001:db8::1', '2001::1', '100::1', '3fff::1',
];
const PUBLIC_MAPPED = ['::ffff:8.8.8.8', '::ffff:808:808'];

for (const addr of PUBLIC_V4) test(`public IPv4 ${addr} is allowed`, () => assert.equal(isPublicAddress(addr), true));
for (const addr of PRIVATE_V4) test(`private or reserved IPv4 ${addr} is refused`, () => assert.equal(isPublicAddress(addr), false));
for (const addr of PUBLIC_V6) test(`public IPv6 ${addr} is allowed`, () => assert.equal(isPublicAddress(addr), true));
for (const addr of PRIVATE_V6) test(`private or internal IPv6 ${addr} is refused`, () => assert.equal(isPublicAddress(addr), false));
for (const addr of PUBLIC_MAPPED) test(`IPv4-mapped public ${addr} is judged by its embedded IPv4 address`, () => assert.equal(isPublicAddress(addr), true));

test('non-IP input is never public', () => {
  for (const v of ['example.com', '', null, undefined, '999.1.1.1', '1.2.3', 'gggg::1']) {
    assert.equal(isPublicAddress(v), false, String(v));
  }
});

test('unallocated IPv6 space outside 2000::/3 is refused by default', () => {
  assert.equal(isPublicAddress('4000::1'), false);
});
