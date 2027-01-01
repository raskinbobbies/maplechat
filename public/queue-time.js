let offset = 0;
let syncing;
export const serverNow = () => Date.now() + offset;

export function syncClock() {
  if (syncing) return syncing;
  const start = Date.now();
  syncing = (async () => {
    try {
      const response = await fetch("/api/time", { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(4000) });
      if (!response.ok) return;
      const { now } = await response.json();
      const end = Date.now();
      if (Number.isSafeInteger(now) && end >= start && end - start < 4000) offset = Math.round(now - (start + end) / 2);
    } catch { /* Keep the last good estimate when offline. */ }
  })().finally(() => { syncing = null; });
  return syncing;
}
