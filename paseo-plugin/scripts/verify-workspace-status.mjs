import assert from 'node:assert/strict';
import { join } from 'node:path';

/** Real Git responses, including a late first batch deliberately held until
 * the picker is looking at a different set. Called only by the isolated host. */
export async function verifyWorkspaceStatus({ page, project, output, report }) {
  assert.match(project, /^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
  const search = page.getByPlaceholder('Search workspaces…');
  const control = page.getByTestId('workspace-check-status');
  const filter = (name) => page.getByTestId('workspace-filter-' + name);
  const row = page.getByTestId('workspace-option-batch-target-b');
  const toggle = page.getByTestId('workbench-workspace-selector-toggle');
  await page.evaluate(
    (config) => {
      const send = WebSocket.prototype.send;
      const state = (window.pickerChecks = { calls: [], held: null, replies: 0 });
      WebSocket.prototype.send = function (data) {
        if (typeof data !== 'string' || !data.includes('workspace.git-status')) return send.call(this, data);
        const packet = JSON.parse(data),
          message = packet.type === 'session' ? packet.message : packet;
        if (
          message.type !== 'plugin.rpc.invoke.request' ||
          message.input?.method !== 'workspace.git-status' ||
          message.input?.projectConfig !== config
        )
          return send.call(this, data);
        state.calls.push(message.input.params.targets.map((item) => item.workspaceId));
        const receive = (event) => {
          if (typeof event.data !== 'string' || !event.data.includes(message.requestId)) return;
          state.replies++;
          this.removeEventListener('message', receive);
        };
        this.addEventListener('message', receive);
        if (state.calls.length === 1) state.held = () => send.call(this, data);
        else return send.call(this, data);
      };
      state.restore = () => {
        WebSocket.prototype.send = send;
        delete window.pickerChecks;
      };
    },
    join(project, 'project.json'),
  );

  const calls = () => page.evaluate(() => window.pickerChecks.calls);
  try {
    assert.match(await filter('dirty').innerText(), /^Changed/);
    await filter('dirty').click();
    await search.fill('batch-spare');
    await control.getByText('12', { exact: true }).waitFor();
    assert.deepEqual(await calls(), []);
    await control.click();
    await control.getByText('Stop', { exact: true }).waitFor();
    await page.waitForFunction(() => !!window.pickerChecks.held);
    await control.click();
    await search.fill('batch-target');
    await control.getByText('2', { exact: true }).waitFor();
    await control.click();
    await row.getByText('dirty', { exact: true }).waitFor({ timeout: 10000 });
    await page.evaluate(() => window.pickerChecks.held());
    await page.waitForFunction(() => window.pickerChecks.replies >= 2);
    await toggle.click();
    await toggle.click();
    await search.fill('batch-target');
    await row.getByText('dirty', { exact: true }).waitFor({ timeout: 5000 });
    const batches = await calls();
    assert.equal(batches.length, 2);
    assert.equal(batches[0].length, 6);
    assert.ok(batches[0].every((id) => id.startsWith('batch-spare-')));
    assert.deepEqual(batches[1].sort(), ['batch-target-a', 'batch-target-b']);
    report.checks.push(
      'explicit status checks stop after cancellation, ignore a late response and survive quick reopening without another read',
    );

    await filter('unpushed').click();
    await search.fill('batch-spare');
    await control.click();
    await page.getByText('12 without an upstream', { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await page.getByTestId('workspace-results-count').innerText(), '0/12');
    const checked = (await calls()).slice(2);
    assert.deepEqual(
      checked.map((row) => row.length),
      [6, 6],
    );
    assert.equal(new Set(checked.flat()).size, 12);
    assert.ok(checked.flat().every((id) => id.startsWith('batch-spare-')));
    await page
      .getByTestId('workbench-project-panel')
      .filter({ visible: true })
      .last()
      .screenshot({ path: join(output, 'scoped-git-status.png') });
    report.checks.push('two bounded batches inspect exactly twelve matching workspaces and keep absent upstreams distinct');
    await filter('all').click();
    await search.fill('');
  } finally {
    await page.evaluate(() => window.pickerChecks?.restore());
  }
}
