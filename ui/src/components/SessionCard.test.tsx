import { test, expect, mock } from "bun:test";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import React from "react";
import { SessionCard } from "./SessionCard";
import { mockRun, mockRunEvents } from "../test/factories";
import type { NormalizedEvent } from "../types/shared";

// Sparkline wraps uPlot which needs a real canvas — mock it for component tests.
mock.module("./Sparkline", () => ({
  Sparkline: ({
    values,
    width,
    height,
  }: {
    values: number[];
    width?: number;
    height?: number;
  }) =>
    React.createElement("div", {
      "data-testid": "sparkline",
      "data-values": JSON.stringify(values),
      "data-width": width ?? 220,
      "data-height": height ?? 24,
    }),
}));

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <MemoryRouter
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      {children}
    </MemoryRouter>
  );
}

function renderCard(overrides: {
  run?: Partial<Parameters<typeof mockRun>[0]>;
  events?: NormalizedEvent[];
  selected?: boolean;
  pricingMode?: "per_token" | "subscription" | "unknown";
} = {}) {
  const run = mockRun(overrides.run);
  const onSelect = mock(() => {});
  const onSendMessage = mock(() => Promise.resolve());
  const result = render(
    <SessionCard
      run={run}
      events={overrides.events ?? mockRunEvents({ turns: 3 })}
      selected={overrides.selected ?? false}
      onSelect={onSelect}
      onSendMessage={onSendMessage}
      pricingMode={overrides.pricingMode ?? "per_token"}
    />,
    { wrapper: Wrapper },
  );
  return { run, onSelect, onSendMessage, ...result };
}

// ---------------------------------------------------------------------------
// Status & CSS classes
// ---------------------------------------------------------------------------
test("shows status text and elapsed time", () => {
  const run = mockRun({ status: "running" });
  renderCard({ run });
  expect(screen.getByText(/running/)).toBeTruthy();
  expect(screen.getByText(/\d+s/)).toBeTruthy();
});

test("adds selected class when selected", () => {
  const { container } = renderCard({ selected: true });
  expect(container.firstElementChild!.className).toMatch(/\bselected\b/);
});

test("omits selected class when not selected", () => {
  const { container } = renderCard({ selected: false });
  expect(container.firstElementChild!.className).not.toMatch(/\bselected\b/);
});

test("adds passed class for passed status", () => {
  const run = mockRun({ status: "passed" });
  const { container } = renderCard({ run });
  expect(container.firstElementChild!.className).toMatch(/\bpassed\b/);
});

test("adds failed class for failed status", () => {
  const run = mockRun({ status: "failed" });
  const { container } = renderCard({ run });
  expect(container.firstElementChild!.className).toMatch(/\bfailed\b/);
});

test("adds failed class for error status", () => {
  const run = mockRun({ status: "error" });
  const { container } = renderCard({ run });
  expect(container.firstElementChild!.className).toMatch(/\bfailed\b/);
});

test("harness class for codex", () => {
  const run = mockRun({ harness: "codex" });
  const { container } = renderCard({ run });
  expect(container.firstElementChild!.className).toMatch(/\bcodex\b/);
});

test("harness class for claude_code", () => {
  const run = mockRun({ harness: "claude_code" });
  const { container } = renderCard({ run });
  expect(container.firstElementChild!.className).toMatch(/\bclaude_code\b/);
});

// ---------------------------------------------------------------------------
// Cost display
// ---------------------------------------------------------------------------
test("per_token pricing shows 3-decimal dollar amount", () => {
  const run = mockRun({ costUsd: 0.034 });
  renderCard({ run, pricingMode: "per_token" });
  const counters = document.querySelector(".card-counters");
  expect(counters).toBeTruthy();
  expect(counters!.textContent).toMatch(/\$0\.034/);
});

test("subscription pricing shows label", () => {
  renderCard({ pricingMode: "subscription" });
  const counters = document.querySelector(".card-counters");
  expect(counters).toBeTruthy();
  expect(counters!.textContent).toMatch(/subscription/);
});

