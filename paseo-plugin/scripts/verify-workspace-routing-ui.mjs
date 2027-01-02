/** Focused routing smoke test against a real Paseo UI with an isolated home. */
import assert from "node:assert/strict";
import { execFileSync, spawn, execFile } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { configureIsolatedPluginConsent, selectGlobalWorkbenchProject } from "./ui-project-selection.mjs";

const plugin = resolve(import.meta.dirname, "..");
// Unix-domain sockets have a short path limit; macOS TMPDIR is often too long.
const tempRoot = existsSync("/tmp") ? "/tmp" : tmpdir();
const root = realpathSync(mkdtempSync(join(tempRoot, "wb-routing-")));
const paseoHome = join(root, "paseo"), registry = join(root, "projects.json");
const registered = join(root, "registered"), unregistered = join(root, "unregistered");
const folder = join(root, "plain-folder");
mkdirSync(paseoHome); mkdirSync(registered); mkdirSync(unregistered); mkdirSync(folder);
writeFileSync(join(folder, "notes-fixture.md"), "# Local folder");
writeFileSync(join(folder, ".gitignore"), "build/\n");
mkdirSync(join(registered, ".workspace-workbench"));
for (const [parent, names] of [[registered, ["existing"]], [unregistered, ["alpha", "beta"]]]) {
  for (const name of names) {
    const repo = join(parent, name); mkdirSync(repo);
    execFileSync("git", ["-C", repo, "init", "-q"]);
  }
}
const config = join(registered, ".workspace-workbench", "project.json");
writeFileSync(config, JSON.stringify({ schemaVersion: 1, project: { id: "registered", displayName: "Registered fixture" }, sourceRoot: root,
  stateRoot: join(registered, "state"), workspaceRoot: join(registered, "workspaces"), socketPath: join(registered, "observer.sock"),
  repositories: [{ id: "existing", path: "registered/existing", displayName:"existing" }], discovery: { mode: "manual" }, management: { enabled: true } }));
writeFileSync(registry, JSON.stringify({ configs: [config] }));
const listener = createServer();
await new Promise(resolveListen => listener.listen(0, "127.0.0.1", resolveListen));
const port = listener.address().port;
await new Promise(resolveClose => listener.close(resolveClose));
writeFileSync(join(paseoHome, "config.json"), JSON.stringify({ version: 1, pluginsEnabled: true,
  daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false }, mcp: { enabled: false, injectIntoAgents: false } },
  features: { webUi: { enabled: true } }, plugins: { "workspace-workbench-paseo": { source: "directory", path: plugin, enabled: true } } }));
const phone = process.argv.includes("--phone");
const env = { ...process.env, ...(phone ? { HOME: root, CODEX_HOME: join(root, ".codex") } : {}), PASEO_HOME: paseoHome, WORKSPACE_WORKBENCH_PROJECT_REGISTRY: registry,
  WORKSPACE_WORKBENCH_PLUGIN_ROOT: plugin, WORKSPACE_WORKBENCH_DISABLE_DOWNLOAD: "1", PASEO_DICTATION_ENABLED: "false", PASEO_VOICE_MODE_ENABLED: "false" };
