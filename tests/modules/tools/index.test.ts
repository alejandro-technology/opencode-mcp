import { afterEach, describe, expect, it, vi } from "vitest";
import { registerTools } from "../../../src/modules/tools/index.js";
import { createFakeMcpServer } from "../../../src/test-utils/fake-mcp-server.js";

describe("registerTools", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("registers every opencode tool", () => {
    const fake = createFakeMcpServer();

    registerTools(fake.server);

    const names = fake.registerTool.mock.calls.map((call) => call[0]);
    expect(names).toEqual([
      "opencode_start_server",
      "opencode_stop_server",
      "opencode_list_agents",
      "opencode_list_servers",
      "opencode_start_task",
      "opencode_get_task_status",
      "opencode_get_task_result",
      "opencode_wait_for_task",
      "opencode_continue_task",
      "opencode_cancel_task",
      "opencode_cleanup_workspace",
    ]);
  });

  it("registers no opencode_* tools at terminal delegation depth", () => {
    vi.stubEnv("OPENCODE_MCP_DEPTH", "1");
    vi.stubEnv("OPENCODE_MCP_MAX_DELEGATION_DEPTH", "1");
    const fake = createFakeMcpServer();

    registerTools(fake.server);

    expect(fake.registerTool).not.toHaveBeenCalled();
  });

  it("wires the stop tool with the tasks-module observer drain", async () => {
    const fake = createFakeMcpServer();
    registerTools(fake.server);

    const stopCall = fake.registerTool.mock.calls.find(
      (call) => call[0] === "opencode_stop_server",
    );
    if (!stopCall) throw new Error("opencode_stop_server was not registered");
    const result = await (stopCall[2] as (args: unknown) => unknown)({ server_id: "missing" });

    expect(result).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            server_id: "missing",
            status: "not_found",
            message:
              "server_id is not registered in this MCP process; only ids returned by opencode_start_server can be stopped here",
          }),
        },
      ],
    });
  });
});
