import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, toApiError, errorBody, ERROR_CODES } from '../../src/http/errors.mjs';

test('ApiError uses the mapped status and retryable flag for its code', () => {
  const e = new ApiError('SESSION_NOT_FOUND', 'Session not found');
  assert.equal(e.status, 404);
  assert.equal(e.retryable, false);
  assert.equal(new ApiError('UPSTREAM_TIMEOUT', 'x').status, 504);
  assert.equal(new ApiError('UPSTREAM_TIMEOUT', 'x').retryable, true);
});

test('ApiError rejects unknown codes', () => {
  assert.throws(() => new ApiError('MADE_UP', 'x'), /Unknown error code/);
});

test('unknown errors become INTERNAL_ERROR 500, never 400, and leak no message', () => {
  const mapped = toApiError(new Error('db password is hunter2'));
  assert.equal(mapped.code, 'INTERNAL_ERROR');
  assert.equal(mapped.status, 500);
  assert.equal(mapped.message.includes('hunter2'), false);
});

test('errorBody keeps error as a string and adds stable fields', () => {
  const body = errorBody(new ApiError('PROJECT_NOT_SUPPORTED', 'Project not supported'), 'req-1');
  assert.deepEqual(body, {
    error: 'Project not supported',
    code: 'PROJECT_NOT_SUPPORTED',
    retryable: false,
    requestId: 'req-1',
  });
  assert.equal(typeof body.error, 'string');
});

test('contract project-mismatch and origin 403s use distinct codes', () => {
  assert.equal(ERROR_CODES.PROJECT_NOT_SUPPORTED.status, 403);
  assert.equal(ERROR_CODES.ORIGIN_NOT_ALLOWED.status, 403);
  assert.notEqual('PROJECT_NOT_SUPPORTED', 'ORIGIN_NOT_ALLOWED');
});

test('every code in the contract table is defined', () => {
  for (const c of ['INVALID_REQUEST','AUTH_REQUIRED','ORIGIN_NOT_ALLOWED','PROJECT_NOT_SUPPORTED','SESSION_NOT_FOUND',
    'SESSION_STATE_CONFLICT','TRANSFER_TOO_LARGE','ACTION_BLOCKED','ACTION_REQUIRES_APPROVAL','RATE_LIMITED',
    'UPSTREAM_UNAVAILABLE','UPSTREAM_TIMEOUT','SERVICE_MISCONFIGURED','SERVICE_UNAVAILABLE']) {
    assert.ok(ERROR_CODES[c], c);
  }
});
