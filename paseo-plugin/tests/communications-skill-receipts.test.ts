import assert from 'node:assert/strict';
import test from 'node:test';
import { settlesWrite } from '../server/workspace-skills/communications-bridge.ts';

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
