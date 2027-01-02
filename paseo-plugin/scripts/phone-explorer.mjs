import assert from "node:assert/strict";
import { devices } from "playwright";
import { forwardWithRpcFaults } from "./ui-rpc-fault-proxy.mjs";

// Only invoked by verify-workspace-routing-ui.mjs --phone in a fresh local home.
export async function verifyPhone(browser, url, directory) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const page = await browser.newPage({ ...devices["Pixel 7"], viewport: { width: 360, height: 764 }, locale: "en-US" });
  page.setDefaultTimeout(15000);
  const button = name => page.getByRole("button", { name, exact: true });
  const tabs = button("Workspace Workbench");
  const item = name => page.getByRole("menuitem", { name, exact: true });
  const open = async () => {
    await button("New tab").tap();
    await item("Workspace Workbench").tap();
  };
  const reuse = process.argv.includes("--reuse-home") || (process.argv.includes("--touch-close") && !process.argv.includes("--legacy-new"));
  // Only this browser context, on the throwaway loopback host. Restore two
  // independently identified tabs as saved by releases before home reuse.
  async function restorePair() {
    if (!reuse) return open();
    await tabs.first().waitFor();
    await page.waitForTimeout(500);
    const saved = await page.evaluate(() => {
      const key = "workspace-layout-state";
      const data = JSON.parse(localStorage.getItem(key) || "null");
      const panes = node => node.kind === "pane" ? [node.pane] : node.group.children.flatMap(panes);
      const matches = Object.values(data?.state?.layoutByWorkspace || {}).flatMap(layout => panes(layout.root))
        .filter(p => p.tabs?.some(t => t.target.panelId === "workspace-workbench-workspace"));
      if (matches.length !== 1) return false;
      const pane = matches[0];
      const existing = pane.tabs.filter(t => t.target.panelId === "workspace-workbench-workspace");
      if (existing.length !== 1) return false;
      const tabId = "tab_" + crypto.randomUUID();
      pane.tabs.push({...existing[0],tabId});
      pane.tabIds.push(tabId);
      pane.focusedTabId = tabId;
      localStorage.setItem(key, JSON.stringify(data));
      return true;
    });
    assert.ok(saved, "expected exactly one persisted fixture home");
    await page.reload();
    await button("Open Explorer sidebar").first().tap();
    await tabs.nth(1).waitFor();
    await ready.waitFor();
    await page.waitForTimeout(500);
  }
  const reads = [], transports = [], failures = [];
  let fault = "error", connections = 0;
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    connections++;
    const server = socket.connectToServer();
    const inject = forwardWithRpcFaults(socket, server);
    socket.onMessage(frame => {
      let envelope;
      try { envelope = JSON.parse(String(frame)); } catch { return server.send(frame); }
      const msg = envelope.type === "session" ? envelope.message : envelope;
      if (msg.method === "workspace.workbench.client-diagnostic" && msg.input?.phase === "project-read-failed") {
        failures.push(msg.input.details);
      }
      if (msg.type === "plugin.rpc.invoke.request" && msg.method === "workspace.workbench.projects") {
        reads.push(msg.input.directory);
        transports.push(socket);
        if (fault === "error") {
          const response = { type: "rpc_error", payload: { requestId: msg.requestId, requestType: msg.type, code: "handler_error", error: "fixture-only" } };
          return inject(JSON.stringify(envelope.type === "session" ? { ...envelope, message: response } : response));
        }
        if (fault === "disconnect") {
          fault = null;
          return socket.close({ code: 1012, reason: "fixture reconnect" });
        }
      }
      server.send(frame);
    });
  });
  await page.goto(url);
  await button("Allow").waitFor({ timeout: 35000 });
  assert.equal(new URL(page.url()).origin, url);
  assert.match(await page.getByRole("slider", { name: "Bottom Sheet", exact: true }).innerText(), /workspace-workbench-paseo/);
  assert.equal(reads.length, 0);
  await button("Allow").tap();
  await button("Open menu").tap();
  await button("Registered workspace").tap();
  await button("Open Explorer sidebar").tap();
  await open();
  const retry = button("Retry");
  await retry.waitFor();
  assert.equal(await page.getByText(/fixture-only/).count(), 0);
  assert.deepEqual(reads, [directory, directory, directory]);
  fault = "disconnect";
  const before = connections;
  await retry.tap();
  for (let i = 0; i < 100 && connections === before; i++) await page.waitForTimeout(100);
  assert.ok(connections > before);
  const ready = page.getByRole("tab", { name: "Git", exact: true });
  await ready.waitFor();
  const manual = await retry.isVisible();
  assert.equal(manual, false);
  assert.ok(reads.length >= 5 && reads.length <= 6);
  assert.notEqual(transports[3], transports.at(-1));
  assert.deepEqual(failures, [{ category: "unknown", scope: "workspace", retries: "2" }]);
  console.log({ reconnected: true, manual, reads: reads.length });
  if (reuse) {
    const home = await tabs.first().elementHandle();
    const files = page.getByRole("tab", { name:"Files", exact:true });
    await files.tap();
    const count = reads.length;
    for (let i=0; i<3; i++) {
      await open();
      await item("Workspace Workbench").waitFor({state:"hidden"});
      await page.waitForTimeout(250);
      assert.equal(await tabs.count(),1);
      assert.equal(await tabs.first().evaluate((el, prior)=>el===prior, home),true);
      assert.equal(await files.getAttribute("aria-selected"),"true");
    }
    assert.equal(reads.length,count);
    await ready.tap();
    console.log({ home: [1,1,1,1], preservedFiles: true, extraProjectReads: 0 });
  }
  await restorePair();
  await tabs.nth(1).waitFor();
  const selection = () => tabs.evaluateAll(nodes => nodes.map(n => n.ariaSelected));
  assert.deepEqual(await selection(), ["false", "true"]);
  await tabs.first().tap();
  await page.locator('button[aria-label="Workspace Workbench"][aria-selected=true]').first().waitFor();
  assert.deepEqual(await selection(), ["true", "false"]);
  await tabs.last().tap();
  await button("Close Explorer sidebar").last().tap();
  await tabs.first().waitFor({ state: "hidden" });
  await button("Open Explorer sidebar").tap();
  await tabs.nth(1).waitFor();
  assert.deepEqual(await selection(), ["false", "true"]);
  await tabs.last().tap({ trial: true });
  if (process.argv.includes("--touch-close")) {
    await page.reload();
    const strip = page.getByTestId("workspace-tabs-scroll").filter({ has: page.locator('[aria-label="Workspace Workbench"]') });
    await button("Open Explorer sidebar").first().waitFor();
    await strip.first().waitFor({ state: "attached" });
    const metrics = () => strip.first().evaluate(el => {
      const tab = el.querySelector('[aria-selected=true]');
      return [el.clientWidth, el.scrollWidth, el.scrollLeft, tab?.getBoundingClientRect().left];
    });
    const hidden = await metrics();
    assert.deepEqual(hidden, [0, 0, 0, 0]);
    await button("Open Explorer sidebar").first().tap();
    await ready.waitFor();
    await page.waitForTimeout(650);
    const restored = await metrics();
    console.log({ hidden, restored });
    assert.ok(restored[2] > 0);
    const hit = await page.getByTestId(/^workspace-plugin-close-/).evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    assert.ok(hit, "restored close must be reachable before any scroll");
    const input = await page.context().newCDPSession(page);
    const swipe = async xDistance => {
      await input.send("Input.synthesizeScrollGesture", {
        x: 128, y: 21, xDistance, yDistance: 0, speed: 450, gestureSourceType: "touch", preventFling: true,
      });
      await page.waitForTimeout(350);
    };
    await swipe(90);
    const moved = (await metrics())[2];
    assert.ok(moved < restored[2] - 20, "user can scroll away from the selection");
    await page.setViewportSize({ width: 358, height: 764 });
    await page.waitForTimeout(400);
    assert.ok(Math.abs((await metrics())[2] - moved) < 5, "later layouts must not reset a swipe");
    await swipe(-116);
    await page.setViewportSize({ width: 360, height: 764 });
    await page.waitForTimeout(400);
    console.log({ moved, returned: (await metrics())[2] });
  }
  const first = await tabs.first().elementHandle();
  if (process.argv.includes("--touch-close")) {
    const close = page.getByTestId(/^workspace-plugin-close-/);
    await close.waitFor();
    assert.equal(await close.count(), 1);
    const target = await close.boundingBox();
    assert.ok(target.width >= 36 && target.height >= 28);
    await close.tap();
    await tabs.nth(1).waitFor({ state: "detached" });
    assert.deepEqual(await selection(), ["true"]);
    assert.equal(await tabs.first().evaluate((remaining, original) => remaining === original, first), true);
    await ready.waitFor();
    await close.tap();
    await tabs.first().waitFor({ state: "detached" });
    assert.equal(await tabs.count(), 0);
    assert.ok(reads.every(d => d === directory));
    await button("New tab").waitFor();
    for (const name of ["Browse workspace files", "Working tree diff"]) {
      await button(name).tap();
      assert.equal(await page.getByTestId(/^workspace-(files|working-diff)-close/).count(), 0);
    }
    await open();
    await ready.waitFor();
    await restorePair();
    await tabs.nth(1).waitFor();
    await page.setViewportSize({ width: 844, height: 390 });
    await close.nth(1).waitFor();
    await close.nth(1).tap();
    await tabs.nth(1).waitFor({ state: "detached" });
    await page.setViewportSize({ width: 360, height: 764 });
    await page.waitForTimeout(650);
    if (await button("Open Explorer sidebar").first().isVisible()) await button("Open Explorer sidebar").first().tap();
    await tabs.first().waitFor();
    assert.deepEqual(await selection(), ["true"]);
    await tabs.first().tap({ trial: true });
    const chip = await tabs.first().boundingBox();
    const input = await page.context().newCDPSession(page);
    const hold = input.send("Input.synthesizeTapGesture", {
      x: chip.x + chip.width / 2, y: chip.y + chip.height / 2, duration: 1450, gestureSourceType: "touch",
    });
    await page.getByTestId("workspace-tab-drag-ghost").waitFor({ timeout: 1800 });
    await hold;
    assert.equal(await tabs.count(), 1);
    if (process.argv.includes("--touch-menu")) {
      const closeItem = item("Close");
      // The gesture above must open the real menu, without a mouse fallback.
      await closeItem.waitFor();
      await item("Close other tabs").waitFor();
      await closeItem.tap();
      await tabs.first().waitFor({ state: "detached" });
      await open();
      await ready.waitFor();
      await restorePair();
      await tabs.nth(1).waitFor();
      await ready.waitFor();
      await tabs.last().tap({ trial: true });
      const original = await tabs.first().elementHandle();
      const second = await tabs.last().boundingBox();
      const x = second.x + second.width / 2;
      const y = second.y + second.height / 2;
      const touch = (type, point) => input.send("Input.dispatchTouchEvent", {
        type, touchPoints: point === null ? [] : [{ x: point, y }],
      });
      await touch("touchStart", x);
      await page.waitForTimeout(780);
      for (let step = 1; step <= 15; step++) {
        await touch("touchMove", x + (14 - x) * step / 15);
        await page.waitForTimeout(22);
      }
      await page.waitForTimeout(170);
      await touch("touchEnd", null);
      await page.waitForFunction(el => el.isConnected &&
        el === [...document.querySelectorAll('button[aria-label="Workspace Workbench"]')].at(-1), original);
      assert.deepEqual(await selection(), ["true", "false"]);
      assert.equal(await closeItem.count(), 0);
      await tabs.last().tap();
      assert.deepEqual(await selection(), ["false", "true"]);
      // Long press the visible part of the inactive chip. The selected sibling must survive.
      await tabs.first().scrollIntoViewIfNeeded();
      await tabs.first().tap({ trial: true });
      const inactive = await tabs.first().boundingBox();
      const left = Math.max(0, inactive.x);
      const right = Math.min(260, inactive.x + inactive.width);
      assert.ok(right - left > 20);
      await input.send("Input.synthesizeTapGesture", {
        x: (left + right) / 2, y, duration: 1100, gestureSourceType: "touch",
      });
      await closeItem.tap();
      await tabs.nth(1).waitFor({ state: "detached" });
      assert.equal(await tabs.first().evaluate((el, prior) => el === prior, original), true);
      await tabs.first().click({ button: "right" });
      await closeItem.tap();
      await tabs.first().waitFor({ state: "detached" });
      console.log({ stationaryClose: true, reordered: true, inactiveClose: true, rightClick: true });
    }
    console.log({ touchClose: [2, 1, 0], target, landscape: [2, 1], drag: true });
    return;
  }
  await tabs.last().evaluate(tab => {
    tab.addEventListener("contextmenu", () => { tab.dataset.touchContext = "yes"; }, { once: true });
  });
  const box = await tabs.last().boundingBox();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.synthesizeTapGesture", { x: box.x + box.width / 2, y: box.y + box.height / 2, duration: 1000, gestureSourceType: "touch" });
  const close = item("Close");
  const longPress = await close.waitFor({ timeout: 1800 }).then(() => true, () => false);
  const touchContext = await tabs.last().getAttribute("data-touch-context") === "yes";
  if (!longPress) await tabs.last().click({ button: "right" });
  await close.tap();
  await tabs.nth(1).waitFor({ state: "detached" });
  assert.deepEqual(await selection(), ["true"]);
  assert.equal(await tabs.first().evaluate((remaining, original) => remaining === original, first), true);
  await ready.waitFor();
  assert.ok(reads.every(d => d === directory));
  console.log({ touchContext, longPress, closedVia: longPress ? "touch" : "right-click and tap", remaining: 1 });
}
