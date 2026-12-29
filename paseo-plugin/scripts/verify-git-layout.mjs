import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function seedLargeChangeList(repo, git) {
  await mkdir(join(repo, 'history'));
  for (let i = 0; i < 240; i++) {
    await writeFile(join(repo, 'history', String(i).padStart(3, '0') + '.md'), 'sample\n');
  }
  git('add', 'history');
  git('commit', '-qm', 'Long file list');
}

// Run before switching the mobile panel to Files. Re-entering Git used to
// mask the missing measurement on a cold mount.
export async function verifyTouchGitLayout(page, output, report, check) {
  const panel = page.getByTestId('workbench-project-panel').filter({ visible: true }).last();
  const graph = panel.getByTestId('workbench-graph-content');
  const fixture = graph.getByText('Git decoration fixture', { exact: true });
  const changes = panel.getByTestId('workbench-section-changes');
  const toggle = panel.getByRole('button', { name: /^Selected commit/ });
  const summary = panel.getByTestId('workbench-change-summary');
  const original = await panel.getAttribute('style');
  const size = async (width, height) => panel.evaluate((el, [w, h]) => {
    Object.assign(el.style, { width: w + 'px', maxWidth: w + 'px', height: h + 'px', maxHeight: h + 'px', flex: 'none' });
  }, [width, height]);

  await size(380, 764);
  await fixture.tap();
  await changes.getByText('settings.toml', { exact: true }).waitFor();
  await toggle.tap();
  await summary.waitFor();
  assert.match(await summary.innerText(), /8 file/);
  assert.match(await summary.innerText(), /\+9/);
  report.gitLayout = [];
  for (const [width, height] of [[380, 764], [280, 445]]) {
    await size(width, height);
    // A locator can be present below the footer. Check before the next
    // Playwright action, which would otherwise scroll it into view.
    const measured = await toggle.evaluate(async el => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const root = el.closest('[data-testid="workbench-project-panel"]');
      const r = el.getBoundingClientRect();
      const queue = root.querySelector('[aria-label="Transfers"]').getBoundingClientRect();
      return {
        width: root.clientWidth, height: root.clientHeight,
        clearance: queue.top - r.bottom,
        hit: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
      };
    });
    report.gitLayout.push(measured);
    assert.equal(measured.width, width);
    assert.equal(measured.height, height);
    assert.ok(measured.clearance >= 0 && measured.hit, JSON.stringify(measured));
    if (width === 380) {
      await panel.screenshot({ path: join(output, 'git-folded.png') });
      report.screenshots.push('git-folded.png');
    }
  }
  await summary.tap();
  await changes.getByText('settings.toml', { exact: true }).waitFor();
  await toggle.tap();
  await fixture.tap();
  await changes.getByText('settings.toml', { exact: true }).waitFor();
  await toggle.tap();
  await graph.getByText('main side', { exact: true }).tap();
  await changes.getByText('conflicts/merge.ts', { exact: true }).waitFor();
  assert.equal(await changes.getByText('settings.toml', { exact: true }).count(), 0);
  check('a folded change summary stays above Transfers and reopens on a tap or explicit commit selection');

  // Keep the outer scroller mounted across both resizes. A boolean
  // transition into scroll mode alone does not cover the second resize.
  for (const [width, height] of [[320, 385], [280, 360]]) {
    await size(width, height);
    const visible = await panel.evaluate(async root => {
      for (let i = 0; i < 30; i++) {
        await new Promise(done => requestAnimationFrame(done));
        const list = root.querySelector('[data-testid="workbench-section-changes"]')?.getBoundingClientRect();
        const queue = root.querySelector('[aria-label="Transfers"]').getBoundingClientRect();
        if (list && list.height >= 30 && list.bottom <= queue.top) return true;
      }
      return false;
    });
    assert.ok(visible, `first file clipped at ${width} × ${height}`);
  }
  check('consecutive short resizes keep the selected commit file above Transfers');

  await size(380, 764);
  await graph.getByText('Long file list', { exact: true }).tap();
  await changes.getByRole('button', { name: 'history/000.md' }).waitFor();
  await changes.evaluate(el => { el.scrollTop = 4500; });
  const anchor = changes.getByRole('button', { name: 'history/150.md', exact: true });
  await anchor.waitFor();
  await toggle.tap();
  await summary.tap();
  await anchor.waitFor();
  assert.ok(await anchor.evaluate(el => {
    const list = el.closest('[data-testid="workbench-section-changes"]');
    return list.scrollTop === 4500 && Math.abs(el.getBoundingClientRect().top - list.getBoundingClientRect().top) < 1;
  }), 'the rendered window and scroll position must be restored together');
  await graph.getByText('main side', { exact: true }).tap();
  await changes.getByText('conflicts/merge.ts', { exact: true }).waitFor();
  assert.equal(await changes.evaluate(el => el.scrollTop), 0);
  check('a folded virtual list restores its first visible file and a new commit starts at the top');
  await panel.evaluate((el, style) => el.setAttribute('style', style || ''), original);
}
