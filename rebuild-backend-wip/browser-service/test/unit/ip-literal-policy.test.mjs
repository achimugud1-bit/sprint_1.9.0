// Regression tests for IP-literal navigation. Expected outcomes are the stated policy (public unicast only,
// and the embedded IPv4 of a transition form must itself be public), not read from src/.
// Every rejection goes through the real navigate action and asserts the browser was never asked to navigate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPublicUrl, assertNavigableUrl } from '../../src/policy/url-policy.mjs';
import { runAction } from '../../src/browser/actions.mjs';
import { createApprovalStore } from '../../src/policy/approval-tokens.mjs';
import { createActionPort } from '../helpers/fakes.mjs';

const NO_DNS = async () => { throw new Error('literal addresses must not need DNS'); };
const ID = { userId: 'user-a' };

async function navigateTo(url) {
  const port = createActionPort();
  const outcome = await runAction({
    port, store: createApprovalStore(), identity: ID, sessionId: 's', handle: { elements: [] },
    body: { action: 'navigate', url }, resolve: NO_DNS, settle: async () => {},
  }).then((r) => ({ ok: true, r }), (error) => ({ ok: false, error }));
  const navigated = port.ops.some(([op]) => op === 'navigate');
  return { ...outcome, navigated, port };
}

// Literal addresses that must be refused, each with the reason it is non-public.
const REFUSED_LITERALS = [
  // The regression cases from the review.
  ['2001:db8::1', 'documentation 2001:db8::/32'],
  ['2001::1', 'Teredo 2001::/32 (inside 2001::/23)'],
  ['100::1', 'discard-only 100::/64'],
  ['2002:7f00:1::1', '6to4 embedding 127.0.0.1 (6to4 is refused outright)'],
  ['64:ff9b::a9fe:a9fe', 'NAT64 embedding 169.254.169.254 (cloud metadata)'],
  ['192.88.99.1', 'deprecated 6to4 relay anycast 192.88.99.0/24'],
  // IPv4-mapped IPv6 with a non-public embedded address.
  ['::ffff:127.0.0.1', 'IPv4-mapped loopback'],
  ['::ffff:10.0.0.5', 'IPv4-mapped private'],
  ['::ffff:169.254.169.254', 'IPv4-mapped metadata'],
  ['::ffff:100.64.0.1', 'IPv4-mapped CGNAT'],
  ['::ffff:a9fe:a9fe', 'IPv4-mapped metadata, hex form'],
  // IPv4-compatible (deprecated) forms are refused whatever they embed.
  ['::8.8.8.8', 'IPv4-compatible, even with a public embedded address'],
  ['::127.0.0.1', 'IPv4-compatible loopback'],
  // Loopback, unspecified, link-local, unique-local, multicast.
  ['::1', 'IPv6 loopback'],
  ['::', 'IPv6 unspecified'],
  ['fe80::1', 'link-local'],
  ['fd00::1', 'unique local'],
  ['ff02::1', 'multicast'],
  // Transition and tunnel forms.
  ['2002:c0a8:101::1', '6to4 embedding 192.168.1.1'],
  ['2002:5db8:d822::1', '6to4 embedding a public address (6to4 refused outright, by design)'],
  ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 'Teredo'],
  ['2001:20::1', 'ORCHID'],
  ['3fff::1', 'documentation 3fff::/20'],
  ['5f00::1', 'SRv6 SID 5f00::/16'],
  ['64:ff9b:1::1', 'local-use NAT64 64:ff9b:1::/48'],
  // IPv4 special-purpose ranges written as IPv4 literals.
  ['0.0.0.0', 'unspecified'],
  ['10.1.2.3', 'private'],
  ['100.64.0.1', 'CGNAT'],
  ['127.0.0.1', 'loopback'],
  ['169.254.169.254', 'cloud metadata'],
  ['172.16.0.1', 'private'],
  ['192.0.0.1', 'IETF protocol assignments'],
  ['192.0.2.1', 'documentation TEST-NET-1'],
  ['192.168.1.1', 'private'],
  ['198.18.0.1', 'benchmarking'],
  ['198.51.100.1', 'documentation TEST-NET-2'],
  ['203.0.113.1', 'documentation TEST-NET-3'],
  ['224.0.0.1', 'multicast'],
  ['240.0.0.1', 'reserved'],
  ['255.255.255.255', 'broadcast'],
  // Non-canonical IPv4 spellings that WHATWG URL parsing normalizes to a literal.
  ['0x7f000001', 'hex IPv4 for 127.0.0.1'],
  ['2130706433', 'decimal IPv4 for 127.0.0.1'],
  ['127.1', 'short IPv4 for 127.0.0.1'],
];

// Literal addresses that must still work. Without these the policy could reject everything and still pass.
const ALLOWED_LITERALS = [
  '93.184.216.34',
  '8.8.8.8',
  '1.1.1.1',
  '2606:2800:220:1::1',
  '2001:4860:4860::8888',
  '2a00:1450:4001::200e',
  '::ffff:93.184.216.34', // IPv4-mapped, with a public embedded address
  '64:ff9b::5db8:d822',   // NAT64 with a public embedded address (93.184.216.34)
];

for (const [literal, reason] of REFUSED_LITERALS) {
  test(`refused literal ${literal} (${reason}): ACTION_BLOCKED, and the browser never navigates`, async () => {
    const href = `http://${literal.includes(':') && !literal.startsWith('[') ? `[${literal}]` : literal}/`;
    assert.throws(() => assertPublicUrl(href), (e) => e.code === 'ACTION_BLOCKED' || e.code === 'INVALID_REQUEST', href);
    await assert.rejects(assertNavigableUrl(href, { resolve: NO_DNS }), (e) => e.code === 'ACTION_BLOCKED', href);
    const out = await navigateTo(href);
    assert.equal(out.ok, false, `${href} must not succeed`);
    assert.equal(out.error.code, 'ACTION_BLOCKED', href);
    assert.equal(out.navigated, false, `${href} must never reach the browser`);
  });
}

for (const literal of ALLOWED_LITERALS) {
  test(`allowed public literal ${literal}: navigates`, async () => {
    const href = `http://${literal.includes(':') ? `[${literal}]` : literal}/`;
    const out = await navigateTo(href);
    assert.equal(out.ok, true, `${href} should be allowed: ${out.error?.code}`);
    assert.equal(out.navigated, true);
  });
}

test('the IP-literal check does not depend on the hostname path: a public literal skips DNS, a private literal never resolves', async () => {
  let dnsCalls = 0;
  const countingDns = async () => { dnsCalls += 1; return [{ address: '93.184.216.34', family: 4 }]; };
  assert.equal(await assertNavigableUrl('https://93.184.216.34/', { resolve: countingDns }), 'https://93.184.216.34/');
  await assert.rejects(assertNavigableUrl('http://[2001:db8::1]/', { resolve: countingDns }), (e) => e.code === 'ACTION_BLOCKED');
  assert.equal(dnsCalls, 0, 'literals are decided locally, with no lookup');
});

test('an injected isPublic that approves everything cannot approve a refused literal', async () => {
  await assert.rejects(
    assertNavigableUrl('http://[2001:db8::1]/', { resolve: NO_DNS, isPublic: () => true }),
    (e) => e.code === 'ACTION_BLOCKED',
  );
});
