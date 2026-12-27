import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("workbench tab track fills the panel instead of ending after the last tab", () => {
  const source = readFileSync(new URL("../client/components/ui.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('tabsScroll: { alignSelf: "stretch", backgroundColor: theme.colors.surface1'));
  assert.ok(source.includes('tabs: { flexDirection: "row", flexGrow: 0, flexShrink: 0'));
  assert.ok(!source.includes('tabs: { backgroundColor: theme.colors.surface1'));
});

import { tabLayout } from '../client/tab-layout.ts';

test('the available tabs and measured labels determine whether the whole row gets icons', () => {
  const zh = [19, 28, 28, 28, 28, 28, 70];
  const en = [20, 33, 51, 36, 43, 70, 87];
  for (const labels of [zh, zh.slice(1), en]) {
    for (let width = 350; width < 1020; width++) {
      const { showIcons, gap, pad } = tabLayout(width, labels, width < 480, width >= 910, false);
      const used = labels.reduce((n, size) => n + size + pad * 2 + (showIcons ? 23 : 0), 0)
        + (labels.length - 1) * gap + (width < 480 ? 14 : 20);
      if (showIcons) assert.ok(used <= width);
    }
  }
  assert.equal(tabLayout(540, zh, false, false, false).showIcons, true);
  assert.equal(tabLayout(450, zh.slice(1), true, false, false).showIcons, true);
  assert.equal(tabLayout(390, zh, true, false, false).showIcons, false);
  assert.equal(tabLayout(540, en, false, false, false).showIcons, false);
  assert.equal(tabLayout(640, en, false, false, false).showIcons, true);
  assert.equal(tabLayout(700, [0, 40], false, false, false).showIcons, false);
});
