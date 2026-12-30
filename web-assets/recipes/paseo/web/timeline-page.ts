import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import { isWeb } from "@/constants/platform";

type Reader = Pick<DaemonClient, "fetchAgentTimeline"> &
  Partial<Pick<DaemonClient, "getLastServerInfoMessage" | "isConnected">>;
type Request = NonNullable<Parameters<Reader["fetchAgentTimeline"]>[1]> & {
  signal?: AbortSignal;
};

// In 0.23 the host bounds whole turns only for clients that advertise
// bounded_timeline_pages. A routed host may predate the web bundle.
function supportsBoundedTurns(version: string | null | undefined): boolean {
  if (!("boundedTimelinePages" in CLIENT_CAPS)) return false;
  const match = /^v?(\d+)\.(\d+)\.\d+(?:\+.*)?$/.exec(version ?? "");
  return !!match && (Number(match[1]) > 0 || Number(match[2]) >= 23);
}

function isHistoryWindow(request?: Request): request is Request & { limit: number } {
  return isWeb && request?.projection === "projected" &&
    (request.direction === "tail" || request.direction === "before") &&
    request.limit !== undefined && Number.isSafeInteger(request.limit) && request.limit > 0;
}

function canRetry(error: unknown, client: Reader, serverId: string | undefined, page: Request) {
  return error instanceof Error && error.message === "Logical message too large" &&
    page.requestId === undefined && client.isConnected !== false && !!serverId &&
    client.getLastServerInfoMessage?.()?.serverId === serverId;
}

function smallerPage(page: Request & { limit: number }, deadline: number | null) {
  // A prompt jump is centered on its target. Halving that window at the
  // same cursor could silently miss the selected message.
  if (!page.wholeTurns && (page.limit <= 1 || page.mergeWindow)) return null;
  const limit = page.wholeTurns ? page.limit : Math.floor(page.limit / 2);
  const next = { ...page, wholeTurns: false, limit };
  if (deadline !== null) {
    next.timeout = deadline - Date.now();
    if (next.timeout <= 0) return null;
  }
  return next;
}

export async function readBoundedTimelinePage(
  client: Reader,
  agentId: string,
  request: Request | undefined,
): ReturnType<Reader["fetchAgentTimeline"]> {
  if (!isHistoryWindow(request)) {
    return client.fetchAgentTimeline(agentId, request);
  }

  const server = client.getLastServerInfoMessage?.();
  const serverId = server?.serverId;
  // Asking for even one row can pull an entire oversized turn on old
  // hosts. Start with a row window instead of first attempting that read.
  let page = request.wholeTurns && !supportsBoundedTurns(server?.version)
    ? { ...request, wholeTurns: false }
    : request;
  const deadline = request.timeout && request.timeout > 0 ? Date.now() + request.timeout : null;
  for (;;) {
    if (request.signal?.aborted) throw request.signal.reason ?? new Error("Aborted");
    try {
      return await client.fetchAgentTimeline(agentId, page);
    } catch (error) {
      if (!canRetry(error, client, serverId, page)) throw error;
      const next = smallerPage(page, deadline);
      if (!next) throw error;
      page = next;
    }
  }
}
