import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORKSPACE_FILE_LIMIT, workspaceFileError } from '../src/lib/workspaceFiles.ts';

test('the compatibility workspace module can be imported directly by Node', () => {
  assert.equal(WORKSPACE_FILE_LIMIT, 25 * 1024 * 1024);
  assert.equal(workspaceFileError({ name: 'notes.txt', type: 'text/plain', size: 1 }), null);
  assert.match(
    workspaceFileError({ name: 'large.pdf', type: 'application/pdf', size: WORKSPACE_FILE_LIMIT + 1 }) ?? '',
    /25 MB/,
  );
});
