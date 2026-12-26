import assert from 'node:assert/strict';
import { test } from 'node:test';
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { nativeHtmlFiles } from '../server/html-preview.ts';
import { nativeDocuments } from '../server/native-document.ts';
import { nativeDocumentInput } from '../shared/native-document.ts';
import { buildHtml } from '../server/backend/html-preview-builder.ts';

test('external session previews are restricted to an explicitly opened regular file', async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'wb-external-')));
  const workspaceDirectory = join(temp, 'workspace'), downloads = join(temp, 'Downloads');
  const host: any = {run: (fn: any) => fn({workspaces: {ref: () => ({refresh: async () => ({workspaceDirectory})})}})};
  const reader = nativeDocuments(host, null);
  const call = (path: string, request?: object): Promise<any> =>
    reader.handle(nativeDocumentInput.parse({workspaceId: 'chat', path, request}));
  const old = process.env.WORKBENCH_PREVIEW_DIRECTORIES, home = process.env.HOME;
  try {
    await mkdir(workspaceDirectory);
    await mkdir(downloads);
    const folder = join(downloads, 'review');
    await mkdir(folder);
    const page = join(folder, 'example.html'), markdown = join(folder, 'note.md');
    await writeFile(page, '<script>window.ok=1</script><script src="another.js"></script><img src="pic.png">');
    await writeFile(markdown, '# Review');
    await writeFile(join(folder, 'another.js'), 'window.forbidden=1');
    await writeFile(join(folder, 'pic.png'), 'sibling');
    process.env.WORKBENCH_PREVIEW_DIRECTORIES = '';
    await assert.rejects(call(page), {code:'path_outside_root'});
    if (process.platform !== 'win32') {
      process.env.HOME = temp;
      assert.equal((await call(page)).external, true);
      if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    }
    process.env.WORKBENCH_PREVIEW_DIRECTORIES = downloads;
    const file = await nativeHtmlFiles(host, 'chat', page);
    assert.equal(file.files.image,undefined,'an external preview cannot request even a valid sibling image at runtime');
    const result = await buildHtml(file.files, file.path, new AbortController().signal);
    assert.equal(result.warnings.length, 2);
    assert.match(result.bytes.toString(), /window.ok/);
    await assert.rejects(file.files.stat('pic.png'), {code:'path_protected'});
    const selection = await call(markdown);
    const scope = {workspaceId:'chat', instance:selection.instance, path:selection.path};
    assert.equal(selection.external,true);
    await call(markdown,{...scope,action:'document'});
    await assert.rejects(call(markdown,{...scope,action:'document-asset',path:'pic.png'}),{code:'path_protected'});
    await assert.rejects(call(page,{...scope,action:'document',path:'example.html'}),{code:'workspace_instance_changed'});
    await symlink(page, join(folder,'alias.html'));
    await symlink(folder, join(downloads,'alias'));
    await link(markdown, join(folder,'hard.md'));
    for (const name of ['alias.html','hard.md','.hidden.md','another.js','credentials.txt']) {
      await assert.rejects(call(join(folder,name)),{code:'path_outside_root'});
    }
    for (const path of [join(downloads,'alias','example.html'), downloads+'-other/file.pdf',
        '../Downloads/review/example.html', folder+'/../review/example.html',join(downloads,'.git','note.md')]) {
      await assert.rejects(call(path),{code:'path_outside_root'});
    }
    delete process.env.WORKBENCH_PREVIEW_DIRECTORIES;
    await assert.rejects(call(page),{code:'path_outside_root'});
  } finally {
    if (old === undefined) delete process.env.WORKBENCH_PREVIEW_DIRECTORIES; else process.env.WORKBENCH_PREVIEW_DIRECTORIES = old;
    if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    reader.close();
    await rm(temp,{recursive:true,force:true});
  }
});
