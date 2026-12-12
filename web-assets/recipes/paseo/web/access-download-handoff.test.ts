import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDownloadStore } from "@/stores/download-store";

const platform = vi.hoisted(() => ({ web: true }));
vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return platform.web;
  },
  get isNative() {
    return !platform.web;
  },
}));
vi.mock("@/utils/access-download", async () => {
  const [native, web] = await Promise.all([
    vi.importActual<typeof import("@/utils/access-download")>("@/utils/access-download.ts"),
    import("@/utils/access-download.web"),
  ]);
  return {
    tryAccessDownload: (input: Parameters<typeof native.tryAccessDownload>[0]) =>
      (platform.web ? web : native).tryAccessDownload(input),
  };
});

const origin = "https://paseo.example";
const prefix = "/__access/paseo";
const ticketPath = prefix + "/downloads/" + "a".repeat(64);
const genericPath = "/__access/downloads/v2/" + "b".repeat(64);
const modern = "AccessPocket/0.3.44 AccessPocket-Downloads/2";
const dual = () => Response.json({
  download_handoff_version: 1,
  download_handoff_versions: [1, 2],
  entry_server_id: "srv_entry",
});
const token = "12345678-1234-1234-1234-123456789abc";
const filename = "交接材料.zip";
const bytes = new Uint8Array([1, 2, 3]);
const capabilities = () =>
  Response.json({ download_handoff_version: 1, entry_server_id: "srv_entry" });

const anchor = { href: "", download: "", rel: "", click: vi.fn(), remove: vi.fn() };
const fetch = vi.fn<typeof globalThis.fetch>();

function download(size = bytes.length) {
  const readFile = vi.fn(async () => ({ bytes, size: bytes.length }));
  const saveFile = vi.fn(async () => null);
  const promise = useDownloadStore.getState().startDownload({
    serverId: "srv_workspace",
    scopeId: "workspace-1",
    fileName: "Original name",
    path: "reports/file",
    daemonProfile: undefined,
    activeConnectionId: null,
    requestFileDownloadToken: async () => ({
      token,
      fileName: filename,
      mimeType: "application/zip",
      size,
      error: null,
    }),
    readFile,
    saveFile,
  });
  return { promise, readFile, saveFile };
}

function status() {
  const { downloads, activeDownloadId } = useDownloadStore.getState();
  return activeDownloadId ? downloads.get(activeDownloadId)?.status : undefined;
}

