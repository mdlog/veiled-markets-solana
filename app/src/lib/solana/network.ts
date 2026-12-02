// Whether an error is a network change or a dropped connection (retry quietly, do not alarm the user).
//
// NEAR-origin: isTransientNetworkError of src/lib/aleo-client.ts (it was declared there; the market store imports it).

export function isTransientNetworkError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (error instanceof DOMException) return error.name === 'AbortError' || error.name === 'NetworkError';
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  return (
    message.includes('err_network_changed') ||
    message.includes('network changed') ||
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('load failed') ||
    message.includes('the network connection was lost') ||
    message.includes('network request failed') ||
    message.includes('fetch failed')
  );
}

/** Waits `delayMs`, or until the browser is back online if it is offline now. */
export async function waitForNetworkRecovery(delayMs: number): Promise<void> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || navigator.onLine !== false) {
    await new Promise((r) => setTimeout(r, delayMs));
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('online', finish);
      clearTimeout(timeoutId);
      resolve();
    };
    const timeoutId = window.setTimeout(finish, delayMs);
    window.addEventListener('online', finish, { once: true });
  });
}
