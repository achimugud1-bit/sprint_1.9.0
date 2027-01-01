import assert from 'node:assert/strict';
import { test } from 'node:test';
import { profileNameFor, sessionCreateBody } from './server.mjs';

test('each user gets a stable, private profile name', () => {
  const a = profileNameFor('user-a');
  assert.equal(a, profileNameFor('user-a'));
  assert.notEqual(a, profileNameFor('user-b'));
  assert.match(a, /^sprint-command-[0-9a-f]{24}$/);
  assert.ok(!a.includes('user-a'));
});

test('sessions save logins to the user profile and use the lighter screen', () => {
  const body = JSON.parse(sessionCreateBody('profile-123'));
  assert.deepEqual(body.profile, { id: 'profile-123', persistChanges: true });
  assert.deepEqual(body.screen, { width: 1280, height: 800 });
  assert.equal(body.timeoutMinutes, 20);
  assert.equal(body.adblock, true);
});
