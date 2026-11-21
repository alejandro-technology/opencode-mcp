import { describe, expect, it, vi } from "vitest";
import { fetchWithDeadline } from "../../../../src/modules/servers/infrastructure/fetch-with-deadline.js";

describe("fetchWithDeadline", () => {
  it("performs a request and clears its deadline timer", async () => {
    const response = new Response("ok");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const result = await fetchWithDeadline(new Request("http://localhost"));
    expect(result).toBe(response);
    expect(fetch).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("aborts when the request signal is cancelled", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (request: Request) =>
          new Promise<Response>((_resolve, reject) => {
            request.signal.addEventListener("abort", () => reject(request.signal.reason), {
              once: true,
            });
          }),
      ),
    );
    const pending = fetchWithDeadline(
      new Request("http://localhost", { signal: controller.signal }),
    );
    controller.abort(new Error("caller cancelled"));
    await expect(pending).rejects.toThrow("caller cancelled");
    vi.unstubAllGlobals();
  });

  it("aborts requests that exceed the HTTP deadline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (request: Request) =>
          new Promise<Response>((_resolve, reject) => {
            request.signal.addEventListener("abort", () => reject(request.signal.reason), {
              once: true,
            });
          }),
      ),
    );
    const pending = fetchWithDeadline(new Request("http://localhost"));
    const rejection = expect(pending).rejects.toThrow("OpenCode request deadline exceeded");
    await vi.advanceTimersByTimeAsync(30_000);
    await rejection;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});
