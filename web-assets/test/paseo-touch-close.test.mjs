import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const recipe = new URL("../recipes/paseo/", import.meta.url);
const script = "web/integrate-touch-close.mjs";
const fixture = `
function TabChip({ isWeb, isActive, allowCloseButton, presentation, revealsWithoutHover }) {
  const showCloseButton = allowCloseButton && presentation.showCloseButton;
  const reserveCloseButtonSpace = showCloseButton && revealsWithoutHover;
  const handleCloseButtonPress = () => onClose(tab.tabId);
  const style = useCallback(() => [
    reserveCloseButtonSpace && styles.tabWithReservedCloseButton,
    isWeb && isDragging, isActive && isFocused
  ], [reserveCloseButtonSpace]);
  return <View style={[reserveCloseButtonSpace && styles.tabTrailingOverlayReserved]}>
    <Pressable {...CLOSE_BUTTON_DRAG_BLOCKERS} onPress={handleCloseButtonPress}
      disabled={isClosingTab} style={styles.tabCloseButton}>x</Pressable>
  </View>;
}
const slot = <TabSlot allowCloseButton={layout.closeButtonPolicy === "all"} />;
`;

test("compact Web exposes only the selected closable chip and preserves other policies", async t => {
  const spec = JSON.parse(await readFile(new URL("recipe.json", recipe), "utf8"));
  assert.equal(spec.source_transforms.filter(s => s === script).length, 1);
  const root = await mkdtemp(join(tmpdir(), "tab-close-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "packages/app/src/screens/workspace/tabs");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "tab-strip.tsx");
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL(script, recipe)), root], { encoding: "utf8" });
  await writeFile(file, fixture);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const source = await readFile(file, "utf8");
  const policy = source.slice(0, source.indexOf("const reserveCloseButtonSpace"));
  const show = Function(policy + "return showCloseButton; } return TabChip;")();
  for (let mask = 0; mask < 32; mask++) {
    const [isWeb, isActive, allowCloseButton, closable, revealsWithoutHover] = [1, 2, 4, 8, 16].map(bit => !!(bit & mask));
    assert.equal(show({ isWeb, isActive, allowCloseButton, presentation: { showCloseButton: closable }, revealsWithoutHover }),
      closable && (allowCloseButton || (isWeb && isActive && revealsWithoutHover)));
  }
  for (const changed of [fixture.replace("tab.tabId", "otherId"), fixture + fixture, fixture.replace("CLOSE_BUTTON_DRAG_BLOCKERS", "props")]) {
    await writeFile(file, changed);
    assert.equal(run().status, 78);
    assert.equal(await readFile(file, "utf8"), changed);
  }
});

test("a hidden Web strip reveals once, cleans up on replacement and leaves visible strips alone", async t => {
  const root = await mkdtemp(join(tmpdir(), "tabs-reveal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "packages/app/src/screens/workspace");
  await mkdir(join(dir, "tabs"), { recursive: true });
  await writeFile(join(dir, "tabs/tab-strip.tsx"), fixture);
  const file = join(dir, "workspace-tabs-scroll.web.ts");
  const source = `function useWorkspaceTabsScroll(enabled, activeTabKey) {
    useLayoutEffect(() => {
      if (!(strip instanceof HTMLElement)) return;
      const tab = strip.querySelector('[aria-selected="true"]');
      const delta = getRevealScrollDelta(tab, strip.clientWidth);
      if (delta !== null) strip.scrollLeft += delta;
    }, [enabled, activeTabKey]);
  }`;
  await writeFile(file, source);
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL("web/integrate-tab-reveal.mjs", recipe)), root]);
  assert.equal(run().status, 0);
  let resize, cleanup;
  class Observer {
    constructor(callback) { resize = callback; }
    observe(node) { assert.equal(node, strip); }
    disconnect() { resize = null; }
  }
  const strip = Object.assign(new EventTarget(), { clientWidth: 0, scrollLeft: 0, querySelector: () => ({}) });
  let frame;
  const schedule = callback => { frame = callback; return 1; };
  const cancel = () => { frame = null; };
  const mount = Function("strip", "HTMLElement", "ResizeObserver", "useLayoutEffect", "getRevealScrollDelta",
    "requestAnimationFrame", "cancelAnimationFrame",
    (await readFile(file, "utf8")) + "; return useWorkspaceTabsScroll;")(
    strip, Object, Observer, effect => { cleanup = effect(); }, (_, width) => width ? 126 : null, schedule, cancel);
  mount(true, "first");
  resize();
  assert.equal(strip.scrollLeft, 0);
  cleanup();
  assert.equal(resize, null);
  for (const type of ["wheel", "pointerdown"]) {
    mount(true, type);
    strip.clientWidth = 270;
    resize();
    frame();
    strip.dispatchEvent(new Event(type));
    assert.equal(frame, null);
    assert.equal(strip.scrollLeft, 0);
    cleanup();
    strip.clientWidth = 0;
  }
  mount(true, "second");
  strip.clientWidth = 270;
  resize();
  frame();
  frame();
  assert.equal(strip.scrollLeft, 142);
  assert.equal(resize, null);
  cleanup();
  strip.scrollLeft = 0;
  mount(true, "visible");
  assert.equal(strip.scrollLeft, 126);
  assert.equal(resize, null);
  assert.equal(run().status, 78);
});
