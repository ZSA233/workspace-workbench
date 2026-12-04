/** Errors from the host transport, rather than the archive service or its permissions. */
export function isPaseoConnectionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /WebSocket (?:is )?not open|Transport not connected|Connection lost|Daemon client closed|Timed out waiting for connection/i.test(message);
}

/** Only attach to read queries. A brief reconnect gets one bounded retry. */
export function retryPaseoRead(failureCount: number, error: Error): boolean {
  return failureCount < 1 && isPaseoConnectionError(error);
}
