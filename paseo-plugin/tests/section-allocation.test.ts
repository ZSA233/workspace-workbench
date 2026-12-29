import test from "node:test";
import assert from "node:assert/strict";
import { allocateSections, gitBodyPadding, sectionGaps } from "../client/section-allocation.ts";
test("sections fit the panel or bound each viewport when the body itself must scroll", () => {
  for (const height of [200, 420, 720, 1100]) for (let mask = 0; mask < 8; mask++) {
    const layout = { repositories: { collapsed: Boolean(mask & 1), height: 600 }, graph: { collapsed: Boolean(mask & 2), height: 600 }, changes: { collapsed: Boolean(mask & 4), height: null } };
    const result = allocateSections(height, layout);
    if (!result.outerScroll) assert.ok(Object.values(result.sizes).reduce((a, b) => a + b, 0) <= Math.max(0, height - 132) + 0.01);
    else assert.ok(Object.values(result.sizes).every(size => size <= 72));
    for (const id of ["repositories", "graph", "changes"] as const) if (layout[id].collapsed) assert.equal(result.sizes[id], 0);
  }
});
test("a folded changes header keeps its measured space and the last open section has no drag handle", () => {
  const layout = {
    repositories: { collapsed: false, height: null },
    graph: { collapsed: false, height: null },
    changes: { collapsed: false, height: null },
  };
  const content = { repositories: 48, graph: 1800 };
  const fixed = 161 + gitBodyPadding.paddingTop + gitBodyPadding.paddingBottom;
  const expanded = allocateSections(631, layout, fixed + sectionGaps(layout), content);
  assert.deepEqual(expanded.sizes, { repositories: 72, graph: 243, changes: 120 });
  assert.ok(expanded.resizeLimits.graph > expanded.sizes.graph);
  const manual = allocateSections(631, { ...layout, graph: { collapsed: false, height: 280 } }, 197, content);
  assert.equal(manual.sizes.graph, 280);
  layout.changes.collapsed = true;
  const folded = allocateSections(631, layout, fixed + sectionGaps(layout), content);
  assert.deepEqual(folded.sizes, { repositories: 72, graph: 367, changes: 0 });
  assert.equal(folded.resizeLimits.graph, 0);
  assert.ok(folded.resizeLimits.repositories > 0);
  layout.graph.collapsed = true;
  assert.equal(allocateSections(631, layout, 187, content).resizeLimits.repositories, 0);
});

test("a compact phone fits one full row per section before needing outer scroll", () => {
  const layout = {
    repositories: { collapsed: false, height: 600 },
    graph: { collapsed: false, height: 600 },
    changes: { collapsed: false, height: null },
  };
  const compact = allocateSections(311, layout, 197, { graph: 8000 });
  assert.equal(compact.outerScroll, false);
  assert.deepEqual(compact.sizes, { repositories: 38, graph: 38, changes: 38 });
  assert.deepEqual(compact.resizeLimits, { repositories: 0, graph: 0, changes: 0 });
  assert.equal(allocateSections(310, layout, 197).outerScroll, true);
  layout.changes.collapsed = true;
  assert.equal(allocateSections(310, layout, 191).outerScroll, false);
});
test("dragging a separator preserves its requested height and reallocates lower sections", () => {
  const layout = { repositories: { collapsed: false, height: 180 }, graph: { collapsed: false, height: 280 }, changes: { collapsed: false, height: null } };
  const before = allocateSections(720, layout);
  const after = allocateSections(720, { ...layout, repositories: { collapsed: false, height: 240 } });
  assert.equal(after.sizes.repositories - before.sizes.repositories, 60);
  assert.ok(after.sizes.changes < before.sizes.changes);
});
