/**
 * Delegation depth context injected into every dispatched task prompt.
 *
 * Depth and chain come from the MCP process environment (propagated when a
 * parent spawns its OpenCode server), never from the agent itself, so the
 * prompt can show the real nesting level and whether this task is terminal.
 */
import {
  getDelegationChain,
  getDelegationDepth,
  getMaxDelegationDepth,
} from "../../platform/index.js";

export interface DelegationPromptContext {
  depth: number;
  maxDepth: number;
  chain: string[];
  terminal: boolean;
}

/** Compute the context for a task dispatched through `targetServerId`. */
export function delegationContextFor(targetServerId: string): DelegationPromptContext {
  const depth = getDelegationDepth() + 1;
  const maxDepth = getMaxDelegationDepth();
  const chain = [...getDelegationChain(), targetServerId];
  return { depth, maxDepth, chain, terminal: depth >= maxDepth };
}

function renderChain(chain: string[]): string {
  return chain
    .map((serverId, index) => (index === chain.length - 1 ? `${serverId} (you)` : serverId))
    .join(" -> ");
}

/** Append the delegation context block to the caller's prompt. */
export function renderDelegatedPrompt(prompt: string, context: DelegationPromptContext): string {
  const guidance = context.terminal
    ? `You are at the maximum delegation depth (${context.maxDepth}); opencode_* tools are disabled for this task. Do not delegate to subagents or call opencode_* tools; perform the task directly.`
    : `Delegation is permitted only if strictly necessary and never beyond the maximum delegation depth (${context.maxDepth}).`;
  return [
    prompt,
    "",
    "[opencode-mcp delegation context]",
    `delegation_depth: ${context.depth}`,
    `max_delegation_depth: ${context.maxDepth}`,
    `chain: ${renderChain(context.chain)}`,
    guidance,
    "[/opencode-mcp delegation context]",
  ].join("\n");
}

/** Convenience wrapper computing the context and rendering it around `prompt`. */
export function injectDelegationContext(prompt: string, targetServerId: string): string {
  return renderDelegatedPrompt(prompt, delegationContextFor(targetServerId));
}
