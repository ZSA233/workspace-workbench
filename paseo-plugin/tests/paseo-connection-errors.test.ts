import test from 'node:test';
import assert from 'node:assert/strict';
import { isPaseoConnectionError, retryPaseoRead, paseoReadRetryDelay } from '../client/paseo-connection-errors.ts';
// Compare the actual installed SDK's close fallback, including code-only events.
const { describeTransportClose } = await import(new URL('./daemon-client-transport-utils.js',
  import.meta.resolve('@getpaseo/client/internal/daemon-client')).href);

test('read queries allow a bounded silent reconnect window', () => {
  for (const message of [
    'WebSocket not open (readyState=3)',
    'WebSocket is not open: readyState 0 (CONNECTING)',
    'Request failed: Transport not connected (status: reconnecting)',
    'Connection lost', 'Daemon client closed', 'Daemon client is closed', 'Timed out waiting for connection',
    'WebSocket closed while draining', 'Transport closed (code 1006)',
    describeTransportClose(undefined), describeTransportClose({ code: 1001 }),
  ]) {
    assert.equal(isPaseoConnectionError(new Error(message)), true, message);
    assert.equal(retryPaseoRead(0, new Error(message)), true, message);
    assert.equal(retryPaseoRead(3, new Error(message)), true, message);
    assert.equal(retryPaseoRead(4, new Error(message)), false, message);
    assert.equal(retryPaseoRead(8, new Error(message)), false, message);
  }
});
test('typed SDK connection failures survive an unrecognized close reason', () => {
  const error = Object.assign(new Error('peer reset'), { code: 'DAEMON_CONNECTION_LOST' });
  assert.equal(isPaseoConnectionError(error), true);
  assert.equal(isPaseoConnectionError({ code: error.code, message: error.message }), true);
  assert.equal(retryPaseoRead(0, error), true);
  assert.equal(retryPaseoRead(4, error), false);
});
test('read reconnect delays back off without an unbounded retry loop', () => {
  assert.deepEqual([0,1,2,3,4,5].map(paseoReadRetryDelay), [500,1000,2000,4000,4000,4000]);
});
test('archive authorization, scope and uncertain mutations are not connection retries', () => {
  for (const error of [
    undefined, '', 'service_http_401', 'service_http_403',
    'service_unavailable: upstream_timeout', 'topic_outside_project_scope',
    'project_connection_changed', 'topic_session_ambiguous',
    'workbench_request_uncertain_retry_same_identity:host_transport_lost',
  ]) {
    assert.equal(isPaseoConnectionError(error), false, String(error));
    assert.equal(retryPaseoRead(0, new Error(String(error))), false, String(error));
  }
});
