/** Run with WORKBENCH_LIVE_HOST_READS=1 node paseo-plugin/scripts/verify-live.mjs. */
import assert from 'node:assert/strict';
import {dirname, join} from 'node:path';
import {chromium} from 'playwright';
import {createPaseoApi} from '@getpaseo/client';
import {openIsolatedWorkbench} from './ui-project-selection.mjs';

export async function verifyOfflineReads({client, rpc, config, git, port}) {
  const project = dirname(config);
  assert.match(project, /^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
  const title = 'Offline signal test';
  const agent = await client.createAgent({
    config: {provider: 'codex', cwd: project, modeId: 'auto'},
    title, initialPrompt: 'Discuss only the isolated fixture.',
  });
  assert.ok(agent.workspaceId);
  await createPaseoApi(client).workspaces.ref(agent.workspaceId).setTitle(title);
  const name = 'offline-read-fixture';
  const created = await rpc(config, 'workspace.create', {
    name, repositories: ['one', 'two', 'three'], contextAgentId: agent.id,
  });
  assert.ok(created.ok, created.error?.message);
  const second = join(created.result.treePath, 'two');
  git(second, ['commit', '--allow-empty', '-qm', 'unique second repository commit']);
  const head = git(second, ['rev-parse', 'HEAD']);

  const browser = await chromium.launch({headless: true, executablePath: process.env.CHROME_EXECUTABLE});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await openIsolatedWorkbench(page, 'http://127.0.0.1:' + port, 'a');
    await page.getByText(title, {exact: true}).filter({visible: true}).first().click();
    await page.getByRole('button', {name: /^(Workbench|Open Workspace Workbench)$/})
      .filter({visible: true}).first().click();
    const panel = page.getByTestId('workbench-project-panel').filter({visible: true}).last();
    await panel.getByTestId('workbench-graph-content').waitFor();
    // Keep the socket live. The false offline signal must not stall new query keys.
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await panel.getByRole('tab', {name: /^(会话|Session)$/}).click();
    await panel.getByTestId('session-workspace-' + name).click();
    await panel.getByText('two', {exact: true}).filter({visible: true}).first().click();
    const commit = panel.getByTestId('workbench-commit-' + head);
    await commit.waitFor();
    git(second, ['commit', '--allow-empty', '-qm', 'new commit during offline signal']);
    const updated = panel.getByTestId('workbench-commit-' + git(second, ['rev-parse', 'HEAD']));
    await panel.getByTestId('workbench-refresh').click();
    await updated.waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await panel.getByRole('tab', {name: /^(会话|Session)$/}).click();
    await panel.getByTestId('session-workspace-' + name).waitFor();
    await panel.getByRole('tab', {name: 'Git', exact: true}).click();
    await updated.waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
