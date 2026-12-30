import { describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import { createHistoryStartPagination } from "../agent-stream/history-start-pagination";
import { fetchAgentTimelineOnce } from "./fetch-agent-timeline-once";
import { planTimelineOlderFetch, planTimelinePromptJump, planTimelineTailFetch } from "./timeline-sync-plan";

const env = vi.hoisted(() => ({ isWeb: true }));
vi.mock("@/constants/platform", () => env);

type Options = NonNullable<Parameters<DaemonClient["fetchAgentTimeline"]>[1]>;
type Page = Awaited<ReturnType<DaemonClient["fetchAgentTimeline"]>>;
const success = { hasOlder: true, startCursor: { epoch: "one", seq: 40 } } as Page;
const cursor = { epoch: "one", seq: 400 };
const tooLarge = new Error("Logical message too large");
function source(version = "0.22.4", respond: (request: Options) => Page = () => success) {
  const calls: Options[] = [];
  const host = { version, serverId: "server", features: { wholeTurnTimeline: true } };
  const client = {
    getLastServerInfoMessage: () => host,
    isConnected: true,
    fetchAgentTimeline: async (id: string, request: Options = {}) => {
      expect(id).toBe("demo");
      calls.push(request);
      return respond(request);
    },
  };
  return { client, host, calls };
}

describe("Workbench timeline reads", () => {
  it("never asks a legacy host for an entire turn, even on the first load", async () => {
    const { client, calls } = source("0.22.4", (page) => {
      if (page.wholeTurns) throw tooLarge;
      return success;
    });
    const plan = Object.freeze(planTimelineTailFetch());
    const first = fetchAgentTimelineOnce(client, "demo", plan);
    const second = fetchAgentTimelineOnce(client, "demo", plan);
    expect(first).toBe(second);
    expect(await first).toBe(success);
    expect(plan.wholeTurns).toBe(true);
    expect(calls).toEqual([{ ...plan, wholeTurns: false }]);
  });

  it.each([planTimelineOlderFetch(cursor), planTimelinePromptJump(cursor)])(
    "keeps backward and jump cursors intact",
    async (request) => {
      const { client, calls } = source();
      const plan = Object.freeze({ ...request, timeout: 10000 });
      expect(await fetchAgentTimelineOnce(client, "demo", plan)).toBe(success);
      expect(calls).toEqual([{ ...plan, wholeTurns: false }]);
    },
  );

  it("keeps bounded whole-turn reads when both ends support them", async () => {
    const { client, calls } = source("0.23.2");
    const plan = planTimelineTailFetch();
    await fetchAgentTimelineOnce(client, "demo", plan);
    expect(calls).toEqual([{ ...plan, wholeTurns: "boundedTimelinePages" in CLIENT_CAPS }]);
  });

  it("reduces a rejected page at the original cursor and permits subsequent full reads", async () => {
    const { client, calls } = source("0.22.4", ({ limit }) => {
      if ((limit ?? 0) > 10) throw tooLarge;
      return success;
    });
    const plan = { ...planTimelineOlderFetch(cursor), limit: 40, timeout: 10000 };
    expect(await fetchAgentTimelineOnce(client, "demo", plan)).toBe(success);
    expect(calls.map((c) => c.limit)).toEqual([40, 20, 10]);
    for (const c of calls) {
      expect(c.cursor).toEqual(cursor);
      expect(c.timeout).toBeGreaterThan(0);
      expect(c.timeout).toBeLessThanOrEqual(10000);
      expect(c.wholeTurns).toBe(false);
    }
    expect(await fetchAgentTimelineOnce(client, "demo", plan)).toBe(success);
    expect(calls[3]?.limit).toBe(40);
  });

  it("stops at one row, never retries a write or skips the offending row", async () => {
    const { client, calls } = source("0.22.4", () => { throw tooLarge; });
    const plan = { ...planTimelineTailFetch(), limit: 5 };
    await expect(fetchAgentTimelineOnce(client, "demo", plan)).rejects.toBe(tooLarge);
    expect(calls.map((c) => c.limit)).toEqual([5, 2, 1]);
  });

  it("does not shrink a jump past its target or reuse a caller's request id", async () => {
    const { client, calls } = source("0.22.4", () => { throw tooLarge; });
    for (const plan of [planTimelinePromptJump(cursor), { ...planTimelineTailFetch(), requestId: "specified" }]) {
      await expect(fetchAgentTimelineOnce(client, "demo", plan)).rejects.toBe(tooLarge);
    }
    expect(calls).toHaveLength(2);
  });

  it("leaves a forward sync, unbounded request and an ordinary error alone", async () => {
    const denied = new Error("Permission denied");
    const { client, calls } = source("0.22.4", () => { throw denied; });
    const forward = { ...planTimelineTailFetch(), direction: "after" as const, cursor };
    const zero = { ...planTimelineTailFetch(), limit: 0 };
    for (const plan of [forward, zero, planTimelineTailFetch()]) {
      await expect(fetchAgentTimelineOnce(client, "demo", plan)).rejects.toBe(denied);
    }
    expect(calls.slice(0, 2)).toEqual([forward, zero]);
    expect(calls).toHaveLength(3);
  });

  it("never retries across cancellation, disconnect or a different host", async () => {
    for (const failure of ["cancel", "offline", "changed"]) {
      const controller = new AbortController();
      const { client, host, calls } = source("0.22.4", () => {
        if (failure === "cancel") controller.abort();
        if (failure === "offline") client.isConnected = false;
        if (failure === "changed") host.serverId = "other";
        throw tooLarge;
      });
      const request = { ...planTimelineTailFetch(), signal: controller.signal };
      await expect(fetchAgentTimelineOnce(client, "demo", request)).rejects.toBeDefined();
      expect(calls).toHaveLength(1);
    }
  });

  it("stops auto-filling collapsed rows and accepts one manual page", async () => {
    let count = 0;
    const pagination = createHistoryStartPagination({
      initiallyVisible: false,
      read: () => ({
        distanceFromHistoryStart: 0, isUnderfilled: true, isReady: true,
        isLoadingOlderHistory: false, hasOlderHistory: true, progressKey: String(count),
      }),
      load: async () => {
        count++;
        return true;
      },
      changed: () => {},
      scheduleSettle: () => {},
    });
    const settle = async () => {
      for (let i = 0; i < 12; i++) {
        await Promise.resolve();
        if (pagination.state.status === "settling") pagination.settle();
        pagination.update();
      }
    };
    try {
      pagination.update();
      await settle();
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(3);
      expect(pagination.state.visible).toBe(true);
      const automatic = count;
      await settle();
      expect(count).toBe(automatic);
      if ("loadManual" in pagination && typeof pagination.loadManual === "function") {
        pagination.loadManual();
      } else {
        pagination.rearm();
      }
      await settle();
      expect(count).toBe(automatic + 1);
      pagination.reset(false);
      pagination.update();
      await settle();
      expect(count).toBe(automatic * 2 + 1);
    } finally {
      pagination.dispose();
    }
  });

  it("leaves the native plan unchanged", async () => {
    const { client, calls } = source();
    env.isWeb = false;
    try {
      const request = planTimelineTailFetch();
      await fetchAgentTimelineOnce(client, "demo", request);
      expect(calls).toEqual([request]);
    } finally {
      env.isWeb = true;
    }
  });
});
