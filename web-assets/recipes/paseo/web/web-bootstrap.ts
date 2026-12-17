// The daemon supplies the hint for this response. Never derive a host from a
// subnet, a saved profile, or a build-time environment variable.
let retrying = false;
const listeners = new Set<() => void>();

export function subscribeToBootstrap(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function isBootstrapRetrying() {
  return retrying;
}

function setRetrying(value: boolean) {
  if (retrying === value) return;
  retrying = value;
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

export async function connectWebEntry(
  registered: () => boolean,
  probe: (timeoutMs: number) => Promise<unknown>,
  refused: (error: unknown) => boolean,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  let backoff = 1000;
  try {
    while (!registered()) {
      try {
        await probe(10000);
        return;
      } catch (error) {
        // A protocol rejection needs user action. Never try a different host.
        if (refused(error) || registered()) return;
        setRetrying(true);
        await wait(backoff);
        backoff = Math.min(backoff * 2, 15000);
      }
    }
  } finally {
    setRetrying(false);
  }
}
