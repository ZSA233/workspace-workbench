// HTTP only: this module never receives an Android bridge or private host address.
const prefix = "/__access/paseo";
const tokenPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

interface DownloadInput {
  serverId: string;
  token: string;
  filename: string;
}

async function handoffVersion(): Promise<1 | 2 | false> {
  if (typeof document === "undefined" || typeof location === "undefined") return false;
  if (location.protocol !== "https:" && location.protocol !== "http:") return false;

  const capability = await fetch(prefix + "/capabilities", {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { Accept: "application/json" },
  });
  if ([204, 404, 405].includes(capability.status)) return false;
  if (!capability.ok) throw new Error("Reopen the workbench to verify access before downloading.");
  // A standalone Paseo host can serve its SPA for unknown GET routes.
  const contentType = capability.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType === "text/html" && !/\bAccessPocket\//.test(navigator.userAgent)) return false;
  if (contentType !== "application/json") throw new Error("Invalid download capability.");
  return selectVersion(await capability.json());
}

function selectVersion(caps: unknown): 1 | 2 | false {
  if (
    !caps ||
    typeof caps !== "object" ||
    !("download_handoff_version" in caps) ||
    caps.download_handoff_version !== 1
  )
    return false;
  if (
    !("entry_server_id" in caps) ||
    typeof caps.entry_server_id !== "string" ||
    !caps.entry_server_id.trim()
  )
    throw new Error("Invalid download host.");
  // The marker only selects a protocol. The server verifies the user and source.
  return "download_handoff_versions" in caps &&
    Array.isArray(caps.download_handoff_versions) &&
    caps.download_handoff_versions.includes(2) &&
    navigator.userAgent.split(/\s+/).includes("AccessPocket-Downloads/2")
    ? 2
    : 1;
}

export async function tryAccessDownload(input: DownloadInput): Promise<false | "delegated"> {
  const version = await handoffVersion();
  if (!version) return false;
  if (!input.serverId.trim()) throw new Error("Invalid download host.");
  if (!tokenPattern.test(input.token)) throw new Error("Invalid source download credential.");
  const native = nativeDownload();
  const result = await fetch(prefix + "/downloads", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      server_id: input.serverId,
      token: input.token,
      filename: input.filename,
      transport: native ? "native" : "browser",
      ...(native && version === 2 ? { handoff_version: 2 } : {}),
    }),
  });
  if (!result.ok) throw new Error("Download could not start; retry from the source file.");
  const value: unknown = await result.json();
  if (
    !value ||
    typeof value !== "object" ||
    !("download_url" in value) ||
    typeof value.download_url !== "string"
  )
    throw new Error("Invalid download handoff.");
  const next = handoffURL(value.download_url, native, version);
  const link = document.createElement("a");
  link.href = next.href;
  link.download = input.filename;
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  try {
    link.click();
    return "delegated";
  } finally {
    link.remove();
  }
}

function nativeDownload(): boolean {
  const native = /\bAccessPocket\/(\d+)\.(\d+)\.(\d+)/.exec(navigator.userAgent);
  const tooOld =
    native !== null &&
    Number(native[1]) === 0 &&
    (Number(native[2]) < 2 || (Number(native[2]) === 2 && Number(native[3]) < 9));
  const unsupportedWebView = native === null && /; wv\)/.test(navigator.userAgent);
  if (tooOld || unsupportedWebView) throw new Error("Update Access Pocket before saving files.");
  return native !== null;
}

function handoffURL(raw: string, native: boolean, version: 1 | 2): URL {
  const next = new URL(raw, location.href);
  const suffix = native ? "start" : "content";
  const base = native && version === 2 ? "/__access/downloads/v2/" : prefix + "/downloads/";
  const expectedPath = new RegExp("^" + base + "[a-f0-9]{64}/" + suffix + "$");
  if (
    next.origin !== location.origin ||
    next.username ||
    next.password ||
    next.search ||
    next.hash ||
    raw !== next.pathname ||
    !expectedPath.test(next.pathname)
  )
    throw new Error("Invalid download handoff.");
  return next;
}
