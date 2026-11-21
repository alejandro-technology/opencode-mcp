import { beforeEach, describe, expect, it } from "vitest";
import { registerTask, removeTask } from "../../../../src/modules/tasks/index.js";
import {
  observeRun,
  resetRunObserversForTests,
  stopRunObservers,
} from "../../../../src/modules/tasks/infrastructure/run-observer.js";

describe("wired run observer adapters", () => {
  beforeEach(() => {
    resetRunObserversForTests();
  });

  it("drains an empty registry through the wired shutdown adapter", async () => {
    expect(await stopRunObservers()).toBe(true);
  });

  it("ignores unknown tasks through the wired observe adapter", () => {
    expect(() => observeRun("wired-missing", "run-wired-missing")).not.toThrow();
  });

  it("wires store, gateway and verification ports around the registry", async () => {
    registerTask({ taskId: "wired-task", serverId: "srv-untracked", sessionId: "s1" });
    observeRun("wired-task", "run-wired-task");
    // No tracked server: the observation loop counts repeated failures; stop
    // the observer synchronously instead of waiting for the retry budget.
    expect(await stopRunObservers()).toBe(true);
    removeTask("wired-task");
    resetRunObserversForTests();
  });
});
