import test from 'node:test';
import assert from 'node:assert/strict';
import {
  implementationChanged,
  suggestedReopen,
} from '../client/extensions/project-communications/requirement-reopen.ts';

test('only new implementation details suggest reopening a pending test or release', () => {
  const prior = '新增导出字段';
  for (const next of [prior, '', '新增导出字段\n仅补充截图', prior + ' 无需开发', prior + '\n更正错别字：增加']) {
    assert.equal(implementationChanged(prior, next), false);
  }
  assert.equal(implementationChanged(prior, prior + '\n增加提现资料列'), true);
  const states = ['待处理', '进行中', '待测试', '待上线', '已上线'];
  assert.deepEqual(
    states.filter((status) => suggestedReopen(status, states, true)),
    ['待测试', '待上线', '已上线'],
  );
  assert.equal(suggestedReopen('待测试', ['新建'], true), false);
  assert.equal(suggestedReopen('待测试', states, false), false);
});
