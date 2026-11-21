/**
 * Fetch wrapper shared by every OpenCode client this module builds: mirrors the
 * caller's abort signal onto an inner request and enforces a hard request
 * deadline, because a hung HTTP call would otherwise wedge a run observer or
 * permission responder forever.
 */

const SDK_REQUEST_TIMEOUT_MS = 30_000;

export async function fetchWithDeadline(request: Request): Promise<Response> {
  const controller = new AbortController();
  const abortFromRequest = () => controller.abort(request.signal.reason);
  request.signal.addEventListener("abort", abortFromRequest, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error("OpenCode request deadline exceeded")),
    SDK_REQUEST_TIMEOUT_MS,
  );
  timer.unref?.();
  try {
    return await fetch(new Request(request, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abortFromRequest);
  }
}