delete env.WORKSPACE_WORKBENCH_CONFIG;
const cli = process.env.PASEO_CLI || "paseo", exec = promisify(execFile);
const daemon = spawn(cli, ["daemon", "run", "--home", paseoHome], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "", browser, page;
for (const stream of [daemon.stdout, daemon.stderr]) stream.on("data", data => { logs = (logs + data).slice(-30000); });
const delay = ms => new Promise(resolveDelay => setTimeout(resolveDelay, ms));
try {
  let ready = false;
  for (let n = 0; n < 120; n++) {
    if (daemon.exitCode !== null) throw Error(`isolated Paseo exited: ${logs}`);
    if (await fetch(`http://127.0.0.1:${port}`).then(response => response.ok).catch(() => false)) { ready = true; break; }
    await delay(250);
  }
  assert.ok(ready, "isolated Paseo did not start");
  let connected = false;
  for (let n = 0; n < 20 && !connected; n++) {
    try { await exec(cli, ["workspace", "ls", "--home", paseoHome, "--json"], { env, timeout: 10000 }); connected = true; }
    catch { await delay(250); }
  }
  assert.ok(connected, "isolated Paseo API did not become ready");
  for (const [path, title] of [[registered, "Registered workspace"], [unregistered, "Multi-repo workspace"], [folder, "Folder workspace"]])
    await exec(cli, ["workspace", "create", "--isolation", "local", "--path", path, "--title", title, "--home", paseoHome, "--json"], { env, timeout: 10000 });
  browser = await chromium.launch({ headless: true });
  if (phone) {
    const { verifyPhone } = await import("./phone-explorer.mjs");
    await verifyPhone(browser, `http://127.0.0.1:${port}`, registered);
  } else await verifyDesktop();
} catch (error) {
  console.error(error.stack);
  if (page) console.error("BODY", (await page.locator("body").innerText().catch(() => "")).slice(0, 5000));
  if (!phone) console.error("DAEMON", logs.slice(-3000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  try { await exec(cli, ["daemon", "stop", "--home", paseoHome, "--timeout", "5", "--json"], { env, timeout: 10000 }); } catch {}
  daemon.kill("SIGTERM");
  await Promise.race([new Promise(resolveExit => daemon.once("exit", resolveExit)), delay(3000)]);
  if (daemon.exitCode === null && !daemon.signalCode) daemon.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true });
}

async function verifyDesktop() {
  async function openHeader(directory) {
    // Retained workspaces can briefly expose the previous header during navigation.
    await page.getByText(directory, { exact: true }).filter({ visible: true }).first().waitFor();
    const header = page.getByRole("button", { name: "Open Workspace Workbench", exact: true });
    for (let attempt = 0; attempt < 10; attempt++) {
      try { await header.click({ trial: true, timeout: 1000 }); break; }
      catch (error) { if (error.name !== "TimeoutError") throw error; }
    }
    await header.click();
  }
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await configureIsolatedPluginConsent(page, `http://127.0.0.1:${port}`);
  await page.goto(`http://127.0.0.1:${port}`);
  await page.getByRole("button", { name: "Workspace Workbench", exact: true }).first().click();
  await page.getByText(/The global entry cannot identify the current workspace/).waitFor();
  await page.getByText("Registered fixture", { exact: true }).waitFor();
  assert.equal(await page.getByText("Repositories", { exact: true }).filter({ visible: true }).count(), 0);
  await selectGlobalWorkbenchProject(page, "Registered fixture");
  await page.getByText("existing", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30000 });

  await page.getByRole("button", { name: "Multi-repo workspace", exact: true }).click();
  await openHeader(unregistered);
  await page.getByText("Discovered repositories (2)", { exact: true }).waitFor({ timeout: 20000 });
  const alpha = page.getByRole("checkbox").filter({ hasText: "alpha" });
  const beta = page.getByRole("checkbox").filter({ hasText: "beta" });
  assert.match(await alpha.innerText(), /☑/);
  assert.match(await beta.innerText(), /☑/);
  await beta.click(); await beta.getByText("☐", { exact: true }).waitFor();
  await beta.click(); await beta.getByText("☑", { exact: true }).waitFor();
  assert.equal(await page.getByText("existing", { exact: true }).filter({ visible: true }).count(), 0);
  await page.getByText("Save and start", { exact: true }).click();
  await page.getByText("Discovered repositories (2)", { exact: true }).waitFor({ state: "detached", timeout: 30000 });
  await page.getByText("alpha", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30000 });
  const saved = JSON.parse(readFileSync(join(unregistered, ".workspace-workbench", "project.json"), "utf8"));
  assert.deepEqual(saved.repositories.map(repo => repo.path).sort(), ["alpha", "beta"]);

  await page.getByRole("button", { name: "Registered workspace", exact: true }).click();
  await openHeader(registered);
  await page.getByText("existing", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30000 });
  assert.equal(await page.getByText("alpha", { exact: true }).filter({ visible: true }).count(), 0);
  await page.getByRole("button", { name: "Multi-repo workspace", exact: true }).click();
  await openHeader(unregistered);
  await page.getByText("alpha", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30000 });
  assert.equal(await page.getByText("existing", { exact: true }).filter({ visible: true }).count(), 0);
  await page.getByRole("button", { name: "Folder workspace", exact: true }).click();
  await openHeader(folder);
  await page.getByText("Open as folder", {exact:true}).click({timeout:15000});
  const panel = page.getByTestId("workbench-project-panel").filter({visible:true}).last();
  await panel.getByText("notes-fixture.md", {exact:true}).first().waitFor({timeout:15000});
  assert.equal(await panel.getByText("Git", {exact:true}).count(), 0);
  assert.equal(existsSync(join(folder, ".git")),false);
  assert.equal(readFileSync(join(folder, ".gitignore"),"utf8"), "build/\n");
  assert.deepEqual(JSON.parse(readFileSync(join(folder, ".workspace-workbench", "project.json"),"utf8")).repositories, []);
  await panel.getByText("Session",{exact:true}).click();
  await panel.getByText(/^Tools( & Skills)?$/).click();
  await panel.getByText("Files",{exact:true}).click();
  await panel.getByText("notes-fixture.md", {exact:true}).first().waitFor({timeout:10000});
  const openMenu = panel.getByRole("button", {name:"Open Workbench layout menu"});
  await openMenu.click();
  assert.equal(await page.getByText("New Workspace", {exact:true}).filter({visible:true}).count(),0);
  await page.getByText("Select repositories",{exact:true}).click();
  await page.getByText("No Git repositories were found in the current scan scope.",{exact:true}).waitFor({timeout:10000});
  const child = join(folder, "later-child");
  mkdirSync(child);
  execFileSync("git", ["-C", child, "init", "-q"]);
  await page.getByText("Rescan",{exact:true}).click();
  await page.getByRole("checkbox").filter({hasText:"later-child"}).click({timeout:10000});
  await page.getByText("Save scope",{exact:true}).click();
  await panel.getByText("Git", {exact:true}).click({timeout:10000});
  await panel.getByText("later-child", {exact:true}).filter({visible:true}).first().waitFor({timeout:10000});
  assert.equal(existsSync(join(child, ".workspace-workbench")),false);
  await openMenu.click();
  await page.getByText("Select repositories",{exact:true}).click();
  const chosen = page.getByRole("checkbox").filter({hasText:"later-child"});
  await chosen.filter({hasText:"✓"}).waitFor({timeout:10000});
  await chosen.click();
  await page.getByText("Save scope",{exact:true}).click();
  await panel.getByText("Git",{exact:true}).waitFor({state:"detached",timeout:10000});
  await panel.getByText("notes-fixture.md",{exact:true}).filter({visible:true}).first().waitFor({timeout:10000});
  console.log(JSON.stringify({ ok: true, checks: ["new child discovered on rescan and Git view restored on selection", "folder-only project can browse local files and switch tabs without Git", "global selection requires explicit choice", "non-Git workspace discovers and saves two repositories", "switching workspaces selects only their own project"] }));
}
