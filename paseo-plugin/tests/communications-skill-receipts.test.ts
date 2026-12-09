import assert from 'node:assert/strict';
import test from 'node:test';
import { invocation, invokeInput, receiptInput, settlesWrite } from '../server/workspace-skills/communications-bridge.ts';

const completed = { requestId: 'write-1', state: 'complete', submissionState: 'submitted', execution: {} };

test('clean complete/submitted receipts settle writes with non-object JSON results', () => {
  for (const result of [[], ['written'], 'written', '', 0, false, null]) {
    assert.equal(settlesWrite({ ...completed, result }), true, JSON.stringify(result));
  }
  assert.equal(settlesWrite(completed), false);
});

test('receipt errors and object result errors still leave the write locked', () => {
  assert.equal(settlesWrite({ ...completed, error: 'failed', result: 'written' }), false);
  assert.equal(settlesWrite({ ...completed, awaitingReview: true, result: [] }), false);
  assert.equal(settlesWrite({ ...completed, result: { ok: true, error: 'failed' } }), false);
});


test('additive fields and omitted presentation metadata preserve bridge requests and receipts', () => {
  const request = { toolId: 'fixture.write', arguments: { value: 'written' }, requestId: 'write-1' };
  assert.deepEqual(invokeInput.parse({ ...request, binding: 'ignored', clientNote: true }), request);
  assert.deepEqual(receiptInput.parse({ requestId: request.requestId, consumerId: 'ignored' }), { requestId: request.requestId });
  assert.equal(invokeInput.safeParse({ ...request, arguments: [] }).success, false);
  const receipt = invocation.parse({ ...completed, execution: undefined, runId: null, result: ['written'], extra: true });
  assert.equal(settlesWrite(receipt), true);
  assert.equal(invocation.safeParse({ state: 'complete', result: ['written'] }).success, false);
});
