import assert from 'node:assert/strict';
import { join } from 'node:path';

/** The Git fixture has 80 nested files. Keep the entire Workbench panel,
 * including the workspace header and transfer queue, in the measured area. */
export async function verifyTouchFileLayout(page, output, report, check) {
  const panel = page.getByTestId('workbench-project-panel').filter({ visible: true }).last();
  const tree = panel.getByTestId('workbench-files-tree');
  const toolbar = panel.getByTestId('workbench-files-toolbar');
  const src = tree.locator('[data-file-path="one/src"]');
  if (await src.getByRole('button').getAttribute('aria-expanded') !== 'true') await src.tap();
  await tree.locator('[data-file-path="one/src/changed.ts"]').waitFor();
  report.fileLayout = [];
  for (const [width, height, minimum] of [[380, 764, 16], [320, 640, 12], [280, 445, 6]]) {
    await panel.evaluate((el, [w, h]) => {
      Object.assign(el.style, { width: w + 'px', maxWidth: w + 'px', height: h + 'px', maxHeight: h + 'px', flex: 'none' });
    }, [width, height]);
    await tree.evaluate(el => { el.scrollTop = 0; });
    await toolbar.getByRole('button', { name: 'Upload folder', exact: true }).waitFor({ state: width < 320 ? 'hidden' : 'visible' });
    const view = await panel.evaluate(async el => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const bounds = node => node.getBoundingClientRect();
      const find = id => el.querySelector('[data-testid="' + id + '"]');
      const bar = find('workbench-files-toolbar');
      const rows = find('workbench-files-tree');
      const footer = bounds(find('files-status-bar'));
      const actions = [...bar.querySelectorAll('button, [role="button"]')].map(bounds);
      const { top, bottom } = bounds(rows);
      return {
        width: el.clientWidth, height: el.clientHeight, toolbar: bounds(bar).height,
        fullRows: [...rows.querySelectorAll('[data-file-path]')].map(bounds)
          .filter(r => r.top >= top && r.bottom <= bottom && r.height === 30).length,
        toolbarFits: bar.scrollWidth <= bar.clientWidth && actions.every(r => r.width >= 44 && r.height >= 44),
        footerFits: bottom <= footer.top && footer.bottom <= bounds(el.querySelector('[aria-label="Transfers"]')).top,
        nameAndDetails: bounds(find('workspace-selector-name')).bottom < bounds(find('workspace-selector-subtitle')).top,
      };
    });
    report.fileLayout.push(view);
    assert.equal(view.width, width);
    assert.equal(view.height, height);
    assert.ok(view.fullRows >= minimum && view.toolbar <= 95, JSON.stringify(view));
    assert.ok(view.toolbarFits && view.footerFits && view.nameAndDetails, JSON.stringify(view));
    if (width === 380) {
      await panel.screenshot({ path: join(output, 'files-touch-layout.png') });
      report.screenshots.push('files-touch-layout.png');
    }
  }
  await toolbar.getByRole('button', { name: 'More file actions' }).tap();
  await page.getByTestId('files-menu-selection').waitFor();
  await page.getByRole('button', { name: 'Upload folder', exact: true }).waitFor();
  check('touch density retains 16 full rows at 380px, full-size actions, both header lines and reachable overflow commands');
}
