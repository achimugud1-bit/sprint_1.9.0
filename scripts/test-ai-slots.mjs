// Offline tests for Phase 5 AI key slots: migration decision, primary slot choice, and the
// rule that the browser never keeps or calls with a Groq key itself.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { hasGroqSlot, planLegacyGroqMigration, primaryGroqSlot } from '../src/lib/aiSlots.ts';

const empty = (slot) => ({ slot, configured: false, provider: null, model: null, keyMasked: null, updatedAt: null });
const groq = (slot, model = 'openai/gpt-oss-120b') => ({ slot, configured: true, provider: 'groq', model, keyMasked: '••••1234', updatedAt: null });
const fourEmpty = () => [1, 2, 3, 4].map(empty);

test('no legacy key means nothing to migrate', () => {
  assert.deepEqual(planLegacyGroqMigration('   ', fourEmpty()), { action: 'none' });
});

test('a legacy key moves into the first free slot', () => {
  assert.deepEqual(planLegacyGroqMigration('gsk_x', fourEmpty()), { action: 'save', slot: 1 });
  assert.deepEqual(planLegacyGroqMigration('gsk_x', [groq(1), empty(2), empty(3), empty(4)]), { action: 'save', slot: 2 });
});

test('a legacy key is kept in the browser when every slot is full', () => {
  const full = [1, 2, 3, 4].map((slot) => groq(slot));
  assert.deepEqual(planLegacyGroqMigration('gsk_x', full), { action: 'keep' });
});

test('primary slot is the lowest-numbered configured Groq slot', () => {
  const slots = [empty(1), groq(3), groq(2), empty(4)];
  assert.equal(primaryGroqSlot(slots).slot, 2);
  assert.equal(primaryGroqSlot(fourEmpty()), undefined);
  assert.equal(hasGroqSlot(slots), true);
  assert.equal(hasGroqSlot(fourEmpty()), false);
  assert.equal(hasGroqSlot(null), false);
});

test('the browser no longer stores, reads or calls Groq with a key', () => {
  const groq = readFileSync(new URL('../src/lib/groq.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(groq, /localStorage/, 'groq.ts must not touch localStorage');
  assert.doesNotMatch(groq, /getGroqKey|saveGroqKey|clearGroqKey/, 'the browser key helpers are removed');
  assert.match(groq, /route\.url/, 'chat goes to the route the server provides');
  for (const file of ['../src/screens/Settings.tsx', '../src/screens/AiChat.tsx', '../src/store/useStore.ts', '../src/components/AiKeySlots.tsx']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /sc\.groq\.key|getGroqKey|saveGroqKey/, `${file} must not use the old key storage`);
  }
});

test('the legacy browser key is removed only after the server confirms it', () => {
  const source = readFileSync(new URL('../src/lib/aiSlots.ts', import.meta.url), 'utf8');
  const confirm = source.indexOf('confirmed.keyMasked');
  const clear = source.indexOf('clearLegacyKey();\n      return');
  assert.ok(confirm > 0 && clear > confirm, 'confirmation must come before the browser copy is cleared');
});

test('the Groq chat path reaches the browser service, not Groq directly', () => {
  const source = readFileSync(new URL('../src/lib/aiSlots.ts', import.meta.url), 'utf8');
  assert.match(source, /\/api\/ai\/groq\/chat\?slot=/);
  assert.doesNotMatch(source, /api\.groq\.com/);
});