test("unknown pricing shows em dash", () => {
  renderCard({ pricingMode: "unknown" });
  const counters = document.querySelector(".card-counters");
  expect(counters).toBeTruthy();
  expect(counters!.textContent).toMatch(/—/);
});

// ---------------------------------------------------------------------------
// Counters
// ---------------------------------------------------------------------------
test("renders turn count from run.turns", () => {
  const run = mockRun({ turns: 7, inputTokens: 0, outputTokens: 0 });
  renderCard({ run, events: [] });
  expect(screen.getByText(/turn 7/)).toBeTruthy();
});

test("renders formatted token counts", () => {
  const run = mockRun({ inputTokens: 2500, outputTokens: 800 });
  renderCard({ run, events: [] });
  expect(screen.getByText(/2\.5k\/800/)).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Skill line
// ---------------------------------------------------------------------------
test("shows skill line when latestSkill is set", () => {
  // mockRunEvents injects skill_invoked on turn 2
  const events = mockRunEvents({ turns: 2 });
  renderCard({ events });
  const skillLine = document.querySelector(".skill-line");
  expect(skillLine).toBeTruthy();
  expect(skillLine!.textContent).toMatch(/skills/);
  expect(skillLine!.textContent).toMatch(/test-driven-development/);
});

test("hides skill line when no skill invoked", () => {
  const events: NormalizedEvent[] = [
    { t: "session_init", sessionId: "s1", ts: Date.now() },
    { t: "segment_start", seq: 1, kind: "initial", ts: Date.now() + 1 },
    { t: "turn_start", turn: 1, ts: Date.now() + 2 },
    {
      t: "usage",
      input: 100,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      ts: Date.now() + 3,
    },
  ];
  renderCard({ events });
  expect(screen.queryByText(/skills/)).toBeNull();
});

// ---------------------------------------------------------------------------
// Tail line
// ---------------------------------------------------------------------------
test("tail line shows text from assistant_text", () => {
  const events: NormalizedEvent[] = [
    { t: "session_init", sessionId: "s1", ts: Date.now() },
    { t: "segment_start", seq: 1, kind: "initial", ts: Date.now() + 1 },
    { t: "turn_start", turn: 1, ts: Date.now() + 2 },
    {
      t: "assistant_text",
      turn: 1,
      textDelta: "Let me fix that.",
      ts: Date.now() + 3,
    },
    {
      t: "usage",
      input: 100,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      ts: Date.now() + 4,
    },
  ];
  renderCard({ events });
  expect(screen.getByText("Let me fix that.")).toBeTruthy();
});

test("tail line shows idle when no text or tool call", () => {
  const events: NormalizedEvent[] = [
    { t: "session_init", sessionId: "s1", ts: Date.now() },
    { t: "segment_start", seq: 1, kind: "initial", ts: Date.now() + 1 },
  ];
  renderCard({ events });
  expect(screen.getByText("(idle)")).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Sparklines receive derived series data
// ---------------------------------------------------------------------------
test("renders two sparkline elements with bucketed data", () => {
  const events = mockRunEvents({ turns: 2 });
  renderCard({ events });
  const sparklines = screen.getAllByTestId("sparkline");
  expect(sparklines.length).toBe(2);

  // First sparkline = tokensPerSec, second = toolCallsPerTick
  const tokensData: number[] = JSON.parse(sparklines[0].getAttribute("data-values")!);
  const callsData: number[] = JSON.parse(sparklines[1].getAttribute("data-values")!);

  expect(tokensData.length).toBe(60);
  expect(callsData.length).toBe(60);
  expect(tokensData.some((v) => v > 0)).toBe(true);
  expect(callsData.some((v) => v > 0)).toBe(true);
});

test("sparkline width/height props are passed", () => {
  renderCard({ events: mockRunEvents({ turns: 1 }) });
  const sparklines = screen.getAllByTestId("sparkline");
  expect(sparklines[0].getAttribute("data-width")).toBe("220");
  expect(sparklines[0].getAttribute("data-height")).toBe("20");
});

// ---------------------------------------------------------------------------
// ToolStrip
// ---------------------------------------------------------------------------
test("renders tool badges from events", () => {
  renderCard({ events: mockRunEvents({ turns: 3 }) });
  // First turn has Read, second has Edit, third may have Bash or Grep
  expect(screen.getByText("Read")).toBeTruthy();
});

// ---------------------------------------------------------------------------
// Message input
// ---------------------------------------------------------------------------
test("message input is enabled when run is running", () => {
  const run = mockRun({ status: "running" });
  renderCard({ run });
  const input = screen.getByPlaceholderText(
    "message this session…",
  ) as HTMLInputElement;
  expect(input.disabled).toBe(false);
});

test("message input is disabled when run is terminal", () => {
  const run = mockRun({ status: "passed" });
  renderCard({ run });
  const input = screen.getByPlaceholderText(
    "message this session…",
  ) as HTMLInputElement;
  expect(input.disabled).toBe(true);
});

test("send button is disabled when run is terminal", () => {
  const run = mockRun({ status: "failed" });
  renderCard({ run });
  const btn = screen.getByText("send") as HTMLButtonElement;
  expect(btn.disabled).toBe(true);
});

test("send button is disabled when message is empty", () => {
  const run = mockRun({ status: "running" });
  renderCard({ run });
  const btn = screen.getByText("send") as HTMLButtonElement;
  expect(btn.disabled).toBe(true);
});

test("send button is enabled when message is non-empty and run is running", () => {
  const run = mockRun({ status: "running" });
  renderCard({ run });
  const input = screen.getByPlaceholderText(
    "message this session…",
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "hello" } });
  const btn = screen.getByText("send") as HTMLButtonElement;
  expect(btn.disabled).toBe(false);
});

// ---------------------------------------------------------------------------
// Send behavior
// ---------------------------------------------------------------------------
test("clicking send calls onSendMessage and clears input", async () => {
  const run = mockRun({ status: "running" });
  const { onSendMessage } = renderCard({ run });
  const input = screen.getByPlaceholderText(
    "message this session…",
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "please fix" } });
  await act(async () => {
    fireEvent.click(screen.getByText("send"));
  });
  expect(onSendMessage).toHaveBeenCalledWith("please fix");
  expect(input.value).toBe("");
});

