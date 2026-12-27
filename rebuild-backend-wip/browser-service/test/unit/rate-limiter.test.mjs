import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter } from '../../src/limits/rate-limiter.mjs';

function clockAt(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms) => { now += ms; }, get value() { return now; } };
}

test('requests within the limit pass; the first over-limit request is refused with a retry time', () => {
  const c = clockAt();
  const rl = createRateLimiter({ rules: { act: { limit: 3, windowMs: 60_000 } }, clock: c.now });
  assert.equal(rl.consume('act', 'u1').allowed, true);
  assert.equal(rl.consume('act', 'u1').allowed, true);
  assert.equal(rl.consume('act', 'u1').allowed, true);
  const refused = rl.consume('act', 'u1');
  assert.equal(refused.allowed, false);
  assert.equal(refused.retryAfterSeconds, 60);
});

test('retry time shrinks as the window ages and is never below one second', () => {
  const c = clockAt();
  const rl = createRateLimiter({ rules: { act: { limit: 1, windowMs: 10_000 } }, clock: c.now });
  rl.consume('act', 'u');
  c.advance(9_100);
  const r = rl.consume('act', 'u');
  assert.equal(r.allowed, false);
  assert.equal(r.retryAfterSeconds, 1);
});

test('two users have independent quotas', () => {
  const c = clockAt();
  const rl = createRateLimiter({ rules: { act: { limit: 2, windowMs: 60_000 } }, clock: c.now });
  rl.consume('act', 'alice'); rl.consume('act', 'alice');
  assert.equal(rl.consume('act', 'alice').allowed, false);
  assert.equal(rl.consume('act', 'bob').allowed, true, 'bob is unaffected by alice');
});

test('rules are independent of each other for the same user', () => {
  const c = clockAt();
  const rl = createRateLimiter({ rules: { start: { limit: 1, windowMs: 60_000 }, act: { limit: 5, windowMs: 60_000 } }, clock: c.now });
  rl.consume('start', 'u');
  assert.equal(rl.consume('start', 'u').allowed, false);
  assert.equal(rl.consume('act', 'u').allowed, true);
});

test('an expired window resets the count', () => {
  const c = clockAt();
  const rl = createRateLimiter({ rules: { act: { limit: 1, windowMs: 5_000 } }, clock: c.now });
  rl.consume('act', 'u');
  assert.equal(rl.consume('act', 'u').allowed, false);
  c.advance(5_000);
  assert.equal(rl.consume('act', 'u').allowed, true);
});

test('expired entries are swept, so memory does not grow with past users', () => {
  const c = clockAt();
  const rl = createRateLimiter({ rules: { act: { limit: 1, windowMs: 1_000 } }, clock: c.now });
  for (let i = 0; i < 500; i += 1) rl.consume('act', `user-${i}`);
  assert.equal(rl.size, 500);
  c.advance(1_000);
  assert.equal(rl.sweep(), 500);
  assert.equal(rl.size, 0);
});

test('the key cap is enforced and fails closed for new keys while active ones are kept', () => {
  const c = clockAt();
  const rl = createRateLimiter({ rules: { act: { limit: 1, windowMs: 60_000 } }, maxKeys: 3, clock: c.now });
  for (const u of ['a', 'b', 'c']) assert.equal(rl.consume('act', u).allowed, true);
  const refused = rl.consume('act', 'd');
  assert.equal(refused.allowed, false, 'a new user is refused once the table is full');
  assert.equal(rl.size, 3);
  assert.equal(rl.consume('act', 'a').allowed, false, 'existing users keep their own window');
  c.advance(60_000);
  assert.equal(rl.consume('act', 'd').allowed, true, 'once windows expire, new keys fit again');
});

test('invalid rules and unknown rule names are rejected', () => {
  assert.throws(() => createRateLimiter({ rules: { x: { limit: 0, windowMs: 1000 } } }), /Invalid rate rule/);
  assert.throws(() => createRateLimiter({ rules: { x: { limit: 1, windowMs: 1.5 } } }), /Invalid rate rule/);
  const rl = createRateLimiter({ rules: { x: { limit: 1, windowMs: 1000 } } });
  assert.throws(() => rl.consume('nope', 'u'), /Unknown rate rule/);
});
