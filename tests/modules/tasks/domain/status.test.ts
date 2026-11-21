import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionParts } from "../../../../src/modules/tasks/domain/observation.js";
import {
  buildProgress,
  deriveAssistantTurnStatus,
  hasWork,
  isTerminalTaskStatus,
} from "../../../../src/modules/tasks/domain/status.js";

describe("isTerminalTaskStatus", () => {
  it.each(["completed", "failed", "empty", "cancelled", "error"])("recognizes %s", (status) => {
    expect(isTerminalTaskStatus(status)).toBe(true);
  });

  it("keeps pending and running non-terminal", () => {
    expect(isTerminalTaskStatus("pending")).toBe(false);
    expect(isTerminalTaskStatus("running")).toBe(false);
  });
});

describe("deriveAssistantTurnStatus", () => {
  it("maps a missing turn to pending", () => {
    expect(deriveAssistantTurnStatus(undefined)).toEqual({ status: "pending" });
  });

  it("reports a terminal tool error instead of successful work", () => {
    const entry = {
      info: { time: { completed: 42 } },
      parts: [
        {
          type: "tool",
          tool: "bash",
          state: { status: "error", error: "permission denied", input: {} },
        },
      ],
    };
    expect(deriveAssistantTurnStatus(entry as never)).toEqual({
      status: "failed",
      error: "bash failed: permission denied",
    });
  });

  it("stringifies whatever the failed tool carried as its error", () => {
    const entry = {
      info: { time: { completed: 42 } },
      parts: [{ type: "tool", tool: "bash", state: { status: "error", error: 42 } }],
    };
    expect(deriveAssistantTurnStatus(entry as never)).toEqual({
      status: "failed",
      error: "bash failed: 42",
    });
  });
});

describe("buildProgress across a whole session", () => {
  it("reads the snippet from the latest turn and the evidence from every turn", () => {
    const earlier = [
      { type: "tool", tool: "edit", state: { status: "completed", input: { filePath: "a.ts" } } },
    ];
    const latest = [{ type: "text", text: "DONE" }];
    const progress = buildProgress(latest as never, [...earlier, ...latest] as never);
    expect(progress.text_snippet).toBe("DONE");
    expect(progress.mutating_tool_calls).toBe(1);
    expect(progress.files_touched).toEqual(["a.ts"]);
  });

  it("still reports the in-flight tool from the latest turn only", () => {
    const earlier = [
      { type: "tool", tool: "read", state: { status: "completed", input: { filePath: "a.ts" } } },
    ];
    const latest = [{ type: "tool", tool: "write", state: { status: "running", input: {} } }];
    const progress = buildProgress(latest as never, [...earlier, ...latest] as never);
    expect(progress.current_tool).toBe("write");
    expect(progress.current_tool_status).toBe("running");
    expect(progress.tool_calls_completed).toBe(1);
  });

  it("defaults the session view to the latest turn when no session parts are given", () => {
    const parts = [
      { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "a.ts" } } },
    ];
    expect(buildProgress(parts as never).files_touched).toEqual(["a.ts"]);
  });
});

describe("sessionParts", () => {
  it("flattens every assistant entry's parts, oldest first", () => {
    const entries = [
      { info: {}, parts: [{ type: "text", text: "one" }] },
      { info: {}, parts: [{ type: "text", text: "two" }] },
    ];
    expect(sessionParts(entries as never)).toEqual([
      { type: "text", text: "one" },
      { type: "text", text: "two" },
    ]);
  });
});

describe("hasWork", () => {
  it("is false for no parts at all", () => {
    expect(hasWork([])).toBe(false);
  });

  it("is false for text parts that are only whitespace", () => {
    expect(hasWork([{ type: "text", text: "  \n\t " }] as never)).toBe(false);
  });

  it("is true for text parts with real content", () => {
    expect(hasWork([{ type: "text", text: "ok" }] as never)).toBe(true);
  });

  it("is true for a tool part even with no text, whatever its status", () => {
    expect(hasWork([{ type: "tool", tool: "write", state: { status: "error" } }] as never)).toBe(
      true,
    );
  });

  it("ignores part types that are neither text nor tool", () => {
    expect(hasWork([{ type: "step-start" }] as never)).toBe(false);
  });
});

