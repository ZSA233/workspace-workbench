// The daemon supplies the hint for this response. Never derive a host from a
// subnet, a saved profile, or a build-time environment variable.
let issue = "";
let chooseManual: (() => void) | undefined;

export function chooseManualSetup() {
  chooseManual?.();
}

export function bootstrapIssue() {
  return issue;
}
const listeners = new Set<() => void>();

export function subscribeToBootstrap(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function isBootstrapRetrying() {
  return Boolean(issue);
}

function setIssue(value: string) {
  if (issue === value) return;
  issue = value;
  for (const listener of listeners) listener();
}

export function matchesPage(listen: string, tls: boolean, origin: string): boolean {
  try {
    const url = new URL((tls ? "https://" : "http://") + listen);
    return url.origin === origin && !url.username && !url.password &&
      url.pathname === "/" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

// Return only fixed local messages. No error strings, identifiers or response
// bodies are displayed or sent to a diagnostics endpoint.
export async function describeFailure(error: unknown, controller = new AbortController()): Promise<string> {
  if (error instanceof Error) {
    if (error.name === "QuotaExceededError" || error.name === "SecurityError")
      return "网页存储或安全策略阻止了连接";
    if (error.message.includes("Invalid host connection")) return "此浏览器无法解析连接地址";
  }
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch("/api/status", {
      signal: controller.signal, mode: "same-origin", credentials: "same-origin",
      redirect: "manual", cache: "no-store",
    });
    if (response.status === 401 || response.type === "opaqueredirect") return "登录已失效，请重新打开";
    if (response.status === 403) return "当前账号没有访问权限";
    if (!response.ok) return "服务暂时不可用，正在重试";
    if (error instanceof Error && /timed out|timeout/i.test(error.message)) return "连接超时，正在重试";
    return "服务可达，实时连接尚未建立，正在重试";
  } catch {
    return "无法访问服务，正在重试";
  } finally {
    clearTimeout(timer);
  }
}

export async function connectWebEntry(
  registered: () => boolean,
  probe: (timeoutMs: number) => Promise<unknown>,
  refused: (error: unknown) => boolean,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  let backoff = 1000;
  let manual = false;
  let interrupt: (() => void) | undefined;
  const stop = () => {
    manual = true;
    interrupt?.();
  };
  // Each retry owns just its current wait. Racing all attempts against one
  // long-lived promise would retain a reaction for every offline interval.
  async function untilManual<T>(work: () => Promise<T>, cancel?: () => void) {
    if (manual) return;
    const interrupted = new Promise<undefined>((resolve) => {
      interrupt = () => { resolve(undefined); cancel?.(); };
    });
    try {
      return await Promise.race([work(), interrupted]);
    } finally {
      interrupt = undefined;
    }
  }
  chooseManual?.();
  chooseManual = stop;
  try {
    while (!manual && !registered()) {
      try {
        await probe(10000);
        return;
      } catch (error) {
        // A protocol rejection needs user action. Never try a different host.
        if (refused(error) || registered()) return;
        if (manual) return;
        if (backoff === 1000) setIssue("retry");
        if (backoff === 2000 && typeof window !== "undefined") {
          const controller = new AbortController();
          const message = await untilManual(() => describeFailure(error, controller), () => controller.abort());
          if (!message || manual || registered()) return;
          setIssue(message);
        }
        await untilManual(() => wait(backoff));
        backoff = Math.min(backoff * 2, 15000);
      }
    }
  } finally {
    if (chooseManual === stop) {
      chooseManual = undefined;
      setIssue("");
    }
  }
}
