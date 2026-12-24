import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkKeyPress, clampScroll, clampWait, matchControlText } from './controls.mjs';
import { formatPlaywrightError } from './errors.mjs';

const carrd = [
  { index: 0, tag: 'a', label: 'Try free for 7 days', role: 'link', inView: true },
  { index: 1, tag: 'h2', label: 'David Achimugu', role: 'heading', inView: true },
  { index: 2, tag: 'div', label: 'David Achimugu portfolio card', role: 'control', inView: false },
  { index: 3, tag: 'button', label: 'Okay, got it!', role: 'button', inView: true },
];

test('click_text prefers an exact visible label, then starts-with, then contains', () => {
  assert.equal(matchControlText(carrd, 'david achimugu').index, 1);
  assert.equal(matchControlText(carrd, 'Okay, got it!').index, 3);
  assert.equal(matchControlText(carrd, 'portfolio').index, 2);
  assert.equal(matchControlText(carrd, 'Nothing here'), null);
  assert.equal(matchControlText(carrd, '   '), null);
});

test('scroll and wait normalize to safe ranges', () => {
  assert.deepEqual(clampScroll({ direction: 'down' }), { direction: 'down', amount: 600 });
  assert.deepEqual(clampScroll({ direction: 'up', amount: 50 }), { direction: 'up', amount: 100 });
  assert.deepEqual(clampScroll({ direction: 'bottom', amount: 99999 }), { direction: 'bottom', amount: 3000 });
  assert.throws(() => clampScroll({ direction: 'sideways' }), /direction/);
  assert.equal(clampWait(undefined), 1000);
  assert.equal(clampWait(10), 500);
  assert.equal(clampWait(9000), 3000);
  assert.throws(() => clampWait(Number.NaN), /number/);
});

test('press_key allows navigation keys and blocks Enter that could submit', () => {
  assert.deepEqual(checkKeyPress('Escape', null), { allowed: true });
  assert.deepEqual(checkKeyPress('ArrowDown', { tag: 'div', inForm: false }), { allowed: true });
  assert.equal(checkKeyPress('Enter', { tag: 'input', inForm: true }).human, true);
  assert.equal(checkKeyPress('Enter', { tag: 'button', inForm: false }).allowed, false);
  assert.equal(checkKeyPress('Enter', { tag: 'div', inForm: false, label: 'Card number' }).human, true);
  const unknown = checkKeyPress('F12', null);
  assert.equal(unknown.allowed, false);
  assert.equal(unknown.human, false);
});

test('a hidden control is not reported as covered by an overlay', () => {
  const hidden = formatPlaywrightError('click', new Error('locator.click: Timeout 8000ms exceeded. element is not visible'));
  assert.doesNotMatch(hidden, /overlay|popup/i);
  const covered = formatPlaywrightError('click', new Error('<div>…</div> intercepts pointer events'));
  assert.match(covered, /covered by another popup or overlay/);
});
