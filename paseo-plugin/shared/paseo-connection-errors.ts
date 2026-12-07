/** Host transport failures, separate from archive authorization or uncertain writes. */
export function isPaseoConnectionError(error: unknown): boolean {
  const value = error && typeof error === 'object' ? error as { code?: unknown; message?: unknown } : undefined;
  if (value?.code === 'DAEMON_CONNECTION_LOST') return true;
  const message = typeof value?.message === 'string' ? value.message : String(error ?? '');
  return /WebSocket (?:(?:is )?not open|closed)|Transport (?:not connected|closed)|Connection lost|Daemon client (?:is )?closed|Timed out waiting for connection/i.test(message);
}

/** Only attach to read queries. Give the existing SDK reconnect time to settle. */
export function retryPaseoRead(failureCount: number, error: Error): boolean {
  return failureCount < 4 && isPaseoConnectionError(error);
}

export const paseoReadRetryDelay = (attempt: number): number => Math.min(500 * 2 ** attempt, 4000);
