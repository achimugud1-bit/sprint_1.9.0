import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stopProviderSession } from './stop-session.mjs';

const identity = { userId: 'user-a' };

test('provider stop proceeds when the pre-stop registry write fails', async () => {
  const events = [];
  const result = await stopProviderSession({ identity, sessionId: 's1',
    updateStatus: async (_i, _id, status) => { events.push('db:'+status); if(status==='stopping') throw Error('offline'); },
    stopProvider: async () => { events.push('provider:stop'); return true; },
  });
  assert.deepEqual(events, ['db:stopping', 'provider:stop', 'db:stopped']);
  assert.deepEqual(result, { stopped: true, registryUpdated: true });
});

test('confirmed provider stop remains successful when final stopped write fails', async () => {
  const statuses = [];
  const result = await stopProviderSession({ identity, sessionId: 's2',
    updateStatus: async (_i, _id, status) => { statuses.push(status); if(status==='stopped') throw Error('offline'); },
    stopProvider: async () => true,
  });
  assert.deepEqual(statuses, ['stopping', 'stopped']);
  assert.deepEqual(result, { stopped: true, registryUpdated: false });
});

test('provider stop failure records cleanup_failed and reports an unconfirmed stop', async () => {
  const statuses = [];
  const result = await stopProviderSession({ identity, sessionId: 's3',
    updateStatus: async (_i, _id, status) => statuses.push(status),
    stopProvider: async () => false,
  });
  assert.deepEqual(statuses, ['stopping', 'cleanup_failed']);
  assert.deepEqual(result, { stopped: false });
});

test('local browser connection closes before provider stop', async () => {
  const events = [];
  await stopProviderSession({ identity, sessionId: 's4',
    updateStatus: async () => {}, closeLocal: async () => events.push('close'),
    stopProvider: async () => { events.push('stop'); return true; },
  });
  assert.deepEqual(events, ['close', 'stop']);
});
