import { test, expect } from "bun:test";
import { deriveSeries } from "./useDerivedSeries";
import { mockRunEvents } from "../test/factories";
import type { NormalizedEvent } from "../types/shared";

const BASE = 1700000000000;

// Helpers to build events at known offsets from BASE (in seconds)
function ts(offsetS: number): number {
  return BASE + offsetS * 1000;
}

function usageEvent(overrides: Partial<Extract<NormalizedEvent, { t: "usage" }>> = {}): NormalizedEvent {
  return {
    t: "usage",
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    ts: BASE,
    ...overrides,
  };
}

function toolCallEvent(overrides: Partial<Extract<NormalizedEvent, { t: "tool_call" }>> = {}): NormalizedEvent {
  return {
    t: "tool_call",
    turn: 1,
    toolName: "Read",
    argsPreview: "file.ts",
    ts: BASE,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Empty / undefined
// ---------------------------------------------------------------------------
test("empty events array returns zeros", () => {
  const s = deriveSeries([], BASE);
  expect(s.tokensPerSec.every((v) => v === 0)).toBe(true);
  expect(s.toolCallsPerTick.every((v) => v === 0)).toBe(true);
  expect(s.inputTokens).toBe(0);
  expect(s.outputTokens).toBe(0);
  expect(s.cost).toBe(0);
  expect(s.turns).toBe(0);
  expect(s.toolNames).toEqual([]);
  expect(s.latestSkill).toBeNull();
  expect(s.latestTail).toBeNull();
  expect(s.hasSegmentEnd).toBe(false);
});

test("undefined events returns zeros", () => {
  const s = deriveSeries(undefined, BASE);
  expect(s.tokensPerSec.every((v) => v === 0)).toBe(true);
  expect(s.inputTokens).toBe(0);
});

// ---------------------------------------------------------------------------
// Bucketing
// ---------------------------------------------------------------------------
test("single usage event lands in correct bucket", () => {
  // now = BASE, event at BASE → age 0s → bucket 59 (newest)
  const s = deriveSeries([usageEvent({ input: 10, output: 5, ts: BASE })], BASE);
  // total tokens = 15, should be in bucket 59
  expect(s.tokensPerSec[59]).toBe(15);
  expect(s.inputTokens).toBe(10);
  expect(s.outputTokens).toBe(5);
});

test("event 30s ago lands mid-window", () => {
  // now = BASE + 30s, event at BASE → age 30s → bucket 59-30 = 29
  const s = deriveSeries([usageEvent({ input: 1, output: 2, ts: BASE })], BASE + 30_000);
  expect(s.tokensPerSec[29]).toBe(3);
});

test("event older than 60s clamps to bucket 0", () => {
  const s = deriveSeries([usageEvent({ input: 1, output: 1, ts: BASE })], BASE + 120_000);
  expect(s.tokensPerSec[0]).toBe(2);
});

test("event in the future clamps to bucket 59", () => {
  const s = deriveSeries([usageEvent({ input: 5, output: 5, ts: BASE + 10_000 })], BASE);
  expect(s.tokensPerSec[59]).toBe(10);
});

test("multiple events aggregate into same bucket", () => {
  const events: NormalizedEvent[] = [
    usageEvent({ input: 10, output: 5, ts: BASE }),
    usageEvent({ input: 20, output: 10, ts: BASE }),
  ];
  const s = deriveSeries(events, BASE);
  expect(s.tokensPerSec[59]).toBe(45); // 15 + 30
  expect(s.inputTokens).toBe(30);
  expect(s.outputTokens).toBe(15);
});

// ---------------------------------------------------------------------------
// Tool calls bucketing
// ---------------------------------------------------------------------------
test("tool calls are bucketed per tick", () => {
  const events: NormalizedEvent[] = [
    toolCallEvent({ toolName: "Read", argsPreview: "a.ts", ts: BASE }),
    toolCallEvent({ toolName: "Edit", argsPreview: "b.ts", ts: BASE }),
    toolCallEvent({ toolName: "Bash", argsPreview: "test", ts: ts(10) }),
  ];
  // now = ts(10) so first two events are 10s old → bucket 49, last is 0s old → bucket 59
  const s = deriveSeries(events, ts(10));
  expect(s.toolCallsPerTick[49]).toBe(2);
  expect(s.toolCallsPerTick[59]).toBe(1);
});

// ---------------------------------------------------------------------------
// toolNames tracking (last 12)
// ---------------------------------------------------------------------------
test("toolNames tracks all tools, caps at 12", () => {
  const events: NormalizedEvent[] = [];
  for (let i = 0; i < 15; i++) {
    events.push(toolCallEvent({ toolName: `tool_${i}`, ts: BASE + i * 1000 }));
  }
  const s = deriveSeries(events, BASE + 15_000);
  expect(s.toolNames.length).toBe(12);
  // Should keep the LAST 12
  expect(s.toolNames[0]).toBe("tool_3");
  expect(s.toolNames[11]).toBe("tool_14");
});

// ---------------------------------------------------------------------------
// latestTail precedence (tool_call sets, assistant_text overwrites)
// ---------------------------------------------------------------------------
test("latestTail from tool_call", () => {
  const s = deriveSeries([toolCallEvent({ toolName: "Write", argsPreview: "out.txt" })], BASE);
  expect(s.latestTail).toBe("Write: out.txt");
});

test("latestTail from assistant_text overwrites tool_call", () => {
  const events: NormalizedEvent[] = [
    toolCallEvent({ toolName: "Read", argsPreview: "in.txt", ts: BASE }),
    {
      t: "assistant_text",
      turn: 1,
      textDelta: "The file contains the configuration we need.",
      ts: BASE + 1,
    },
  ];
  const s = deriveSeries(events, BASE + 1);
  expect(s.latestTail).toBe("The file contains the configuration we need.");
});

test("latestTail assistant_text truncated to first line and 120 chars", () => {
  const longLine = "A".repeat(200);
  const events: NormalizedEvent[] = [
    {
      t: "assistant_text",
      turn: 1,
      textDelta: `first line\nsecond line with more detail`,
      ts: BASE,
    },
  ];
  const s = deriveSeries(events, BASE);
  expect(s.latestTail).toBe("first line");
  // With a long single line
  const s2 = deriveSeries(
    [{ t: "assistant_text", turn: 1, textDelta: longLine, ts: BASE }],
    BASE,
  );
  expect(s2.latestTail!.length).toBe(120);
});

// ---------------------------------------------------------------------------
// Skill tracking
// ---------------------------------------------------------------------------
test("latestSkill tracks most recent skill_invoked", () => {
  const events: NormalizedEvent[] = [
    { t: "skill_invoked", skillName: "superpowers:brainstorming", ts: BASE },
    { t: "skill_invoked", skillName: "superpowers:test-driven-development", ts: BASE + 1 },
  ];
  const s = deriveSeries(events, BASE + 1);
  expect(s.latestSkill).toBe("superpowers:test-driven-development");
});

// ---------------------------------------------------------------------------
// Turn counting
// ---------------------------------------------------------------------------
test("turns counted from turn_start events", () => {
  const events: NormalizedEvent[] = [
    { t: "turn_start", turn: 1, ts: BASE },
    { t: "turn_start", turn: 2, ts: BASE + 1 },
    { t: "turn_start", turn: 3, ts: BASE + 2 },
  ];
  const s = deriveSeries(events, BASE + 2);
  expect(s.turns).toBe(3);
});

// ---------------------------------------------------------------------------
// Segment end
// ---------------------------------------------------------------------------
test("hasSegmentEnd false without segment_end event", () => {
  const s = deriveSeries([usageEvent()], BASE);
  expect(s.hasSegmentEnd).toBe(false);
});

test("hasSegmentEnd true with segment_end event", () => {
  const events: NormalizedEvent[] = [
    usageEvent(),
    { t: "segment_end", seq: 1, ts: BASE + 1 },
  ];
  const s = deriveSeries(events, BASE + 1);
  expect(s.hasSegmentEnd).toBe(true);
});

// ---------------------------------------------------------------------------
// Cost accumulation
// ---------------------------------------------------------------------------
test("cost accumulates from usage events", () => {
  const events: NormalizedEvent[] = [
    usageEvent({ costUsd: 0.005, ts: BASE }),
    usageEvent({ costUsd: 0.003, ts: BASE }),
    usageEvent({ ts: BASE }), // no costUsd → not added
  ];
  const s = deriveSeries(events, BASE);
  expect(s.cost).toBe(0.008);
});

// ---------------------------------------------------------------------------
// Full mock run integration
// ---------------------------------------------------------------------------
test("full mock run produces non-empty sparkline data", () => {
  const events = mockRunEvents({ turns: 6, spreadS: 40 });
  const lastTs = events[events.length - 1].ts;
  const s = deriveSeries(events, lastTs);

  // Tokens should be non-zero in some buckets
  expect(s.tokensPerSec.some((v) => v > 0)).toBe(true);
  // Tool calls should be non-zero in some buckets
  expect(s.toolCallsPerTick.some((v) => v > 0)).toBe(true);
  // Totals should match event counts
  expect(s.turns).toBe(6);
  expect(s.inputTokens).toBeGreaterThan(0);
  expect(s.outputTokens).toBeGreaterThan(0);
  expect(s.cost).toBeGreaterThan(0);
  expect(s.hasSegmentEnd).toBe(true);
  expect(s.toolNames.length).toBeGreaterThan(0);
});

test("mock run events all have monotonic timestamps", () => {
  const events = mockRunEvents({ turns: 4 });
  for (let i = 1; i < events.length; i++) {
    expect(events[i].ts).toBeGreaterThanOrEqual(events[i - 1].ts);
  }
});

test("mock run with spreadS=0 has all events at same second", () => {
  const events = mockRunEvents({ turns: 2, spreadS: 0 });
  const s = deriveSeries(events, events[events.length - 1].ts);
  // All tokens should land in the same bucket (59)
  const nonZero = s.tokensPerSec.filter((v) => v > 0);
  expect(nonZero.length).toBe(1);
});

// ---------------------------------------------------------------------------
// Window boundary: exactly 60 buckets
// ---------------------------------------------------------------------------
test("tokensPerSec always has exactly 60 buckets", () => {
  const s = deriveSeries(mockRunEvents({ turns: 1 }), BASE);
  expect(s.tokensPerSec.length).toBe(60);
  expect(s.toolCallsPerTick.length).toBe(60);
});

// ---------------------------------------------------------------------------
// Non-usage / non-tool events are ignored in bucketing (but may set flags)
// ---------------------------------------------------------------------------
test("message_inject and error events do not affect token/tool buckets", () => {
  const events: NormalizedEvent[] = [
    usageEvent({ input: 10, output: 5, ts: BASE }),
    {
      t: "message_inject",
      source: "user",
      mode: "broadcast",
      text: "please fix the bug",
      ts: BASE + 1,
    },
    { t: "message_delivered", ts: BASE + 2 },
    { t: "error", message: "transient network error", ts: BASE + 3 },
  ];
  const s = deriveSeries(events, BASE + 3);
  expect(s.inputTokens).toBe(10);
  expect(s.outputTokens).toBe(5);
  expect(s.turns).toBe(0);
});
