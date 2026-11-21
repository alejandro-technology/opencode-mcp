/**
 * Neutral, SDK-free observation contract for assistant messages.
 *
 * Usage aggregation only reads a small, optional subset of an assistant
 * message's INFO fields, so it must not depend on the OpenCode SDK's
 * `AssistantMessage` or on the legacy SDK adapter that currently exposes it.
 * The adapter keeps satisfying this shape structurally until the SDK layer is
 * extracted in a later phase.
 */
export type AssistantObservationInfo = {
  readonly id?: unknown;
  readonly parentID?: unknown;
  readonly providerID?: unknown;
  readonly modelID?: unknown;
  readonly cost?: unknown;
  readonly tokens?: unknown;
};

export type AssistantObservation<
  Info extends AssistantObservationInfo = AssistantObservationInfo,
  Part = unknown,
> = {
  readonly info: Info;
  readonly parts: readonly Part[];
};
