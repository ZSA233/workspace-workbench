// Evaluate only changed lines. Old feature descriptions must not make a
// clarification look like another implementation request.
const change =
  /新增|增加|改为|改成|改用|调整|删除|移除|取消|支持|实现|修复|改动|修改|变更|需(?:要|求)|必须|应当|字段|筛选|导出|校验|逻辑|限制|功能|\b(?:add|change|remove|require|implement|fix)\b/i;
const info =
  /无需(?:改|开发|调整|实现)|不(?:用|需要)(?:改|开发|调整|实现)|不影响(?:功能|逻辑)|(?:仅|只)(?:补充|更新|修改|更正)?(?:说明|截图|附件|文档|图片|备注|格式|错别字|解释|澄清)|^更正错别字|^说明[:：]|^澄清[:：]|no (?:code )?changes? (?:needed|required)/i;

export function implementationChanged(oldText: string, nextText: string) {
  if (oldText === nextText) return false;
  const normalize = (s: string) =>
    s
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const before = new Set(oldText.split('\n').map(normalize));
  const delta = nextText.startsWith(oldText) ? nextText.slice(oldText.length) : nextText;
  const added = delta
    .split('\n')
    .map(normalize)
    .filter((line) => line && !before.has(line))
    .join(' ');
  return change.test(added) && !info.test(added);
}

export function suggestedReopen(status: string, statuses: readonly string[], changed: boolean) {
  return changed && (status === '待测试' || status === '待上线' || status === '已上线') && statuses.includes('待处理');
}
