import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { buildAgentStreamRenderModel } from "./model";
import {
  DEFAULT_WEB_PARTIAL_VIRTUALIZATION_THRESHOLD,
  MAX_MOUNTED_WEB_WINDOW_ITEMS,
} from "./web-virtualization";

function message(id: number): StreamItem {
  return {
    kind: "assistant_message",
    id: `row-${id}`,
    text: `row-${id}`,
    turnId: "running",
    timestamp: new Date(2026, 0, 1, 0, 0, id),
  };
}

describe("Workbench mobile web history", () => {
  const start = 4;
  const limit = DEFAULT_WEB_PARTIAL_VIRTUALIZATION_THRESHOLD;
  const tail = Array.from({ length: start + limit + MAX_MOUNTED_WEB_WINDOW_ITEMS }, (_, i) =>
    message(i),
  );
  const live = message(tail.length);
  const input = {
    isTurnActive: true,
    activeTurnStartedAt: tail[start]?.timestamp ?? null,
    tail,
    head: [live],
    historyStart: start,
    platform: "web" as const,
    isMobileBreakpoint: true,
  };

  it.each([true, false])(
    "bounds one long turn, preserving row identity and live output (compact %s)",
    (isMobileBreakpoint) => {
      const params = { ...input, isMobileBreakpoint };
      const { historyVirtualized, historyMounted, liveHead } =
        buildAgentStreamRenderModel(params).segments;
      expect(historyMounted).toHaveLength(MAX_MOUNTED_WEB_WINDOW_ITEMS);
      expect(historyVirtualized).toHaveLength(limit);
      const committed = [...historyVirtualized, ...historyMounted];
      committed.forEach((row, index) => expect(row).toBe(tail[index + start]));
      expect(liveHead).toHaveLength(1);
      expect(liveHead[0]).toBe(live);

      const tick = buildAgentStreamRenderModel({ ...params, head: [message(tail.length + 1)] });
      expect(tick.segments.historyMounted).toBe(historyMounted);
      expect(tick.segments.historyVirtualized).toBe(historyVirtualized);
    },
  );

  it("splits only after the existing threshold and never on native", () => {
    const short = { ...input, tail: tail.slice(0, start + limit) };
    const before = buildAgentStreamRenderModel(short).segments;
    expect(before.historyVirtualized).toHaveLength(0);
    expect(before.historyMounted).toHaveLength(limit);
    const after = buildAgentStreamRenderModel({
      ...input,
      tail: tail.slice(0, start + limit + 1),
    }).segments;
    expect(after.historyMounted).toHaveLength(MAX_MOUNTED_WEB_WINDOW_ITEMS);
    const native = buildAgentStreamRenderModel({ ...input, platform: "native" });
    expect(native.segments.historyVirtualized).toHaveLength(0);
    expect(native.segments.historyMounted).toHaveLength(tail.length - start);
  });
});
