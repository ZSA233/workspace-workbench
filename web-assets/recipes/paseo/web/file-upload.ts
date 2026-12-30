import type { HostRuntimeStore, HostRuntimeSnapshot } from "@/runtime/host-runtime";
import type { ComposerSendClient } from "./actions";

type UploadClient = Pick<ComposerSendClient, "uploadFile"> & { readonly isRelayed: boolean };
type Runtime = Pick<HostRuntimeStore, "getSnapshot" | "subscribe" | "runProbeCycleNow">;

// The system picker can outlive both the WebSocket and the routed client.
// Resolve the host after reading each file. Only read-only probes may retry.
export function createUploadClient(
  store: Runtime,
  serverId: string,
  signal: AbortSignal,
  disconnected: string,
): UploadClient {
  return {
    // Newer pickers consult the current route before reading the bytes.
    // Fall back to their stricter relay limit while the route is unknown.
    get isRelayed() {
      const snapshot = store.getSnapshot(serverId);
      const client = snapshot?.client;
      if (snapshot?.connectionStatus !== "online" || !client) return true;
      return !("isRelayed" in client) || client.isRelayed !== false;
    },
    uploadFile(file) {
      return new Promise((resolve, reject) => {
        let finished = false;
        let probing: HostRuntimeSnapshot | null = null;
        let requestedRecovery = false;
        const deadline = Date.now() + 15_000;
        const timer = setTimeout(stop, 15_000);
        const unsubscribe = store.subscribe(serverId, () => check());
        signal.addEventListener("abort", stop);

        function finish() {
          finished = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          unsubscribe();
        }

        function stop() {
          if (finished) return;
          finish();
          reject(new Error(disconnected));
        }

        function recover(snapshot: HostRuntimeSnapshot) {
          if (requestedRecovery) return;
          requestedRecovery = true;
          if (snapshot.client) snapshot.client.ensureConnected({ verify: true });
          else void store.runProbeCycleNow(serverId).catch(() => undefined);
        }

        function check(verified?: HostRuntimeSnapshot) {
          if (finished) return;
          const live = store.getSnapshot(serverId);
          if (
            signal.aborted ||
            Date.now() >= deadline ||
            !live ||
            live.serverId !== serverId ||
            live.helloRejection
          )
            return stop();
          const client = live.client;
          if (live.connectionStatus !== "online" || !client?.isConnected) {
            probing = null;
            recover(live);
            return;
          }
          if (client.getLastServerInfoMessage()?.serverId !== serverId) return stop();
          if (verified?.client === client && verified.connectionEpoch === live.connectionEpoch) {
            finish();
            // From this line on, even a lost response is a single attempt.
            resolve(client.uploadFile(file));
            return;
          }
          if (probing?.client === client && probing.connectionEpoch === live.connectionEpoch)
            return;
          probing = live;
          void verify(live, client).catch(reject);
        }

        // A foregrounded socket may still look open. Share the SDK ping and
        // ignore late results from retired connections, even on the same host.
        async function verify(
          snapshot: HostRuntimeSnapshot,
          client: NonNullable<HostRuntimeSnapshot["client"]>,
        ) {
          try {
            await client.measureLatency({ timeoutMs: 4_000 });
          } catch {
            if (finished || probing !== snapshot || requestedRecovery) return;
            probing = null;
            recover(snapshot);
            check();
            return;
          }
          if (probing === snapshot) check(snapshot);
        }

        check();
      });
    },
  };
}
