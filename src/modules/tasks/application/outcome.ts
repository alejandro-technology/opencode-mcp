/** Presentation-neutral outcome of a task query use case. */
export type TaskToolOutcome = {
  kind: "result" | "error";
  payload: Record<string, unknown>;
};

export function result(payload: Record<string, unknown>): TaskToolOutcome {
  return { kind: "result", payload };
}

export function error(payload: Record<string, unknown>): TaskToolOutcome {
  return { kind: "error", payload };
}
