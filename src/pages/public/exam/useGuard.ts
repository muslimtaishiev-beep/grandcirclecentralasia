import { useEffect, useRef, useState } from "react";
import type { ExamSecurity } from "../../../shared/examSecurity";
import { bridge } from "./bridge";

export const canFullscreen = () => typeof document !== "undefined" && !!document.fullscreenEnabled;
export async function goFullscreen(): Promise<boolean> {
  if (bridge() || !canFullscreen() || document.fullscreenElement) return true;
  try { await document.documentElement.requestFullscreen({ navigationUI: "hide" }); return true; } catch { return false; }
}
export const leaveFullscreen = () => { if (document.fullscreenElement) void document.exitFullscreen().catch(() => {}); };

type Push = (e: { t: string; ms?: number; d?: string }, urgent?: boolean) => void;

/**
 * Ограничения в окне теста: уход из окна, полный экран, буфер обмена,
 * печать и поиск. В программе за окно и клавиши отвечает она сама —
 * её события приходят через мост.
 */
export function useGuard(o: { active: boolean; security: ExamSecurity; watchAway: boolean; push: Push }) {
  const { active, security, watchAway } = o;
  const push = useRef(o.push); push.current = o.push;
  const app = bridge();
  const needScreen = active && security.fullscreen && !app && canFullscreen();
  const [windowed, setWindowed] = useState(() => !document.fullscreenElement);
  useEffect(() => {
    const h = () => { const out = !document.fullscreenElement; setWindowed(out); if (out && needScreen) push.current({ t: "FULLSCREEN_EXIT" }, true); };
    document.addEventListener("fullscreenchange", h);
    setWindowed(!document.fullscreenElement);
    return () => document.removeEventListener("fullscreenchange", h);
  }, [needScreen]);

  useEffect(() => {
    if (!active || !(watchAway || app)) return;
    let since = 0, sent = 0, hidden = false; let timer: ReturnType<typeof setTimeout> | null = null;
    const emit = (ms: number) => push.current({ t: hidden ? "HIDDEN" : "BLUR", ms }, true);
    const leave = () => {
      hidden ||= document.hidden;
      if (since) return;
      since = Date.now(); sent = 0;
      // Долгое отсутствие проктор видит сразу, а не после возвращения.
      timer = setTimeout(() => { sent = 10_000; emit(10_000); }, 10_000);
    };
    const back = () => {
      if (!since || document.hidden) return;
      const ms = Date.now() - since - sent;
      if (timer) clearTimeout(timer);
      if (sent ? ms >= 10_000 : ms >= 400) emit(ms);
      since = 0; hidden = false;
    };
    const vis = () => (document.hidden ? leave() : document.hasFocus() ? back() : undefined);
    const blur = () => setTimeout(() => { if (!document.hasFocus()) leave(); }, 0);
    document.addEventListener("visibilitychange", vis);
    window.addEventListener("blur", blur); window.addEventListener("focus", back);
    return () => { if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", vis); window.removeEventListener("blur", blur); window.removeEventListener("focus", back); };
  }, [active, watchAway, app]);

  useEffect(() => {
    if (!active || !security.clipboard) return;
    let last = "", at = 0;
    const note = (t: string, d: string) => { if (last === d && Date.now() - at < 5000) return; last = d; at = Date.now(); push.current({ t, d }); };
    const stop = (d: string) => (e: Event) => { e.preventDefault(); note("CLIPBOARD", d); };
    const quiet = (e: Event) => e.preventDefault();
    const copy = stop("копирование"), paste = stop("вставка");
    const drop = (e: InputEvent) => { if (e.inputType === "insertFromDrop" || e.inputType === "insertFromPaste") { e.preventDefault(); note("CLIPBOARD", "вставка"); } };
    const keys = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const bad = e.code === "F12" || e.key === "PrintScreen" || (mod && !e.altKey && ["KeyP", "KeyS", "KeyF", "KeyG", "KeyU", "KeyO"].includes(e.code)) || (mod && (e.shiftKey || e.altKey) && ["KeyI", "KeyJ", "KeyC"].includes(e.code));
      if (!bad) return;
      e.preventDefault(); e.stopPropagation();
      note("KEY_BLOCKED", [e.ctrlKey && "Ctrl", e.metaKey && "Cmd", e.altKey && "Alt", e.shiftKey && "Shift", e.code.replace(/^Key/, "") || e.key].filter(Boolean).join("+"));
    };
    document.addEventListener("copy", copy, true); document.addEventListener("cut", copy, true); document.addEventListener("paste", paste, true);
    document.addEventListener("contextmenu", quiet, true); document.addEventListener("dragstart", quiet, true); document.addEventListener("beforeinput", drop as EventListener, true);
    window.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("copy", copy, true); document.removeEventListener("cut", copy, true); document.removeEventListener("paste", paste, true);
      document.removeEventListener("contextmenu", quiet, true); document.removeEventListener("dragstart", quiet, true); document.removeEventListener("beforeinput", drop as EventListener, true);
      window.removeEventListener("keydown", keys, true);
    };
  }, [active, security.clipboard]);

  // Второй монитор: браузер на компьютере сообщает только сам факт. Программа проверяет сама.
  useEffect(() => {
    if (!active || app || !security.singleDisplay) return;
    const scr = window.screen as Screen & { isExtended?: boolean; addEventListener?: Screen["orientation"]["addEventListener"] };
    let was = false;
    const check = () => { const on = scr.isExtended === true; if (on && !was) push.current({ t: "DISPLAY" }, true); was = on; };
    check(); const t = setInterval(check, 5000);
    return () => clearInterval(t);
  }, [active, app, security.singleDisplay]);

  useEffect(() => { if (!active || !app) return; return app.onEvent(e => push.current(e, e.s === "HIGH" || e.t === "APP_OPENED" || e.t === "DISPLAY" || e.t === "REMOTE")); }, [active, app]);

  // Случайное закрытие вкладки: браузер переспросит.
  useEffect(() => {
    if (!active || app) return;
    const h = (e: BeforeUnloadEvent) => { if (!allowLeave) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [active, app]);

  return { offScreen: needScreen && windowed };
}
let allowLeave = false;
/** Перезапуск экрана: без вопроса «покинуть страницу?». */
export function restartPage() { allowLeave = true; const app = bridge(); if (app) void app.reload(); else window.location.reload(); }

/** Экстренное сочетание проктора: Ctrl+Shift+Alt+P удержать 2 секунды (на Mac ⌃⇧⌥P). */
export function useEmergencyKey(on: () => void) {
  const cb = useRef(on); cb.current = on;
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = () => { if (t) { clearTimeout(t); t = null; } };
    const down = (e: KeyboardEvent) => {
      if (!(e.ctrlKey && e.shiftKey && e.altKey && (e.code === "KeyP" || /^[pз]$/i.test(e.key)))) return;
      e.preventDefault(); if (!t) t = setTimeout(() => { t = null; cb.current(); }, 2000);
    };
    window.addEventListener("keydown", down); window.addEventListener("keyup", off); window.addEventListener("blur", off);
    const un = bridge()?.onEmergency(() => cb.current());
    return () => { off(); window.removeEventListener("keydown", down); window.removeEventListener("keyup", off); window.removeEventListener("blur", off); un?.(); };
  }, []);
}