describe("buildProgress", () => {
  it("counts mutating tool calls and collects the files they touched", () => {
    const parts = [
      { type: "tool", tool: "read", state: { status: "completed", input: { filePath: "a.ts" } } },
      { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "b.ts" } } },
      { type: "tool", tool: "edit", state: { status: "completed", input: { filePath: "c.ts" } } },
      {
        type: "tool",
        tool: "apply_patch",
        state: { status: "completed", input: { filePath: "d.ts" } },
      },
      { type: "tool", tool: "bash", state: { status: "completed", input: { command: "ls" } } },
    ];
    const progress = buildProgress(parts as never);
    expect(progress.tool_calls_completed).toBe(5);
    // `read` is not mutating; `bash` is, but names no path.
    expect(progress.mutating_tool_calls).toBe(4);
    expect(progress.files_touched).toEqual(["b.ts", "c.ts", "d.ts"]);
  });

  it("deduplicates repeated file paths", () => {
    const parts = [
      { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "a.ts" } } },
      { type: "tool", tool: "edit", state: { status: "completed", input: { filePath: "a.ts" } } },
    ];
    const progress = buildProgress(parts as never);
    expect(progress.mutating_tool_calls).toBe(2);
    expect(progress.files_touched).toEqual(["a.ts"]);
  });

  it("ignores a mutating call whose filePath is missing, empty, or not a string", () => {
    const parts = [
      { type: "tool", tool: "write", state: { status: "completed", input: {} } },
      { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "" } } },
      { type: "tool", tool: "edit", state: { status: "completed", input: { filePath: 42 } } },
    ];
    const progress = buildProgress(parts as never);
    expect(progress.mutating_tool_calls).toBe(3);
    expect(progress.files_touched).toEqual([]);
  });

  it("does not count a mutating call that has not completed", () => {
    const parts = [
      { type: "tool", tool: "write", state: { status: "running", input: { filePath: "a.ts" } } },
    ];
    const progress = buildProgress(parts as never);
    expect(progress.mutating_tool_calls).toBe(0);
    expect(progress.files_touched).toEqual([]);
  });

  it("concatenates text parts and truncates the snippet to the last ~500 chars", () => {
    const longText = "a".repeat(300) + "b".repeat(300);
    const parts = [
      { type: "text", text: "a".repeat(300) },
      { type: "text", text: "b".repeat(300) },
    ];
    const progress = buildProgress(parts as never);
    expect(progress.text_snippet).toBe(longText.slice(-500));
    expect(progress.text_snippet.length).toBe(500);
    expect(progress.tool_calls_completed).toBe(0);
  });

  it("counts completed tool parts and tracks the last running/pending tool", () => {
    const parts = [
      { type: "tool", tool: "read", state: { status: "completed" } },
      { type: "tool", tool: "grep", state: { status: "completed" } },
      { type: "tool", tool: "edit", state: { status: "pending" } },
      { type: "tool", tool: "write", state: { status: "running" } },
    ];
    const progress = buildProgress(parts as never);
    expect(progress.tool_calls_completed).toBe(2);
    expect(progress.current_tool).toBe("write");
    expect(progress.current_tool_status).toBe("running");
  });

  it("ignores error tool parts and leaves current_tool undefined when nothing is running/pending", () => {
    const parts = [{ type: "tool", tool: "bash", state: { status: "error" } }];
    const progress = buildProgress(parts as never);
    expect(progress.tool_calls_completed).toBe(0);
    expect(progress.current_tool).toBeUndefined();
    expect(progress.current_tool_status).toBeUndefined();
  });

  it("ignores part types that are neither text nor tool", () => {
    const parts = [{ type: "step-start" }];
    const progress = buildProgress(parts as never);
    expect(progress).toEqual({
      text_snippet: "",
      tool_calls_completed: 0,
      mutating_tool_calls: 0,
      files_touched: [],
    });
  });

  it("returns an empty snippet when there are no parts", () => {
    const progress = buildProgress([]);
    expect(progress).toEqual({
      text_snippet: "",
      tool_calls_completed: 0,
      mutating_tool_calls: 0,
      files_touched: [],
    });
  });

  it("treats a text part without text content as empty", () => {
    const progress = buildProgress([{ type: "text" }] as never);
    expect(progress.text_snippet).toBe("");
  });
});

describe("buildProgress current tool elapsed", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const runningTool = (fields: Record<string, unknown> = {}) => [
    {
      type: "tool",
      tool: "bash",
      state: { status: "running", input: {} },
      ...fields,
    },
  ];

  it("starts at zero on first observation and grows while the same tool stays in flight", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const parts = runningTool({ id: "part-1", callID: "call-1" });
    const first = buildProgress(parts as never, parts as never, "elapsed-same");
    expect(first.current_tool_elapsed_ms).toBe(0);
    vi.setSystemTime(4_000);
    const second = buildProgress(parts as never, parts as never, "elapsed-same");
    expect(second.current_tool_elapsed_ms).toBe(3_000);
  });

  it("starts a new clock when the in-flight tool changes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const first = runningTool({ id: "part-1", callID: "call-1" });
    buildProgress(first as never, first as never, "elapsed-change");
    vi.setSystemTime(3_000);
    const second = runningTool({ id: "part-2", callID: "call-2" });
    const changed = buildProgress(second as never, second as never, "elapsed-change");
    expect(changed.current_tool_elapsed_ms).toBe(0);
    vi.setSystemTime(3_500);
    const third = buildProgress(second as never, second as never, "elapsed-change");
    expect(third.current_tool_elapsed_ms).toBe(500);
  });

  it("falls back to the part id, then the tool name, when callID is absent", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const byId = runningTool({ id: "part-id" });
    expect(
      buildProgress(byId as never, byId as never, "elapsed-no-callid").current_tool_elapsed_ms,
    ).toBe(0);
    const byTool = runningTool();
    expect(
      buildProgress(byTool as never, byTool as never, "elapsed-no-id").current_tool_elapsed_ms,
    ).toBe(0);
  });

  it("clears the clock when nothing is in flight and restarts it on the next tool", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const running = runningTool({ callID: "call-idle" });
    buildProgress(running as never, running as never, "elapsed-idle");
    vi.setSystemTime(2_000);
    const idle = [{ type: "text", text: "thinking" }];
    const cleared = buildProgress(idle as never, idle as never, "elapsed-idle");
    expect(cleared.current_tool_elapsed_ms).toBeUndefined();
    vi.setSystemTime(5_000);
    const restarted = buildProgress(running as never, running as never, "elapsed-idle");
    expect(restarted.current_tool_elapsed_ms).toBe(0);
  });
});
