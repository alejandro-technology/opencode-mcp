/**
 * Small SDK-shape helper shared by the servers infrastructure and the tasks
 * gateway adapters: every generated client call returns a `RequestResult`
 * whose `error` field carries the failure. Exactly one implementation keeps
 * cross-module imports acyclic.
 */
export function sdkResponseError(response: unknown): unknown {
  return typeof response === "object" && response !== null && "error" in response
    ? response.error
    : undefined;
}
