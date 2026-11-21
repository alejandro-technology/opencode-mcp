/** Probe a server's base URL; any HTTP response counts as alive. */
export async function probeServer(
  baseUrl: string,
): Promise<{ alive: true } | { alive: false; reason: string }> {
  try {
    const response = await fetch(baseUrl, {
      signal: AbortSignal.timeout(800),
    });
    void response;
    return { alive: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { alive: false, reason };
  }
}
