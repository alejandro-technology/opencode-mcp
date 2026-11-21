/**
 * Prompt dispatch classification.
 *
 * The SDK's promptAsync is fire-and-forget: a definite HTTP 4xx means the
 * prompt was rejected, while transport throws and 5xx-shaped failures leave
 * the outcome unknown. Moved here from legacy `shared/prompt-dispatch.ts`
 * (Fase 6C) with identical semantics.
 */
import type { PromptDispatchOutcome } from "../application/dispatch-ports.js";

function responseStatus(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null || !("response" in value)) return undefined;
  const response = value.response;
  if (typeof response !== "object" || response === null || !("status" in response))
    return undefined;
  return typeof response.status === "number" ? response.status : undefined;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error)
    return String(error.message);
  return String(error);
}

export async function sendPromptAndClassify(
  dispatch: () => Promise<unknown>,
): Promise<PromptDispatchOutcome> {
  try {
    const response = await dispatch();
    if (
      typeof response !== "object" ||
      response === null ||
      !("error" in response) ||
      !response.error
    )
      return { state: "accepted" };

    const status = responseStatus(response);
    const error = errorMessage(response.error);
    if (status !== undefined && status >= 400 && status < 500)
      return { state: "rejected", status, error };
    return { state: "uncertain", ...(status === undefined ? {} : { status }), error };
  } catch (error) {
    return { state: "uncertain", error: errorMessage(error) };
  }
}
