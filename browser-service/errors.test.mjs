import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatPlaywrightError, stripAnsiCodes } from './errors.mjs';

test('stripAnsiCodes removes ANSI escape sequences and corrupted color codes without harming normal brackets', () => {
  const raw = 'locator.click: Timeout 8000ms exceeded. Call log: \u001b[2m - waiting for element \u001b[22m [1] [DONE] [redacted] \uFFFD[2m\uFFFD[22m';
  const cleaned = stripAnsiCodes(raw);
  assert.doesNotMatch(cleaned, /\u001b|\uFFFD|\[2m|\[22m/);
  assert.match(cleaned, /\[1\] \[DONE\] \[redacted\]/);
});

test('formatPlaywrightError turns raw Playwright ANSI Call logs into plain-English messages', () => {
  const hiddenClick = 'locator.click: Timeout 8000ms exceeded. Call log: \u001b[2m - waiting for locator(\'a,button\').nth(6)\u001b[22m \u001b[2m  - element is not visible\u001b[22m';
  const msg = formatPlaywrightError('click', new Error(hiddenClick));
  assert.equal(msg, 'Click timed out (8s) — that control is hidden or not clickable yet. Inspect the page again, or try clicking its visible text.');
  assert.doesNotMatch(msg, /\u001b|Call log:|locator\(/);

  const overlayClick = 'locator.click: Timeout 8000ms exceeded. Call log: \u001b[2m  - <div id="onboarding"></div> intercepts pointer events\u001b[22m';
  assert.equal(
    formatPlaywrightError('click', new Error(overlayClick)),
    'Click blocked — covered by another popup or overlay. Dismiss any popup or dialog first, then inspect the page again.',
  );

  const fillTimeout = 'locator.fill: Timeout 8000ms exceeded. Call log: \u001b[2m  - element is not visible\u001b[22m';
  assert.doesNotMatch(msg, /overlay|popup/i);
  assert.equal(
    formatPlaywrightError('type', new Error(fillTimeout)),
    'Typing timed out (8s) — that field is hidden or not visible. Inspect the page again.',
  );

  const navTimeout = 'page.goto: Timeout 25000ms exceeded.';
  assert.equal(formatPlaywrightError('navigate', new Error(navTimeout)), 'Opening page timed out (25s) — the site took too long to respond.');
});
