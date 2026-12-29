import assert from 'node:assert/strict';

/** A settled screenshot misses the first frame. Sample the host's actual
 * text metrics from mount, including the return to an already mounted tab. */
export async function verifySessionTypography(page, nativeOpen, titles) {
  const metrics = [];
  const panel = page.getByTestId('workbench-project-panel').filter({visible:true}).last();
  for (const title of titles) {
    await page.evaluate(() => {
      const frames = new WeakMap();
      let timer;
      const sample = () => {
        for (const el of document.querySelectorAll('[data-testid="workbench-project-panel"]')) {
          if (!el.clientWidth) continue;
          const label = selector => [...(el.querySelector(selector)?.querySelectorAll('*') || [])]
            .find(node => !node.children.length && node.textContent.trim());
          const header = el.querySelector('[data-testid="workspace-selector-name"]');
          const subtitle = el.querySelector('[data-testid="workspace-selector-subtitle"]');
          const tab = label('[data-testid="workbench-tabs"] [role="tab"]');
          if (!header || !tab) continue;
          const selector = el.querySelector('[data-testid="workbench-workspace-header"]');
          if (!selector) continue;
          const second = subtitle?.getBoundingClientRect();
          const first = header.getBoundingClientRect();
          const size = [el.clientWidth, getComputedStyle(header).fontSize, getComputedStyle(tab).fontSize,
            selector.getBoundingClientRect().height, tab.getBoundingClientRect().top - el.getBoundingClientRect().top,
            subtitle && getComputedStyle(subtitle).fontSize, second ? second.top - first.bottom : null,
            second ? second.left - first.left : null];
          const values = frames.get(el) || [];
          values.push(size);
          frames.set(el, values);
        }
        timer = requestAnimationFrame(sample);
      };
      timer = requestAnimationFrame(sample);
      window.finishPanelMeasure = el => {
        cancelAnimationFrame(timer);
        delete window.finishPanelMeasure;
        return frames.get(el) || [];
      };
    });
    await nativeOpen(title);
    await panel.getByText('one',{exact:true}).filter({visible:true}).first().waitFor();
    const sizes = await panel.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return window.finishPanelMeasure(el);
    });
    assert.ok(sizes.length >= 2, 'panel must render across multiple frames');
    const last = sizes.at(-1);
    for (const frame of sizes) if (frame[0] === last[0]) {
      assert.deepEqual(frame, last, 'selector height, tab position and fonts must stay stable at the same panel width');
    }
    assert.equal(last[3], 47, 'reserve the original desktop height for both lines');
    assert.deepEqual(last.slice(5), ['11px', 2, 0], 'the subtitle must start just below and align with the name');
    metrics.push({width:last[0],header:last[1],tab:last[2],barHeight:last[3],subtitle:last[5],gap:last[6],frames:sizes.length});
  }
  return metrics;
}
