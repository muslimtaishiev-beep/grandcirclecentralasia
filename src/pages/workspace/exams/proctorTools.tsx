import React, { useCallback, useEffect, useRef, useState } from "react";
import { BellRing, KeyRound } from "lucide-react";
import { Button, toast } from "../../../components/ui";
import { ALERT_LEVELS, formatCode, type AlertLevel } from "../../../shared/examSecurity";
import { beep, rememberProctorSound } from "../../../lib/proctorSound";
import { input } from "../journals/components/ui";
import type { Api } from "./examApi";

/** Кнопка с выпадающей панелью: закрывается по Esc и нажатию мимо. */
export function Drop({ label, icon, children, align = "right", width = 288, disabled }: { label: React.ReactNode; icon?: React.ReactNode; children: (close: () => void) => React.ReactNode; align?: "left" | "right"; width?: number; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); close(); } };
    document.addEventListener("mousedown", out); window.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", out); window.removeEventListener("keydown", esc, true); };
  }, [open, close]);
  return (
    <div className="relative" ref={box}>
      <Button size="sm" icon={icon} disabled={disabled} aria-expanded={open} onClick={() => setOpen(o => !o)}>{label}</Button>
      {open && <div className={`absolute z-40 top-full mt-1 ${align === "right" ? "right-0" : "left-0"} max-w-[calc(100vw-2rem)] rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] text-[var(--text-main)] shadow-lg p-3`} style={{ width }}>{children(close)}</div>}
    </div>
  );
}

/** Код крупно, с обратным отсчётом. */
function BigCode({ code, exp, skew, spaced }: { code: string; exp: number; skew: number; spaced?: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = Math.max(0, Math.ceil((exp - now - skew) / 1000));
  return (
    <div className="text-center">
      <div className={`text-3xl font-semibold tabular-nums tracking-[0.15em] ${left ? "text-[var(--text-main)]" : "text-[var(--text-muted)] line-through"}`}>{spaced ? `${code.slice(0, 3)} ${code.slice(3)}` : formatCode(code)}</div>
      <div className="text-xs text-[var(--text-muted)] mt-1 tabular-nums">{left ? `ещё ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "время вышло"}</div>
    </div>
  );
}

/** Личный временный код: проктор вводит его на компьютере ученика. */
export function ProctorCode({ api }: { api: Api }) {
  const [c, setC] = useState<{ code: string; exp: number; skew: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const issue = useCallback(async () => {
    setBusy(true);
    try { const j = await api("/proctor/code", { method: "POST" }); setC({ code: j.code, exp: j.exp, skew: j.now - Date.now() }); }
    catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  }, [api]);
  return (
    <Drop label="Мой код" icon={<KeyRound className="w-3.5 h-3.5" />}>
      {() => (
        <div className="space-y-3">
          {c ? <BigCode {...c} spaced /> : null}
          <Button className="w-full justify-center" variant={c ? "secondary" : "primary"} disabled={busy} onClick={issue}>{c ? "Новый код" : "Получить код"}</Button>
          <dl className="text-xs text-[var(--text-muted)] space-y-1">
            <div>Windows: Ctrl + Shift + Alt + P, держать 2 с</div><div>Mac: ⌃ ⇧ ⌥ P, держать 2 с</div><div>Планшет: держать номер работы 3 с</div>
          </dl>
        </div>
      )}
    </Drop>
  );
}

/** Код переноса или код снятия блокировки без интернета — для одной работы. */
export function AttemptCode({ api, attemptId, kind, label }: { api: Api; attemptId: string; kind: "transfer" | "offline-code"; label: string }) {
  const [c, setC] = useState<{ code: string; exp?: number; skew: number } | null>(null);
  const get = async () => {
    try { const j = await api(`/attempts/${attemptId}/${kind}`, { method: "POST" }); setC({ code: j.code, exp: j.exp, skew: (j.now || Date.now()) - Date.now() }); }
    catch (e: any) { toast.error(e.message); }
  };
  return (
    <div className="flex items-center gap-3 min-h-9">
      <span className="flex-1 text-sm text-[var(--text-main)]">{label}</span>
      {!c ? <Button size="sm" onClick={get}>Показать</Button> : c.exp ? <BigCode code={c.code} exp={c.exp} skew={c.skew} /> : <span className="text-xl font-semibold tabular-nums tracking-widest">{c.code.slice(0, 4)} {c.code.slice(4)}</span>}
    </div>
  );
}

/** О каких нарушениях уведомлять проктора: порог, звук, уведомления системы. */
export function AlertSettings({ api, inProfile }: { api: Api; /** В профиле выключатель и разрешение уже есть рядом. */ inProfile?: boolean }) {
  const [p, setP] = useState<{ level: AlertLevel; sound: boolean } | null>(null);
  const [desk, setDesk] = useState(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  useEffect(() => { api("/proctor/prefs").then(j => { setP({ level: j.level, sound: j.sound }); rememberProctorSound(j.sound); }).catch(() => {}); }, [api]);
  const save = async (x: { level: AlertLevel; sound: boolean }) => {
    const was = p; setP(x);
    try { await api("/proctor/prefs", { method: "PUT", body: JSON.stringify(x) }); rememberProctorSound(x.sound); window.dispatchEvent(new CustomEvent("sf:notify-prefs")); if (x.sound && !was?.sound) beep(); }
    catch (e: any) { setP(was); toast.error(e.message); }
  };
  if (!p) return null;
  return (
    <div className="space-y-2 text-sm">
      <select aria-label="О каких нарушениях уведомлять" className={input} value={p.level} onChange={e => void save({ ...p, level: e.target.value as AlertLevel })}>{ALERT_LEVELS.filter(l => !inProfile || l.id !== "OFF").map(l => <option key={l.id} value={l.id}>{l.label}</option>)}</select>
      <label className="flex items-center gap-2"><input type="checkbox" checked={p.sound} disabled={p.level === "OFF"} onChange={e => void save({ ...p, sound: e.target.checked })} /> Звук</label>
      {desk === "default" && !inProfile && <Button size="sm" onClick={async () => setDesk(await Notification.requestPermission())}>Уведомления на компьютере</Button>}
      {desk === "denied" && <p className="text-xs text-[var(--text-muted)]">Уведомления запрещены в настройках браузера</p>}
    </div>
  );
}
export const AlertDrop = ({ api }: { api: Api }) => <Drop label="Уведомления" icon={<BellRing className="w-3.5 h-3.5" />}>{() => <AlertSettings api={api} />}</Drop>;
