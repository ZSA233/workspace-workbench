import test from 'node:test';
import assert from 'node:assert/strict';
import { filePathTarget } from '../client/file-paths.ts';

test('copy paths include the full nested path from the actual file-browser root', () => {
  assert.deepEqual(filePathTarget('资料/翻译 文档.md', '/project/.workspace-workbench/worktrees/task/'), {
    relative: '资料/翻译 文档.md', absolute: '/project/.workspace-workbench/worktrees/task/资料/翻译 文档.md',
  });
  assert.deepEqual(filePathTarget('', '/'), { relative: '.', absolute: '/' });
  assert.deepEqual(filePathTarget('doc.md', ''), { relative: 'doc.md' });
  assert.equal(filePathTarget('doc.md', '/project/backslash\\').absolute, '/project/backslash\\/doc.md');
});

test('copy paths use Windows drive and network roots without changing the relative tree path', () => {
  assert.deepEqual(filePathTarget('docs/report.md', 'C:\\Work\\'), { relative: 'docs/report.md', absolute: 'C:\\Work\\docs\\report.md' });
  assert.deepEqual(filePathTarget('docs/report.md', '\\\\host\\share'), { relative: 'docs/report.md', absolute: '\\\\host\\share\\docs\\report.md' });
  assert.deepEqual(filePathTarget('docs/report.md', 'C:/Work'), { relative: 'docs/report.md', absolute: 'C:/Work/docs/report.md' });
});

test('absolute native file paths only get a relative counterpart inside the current session directory', () => {
  assert.deepEqual(filePathTarget('/project/docs/report.md', '/project'), { relative: 'docs/report.md', absolute: '/project/docs/report.md' });
  assert.deepEqual(filePathTarget('/project-other/report.md', '/project'), { absolute: '/project-other/report.md' });
  assert.deepEqual(filePathTarget('C:\\Work\\docs\\report.md', 'c:\\work'), { relative: 'docs/report.md', absolute: 'C:\\Work\\docs\\report.md' });
});
