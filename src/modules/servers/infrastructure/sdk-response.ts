/**
 * Small SDK-shape helper shared by the servers infrastructure and legacy
 * consumers: every generated client call returns a `RequestResult` whose
 * `error` field carries the failure. Exactly one implementation, imported from
 * both sides, keeps the legacy `modules/shared/opencode-client.ts` from being
 * a cycle edge into the servers module.
 */
export function sdkResponseError(response: unknown): unknown {
  return typeof response === "object" && response !== null && "error" in response
    ? response.error
    : undefined;
}
