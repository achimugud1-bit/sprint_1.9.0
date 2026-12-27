import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VIEWPORT_FALLBACK } from './controls.mjs';

test('screenshots fall back to the 1280 by 800 viewport when the page reports none', () => {
  assert.deepEqual(VIEWPORT_FALLBACK, { width: 1280, height: 800 });
});