describe("Access download handoff", () => {
  beforeEach(() => {
    platform.web = true;
    useDownloadStore.setState({ downloads: new Map(), activeDownloadId: null });
    fetch.mockReset();
    anchor.click.mockReset();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("location", new URL(origin));
    vi.stubGlobal("navigator", { userAgent: "Chromium" });
    vi.stubGlobal("document", {
      createElement: () => anchor,
      body: { appendChild: vi.fn() },
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    { userAgent: "AccessPocket/0.2.9", transport: "native", suffix: "/start" },
    { userAgent: "Chromium", transport: "browser", suffix: "/content" },
  ])("delegates through the actual HTTP adapter using $transport", async ({ userAgent, transport, suffix }) => {
    vi.stubGlobal("navigator", { userAgent });
    fetch.mockResolvedValueOnce(capabilities()).mockResolvedValueOnce(
      Response.json({ download_url: ticketPath + suffix }),
    );
    const file = download();
    await file.promise;
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([prefix + "/capabilities", prefix + "/downloads"]);
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      server_id: "srv_workspace",
      token,
      filename,
      transport,
    });
    expect(anchor.href).toBe(origin + ticketPath + suffix);
    expect(anchor.download).toBe(filename);
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(status()).toBeUndefined();
    expect(useDownloadStore.getState().downloads.size).toBe(0);
    expect(file.readFile).not.toHaveBeenCalled();
    expect(file.saveFile).not.toHaveBeenCalled();
  });

  it.each([
    { ua: modern, caps: dual, version: 2, ticket: genericPath + "/start" },
    { ua: modern, caps: capabilities, version: 1, ticket: ticketPath + "/start" },
    { ua: "AccessPocket/0.3.43", caps: dual, version: 1, ticket: ticketPath + "/start" },
    { ua: "AccessPocket/0.3.43 AccessPocket-Downloads/20", caps: dual, version: 1, ticket: ticketPath + "/start" },
    { ua: "WebView2 AccessPocket-Client/abc", caps: dual, version: 1, ticket: ticketPath + "/content" },
  ])("negotiates v$version for $ua before the session byte limit", async ({ ua, caps, version, ticket }) => {
    vi.stubGlobal("navigator", { userAgent: ua });
    fetch.mockResolvedValueOnce(caps()).mockResolvedValueOnce(Response.json({ download_url: ticket }));
    const file = download(1024 ** 3);
    await file.promise;
    const body = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body));
    expect(body.handoff_version).toBe(version === 2 ? 2 : undefined);
    expect(anchor.href).toBe(origin + ticket);
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(file.readFile).not.toHaveBeenCalled();
    expect(file.saveFile).not.toHaveBeenCalled();
    expect(status()).toBeUndefined();
  });

  it.each([
    ticketPath + "/start", genericPath + "/content", genericPath + "/start?redirect=other",
    genericPath + "/start#x", "/../" + genericPath.slice(1) + "/start",
  ])("rejects ambiguous or mismatched v2 destinations without retry: %s", async (url) => {
    vi.stubGlobal("navigator", { userAgent: modern });
    fetch.mockResolvedValueOnce(dual()).mockResolvedValueOnce(Response.json({ download_url: url }));
    const file = download();
    await file.promise;
    expect(status()).toBe("error");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(anchor.click).not.toHaveBeenCalled();
    expect(file.readFile).not.toHaveBeenCalled();
  });

  it("does not consume a source twice after an uncertain POST", async () => {
    fetch.mockResolvedValueOnce(dual()).mockRejectedValueOnce(new Error("Response lost"));
    const file = download();
    await file.promise;
    expect(status()).toBe("error");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(anchor.click).not.toHaveBeenCalled();
    expect(file.readFile).not.toHaveBeenCalled();
  });

  it.each([404, 405, 204, 200])("continues with Paseo's download when the capability is absent (HTTP %i)", async (code) => {
    fetch.mockResolvedValueOnce(code === 200
      ? new Response("<!doctype html><title>Paseo</title>", { headers: { "Content-Type": "text/html" } })
      : new Response(null, { status: code }));
    const file = download();
    await file.promise;
    expect(fetch).toHaveBeenCalledOnce();
    expect(anchor.click).not.toHaveBeenCalled();
    expect(status()).toBe("complete");
    expect(file.readFile).toHaveBeenCalledOnce();
    expect(file.saveFile).toHaveBeenCalledWith({ bytes, fileName: filename, mimeType: "application/zip" });
  });

  it("keeps the native Paseo download path", async () => {
    platform.web = false;
    const file = download();
    await file.promise;
    expect(fetch).not.toHaveBeenCalled();
    expect(file.saveFile).toHaveBeenCalledOnce();
    expect(status()).toBe("complete");
  });

  it.each([
    ["a rejected request", () => new Response(null, { status: 403 })],
    ["a non-Access URL", () => Response.json({ download_url: "/files/start" })],
    ["a different origin", () => Response.json({ download_url: "https://example.invalid" + ticketPath + "/content" })],
  ] as const)("reports %s without replaying the download", async (_label, response) => {
    fetch.mockResolvedValueOnce(capabilities()).mockResolvedValueOnce(response());
    const file = download();
    await file.promise;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(status()).toBe("error");
    expect(anchor.click).not.toHaveBeenCalled();
    expect(file.readFile).not.toHaveBeenCalled();
    expect(file.saveFile).not.toHaveBeenCalled();
  });
});