test("hitting Enter sends the message", async () => {
  const run = mockRun({ status: "running" });
  const { onSendMessage } = renderCard({ run });
  const input = screen.getByPlaceholderText(
    "message this session…",
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "fix it" } });
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
  });
  expect(onSendMessage).toHaveBeenCalledWith("fix it");
});

test("send does nothing when interactive but message empty", () => {
  const run = mockRun({ status: "running" });
  const { onSendMessage } = renderCard({ run });
  fireEvent.click(screen.getByText("send"));
  expect(onSendMessage).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------------------
// Click handling
// ---------------------------------------------------------------------------
test("clicking card body calls onSelect", () => {
  const { container, onSelect } = renderCard();
  fireEvent.click(container.firstElementChild!);
  expect(onSelect).toHaveBeenCalledTimes(1);
});

test("clicking header link does not call onSelect", () => {
  const run = mockRun();
  const { onSelect } = renderCard({ run });
  fireEvent.click(screen.getByText(new RegExp(`${run.harness}`)));
  expect(onSelect).not.toHaveBeenCalled();
});

test("clicking message area does not call onSelect", () => {
  const { onSelect } = renderCard();
  fireEvent.click(screen.getByPlaceholderText("message this session…"));
  expect(onSelect).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------------------
// Harness/model display
// ---------------------------------------------------------------------------
test("header link targets run detail page", () => {
  const run = mockRun({ harness: "claude_code", modelId: "claude-sonnet-4-6" });
  renderCard({ run });
  const link = screen.getByText(/claude-sonnet-4-6/).closest("a");
  expect(link).toBeTruthy();
  expect(link!.getAttribute("href")).toBe(`/runs/${run.matrixRunId}/${run.id}`);
});
