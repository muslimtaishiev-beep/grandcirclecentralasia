/**
 * Часы сервера. Время считается от последнего ответа сервера по счётчику
 * браузера, а не по часам компьютера: их можно перевести посреди теста.
 */
let base = Date.now(), mark = performance.now();
export function syncClock(serverNow: unknown): void {
  const n = Number(serverNow);
  if (Number.isFinite(n) && n > 0) { base = n; mark = performance.now(); }
}
export const serverNow = (): number => base + (performance.now() - mark);

/** Таймер, который не замедляется в фоновой вкладке (обычный браузер срабатывает раз в минуту). */
export function steadyInterval(ms: number, tick: () => void): () => void {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${Math.round(ms)})`], { type: "text/javascript" }));
    const w = new Worker(url);
    let plain: ReturnType<typeof setInterval> | null = null;
    w.onmessage = tick;
    w.onerror = () => { w.terminate(); plain ||= setInterval(tick, ms); };
    return () => { w.terminate(); URL.revokeObjectURL(url); if (plain) clearInterval(plain); };
  } catch { const t = setInterval(tick, ms); return () => clearInterval(t); }
}
