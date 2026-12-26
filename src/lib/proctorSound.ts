/** Звук уведомлений проктора: выбор хранится у сотрудника, здесь — копия для этого браузера. */
const KEY = "sf_proctor_sound";
export const proctorSound = (): boolean => { try { return localStorage.getItem(KEY) !== "0"; } catch { return true; } };
export const rememberProctorSound = (on: boolean) => { try { localStorage.setItem(KEY, on ? "1" : "0"); } catch { /* недоступно */ } };

/** Короткий сигнал. Браузер разрешает звук только после первого нажатия на странице. */
export function beep() {
  try {
    const ctx = new AudioContext(), o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 660; g.gain.setValueAtTime(0.0001, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.36); o.onended = () => void ctx.close();
  } catch { /* звук недоступен */ }
}
