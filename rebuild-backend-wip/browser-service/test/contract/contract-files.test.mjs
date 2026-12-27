// The contract artifacts must match the code: error codes, and the route table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ERROR_CODES } from '../../src/http/errors.mjs';
import { BROWSER_ROUTES } from '../../src/app/routes.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const errorFile = JSON.parse(readFileSync(join(root, 'contracts', 'error-codes.json'), 'utf8'));
const openapi = JSON.parse(readFileSync(join(root, 'contracts', 'browser-api.openapi.json'), 'utf8'));

test('contracts/error-codes.json matches the implemented error codes exactly', () => {
  const fromFile = Object.fromEntries(errorFile.codes.map((c) => [c.code, { status: c.status, retryable: c.retryable }]));
  const fromCode = Object.fromEntries(Object.entries(ERROR_CODES).map(([k, v]) => [k, { status: v.status, retryable: v.retryable }]));
  assert.deepEqual(fromFile, fromCode);
});

test('every route in the OpenAPI document is implemented, and every implemented route is documented', () => {
  const documented = [];
  for (const [path, item] of Object.entries(openapi.paths)) {
    for (const method of Object.keys(item)) {
      if (method === 'parameters') continue;
      documented.push(`${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}`);
    }
  }
  const implemented = BROWSER_ROUTES.map((r) => `${r.method} ${r.pattern}`);
  // Health endpoints are handled before routing and are documented separately.
  const apiDocumented = documented.filter((d) => d.includes('/api/browser'));
  assert.deepEqual([...apiDocumented].sort(), [...implemented].sort());
});

test('the contract keeps the legacy string error field and the stable fields', () => {
  const err = openapi.components.schemas.Error;
  assert.deepEqual(err.required.sort(), ['code', 'error', 'requestId', 'retryable']);
  assert.equal(err.properties.error.type, 'string');
});

test('BrowserDownload in the OpenAPI file allows null size and tooLarge, as the list can return them when unmeasured', () => {
  const d = openapi.components.schemas.BrowserDownload;
  assert.deepEqual(d.properties.size.type, ['integer', 'null']);
  assert.deepEqual(d.properties.tooLarge.type, ['boolean', 'null']);
});
