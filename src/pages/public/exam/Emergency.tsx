import React, { useEffect, useRef, useState } from "react";
import { bridge, type OfflineProof } from "./bridge";
import { call, ExamError, examUrl } from "./api";
import { leaveFullscreen } from "./useGuard";

/** Отпечаток кода без интернета: сам код программа не знает. */
async function offlineOk(code: string, p: OfflineProof): Promise<boolean> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveBits"]);
  const salt = Uint8Array.from(p.salt.match(/../g) || [], h => parseInt(h, 16));
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: p.iter }, key, 256);
  return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, "0")).join("") === p.hash;
}
const ACTIONS: { id: string; label: string; danger?: boolean; reason?: boolean }[] = [
  { id: "pause", label: "Пауза" }, { id: "resume", label: "Продолжить" }, { id: "restart", label: "Перезапустить экран" }, { id: "unlock", label: "Снять блокировку" },
  { id: "finish", label: "Завершить работу", danger: true }, { id: "annul", label: "Дисквалифицировать", danger: true, reason: true },
];

/** Экстренная остановка: проктор вводит временный код (6 цифр) или код этой работы без интернета (8 цифр). */
export default function Emergency({ code, token, offline, onClose, onDone }: {
  code: string; token: string; offline: OfflineProof | null; onClose: () => void; onDone: (action: string) => void;
}) {
  const [pin, setPin] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const [grant, setGrant] = useState<{ key: string; name: string; paused: boolean; running: boolean } | null>(null);
  const [pick, setPick] = useState<(typeof ACTIONS)[number] | null>(null); const [reason, setReason] = useState("");
  const tries = useRef(0);
  // Без ввода окно закрывается само: ученик не остаётся перед ним надолго.
  useEffect(() => { if (grant) { const t = setTimeout(onClose, 3 * 60_000); return () => clearTimeout(t); } const t = setTimeout(onClose, 60_000); return () => clearTimeout(t); }, [grant, pin, onClose]);

  const enter = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      if (pin.length === 8) {
        if (++tries.current > 5) throw new Error("Слишком много попыток");
        await new Promise(r => setTimeout(r, 600));
        if (!offline || !(await offlineOk(pin, offline))) throw new Error("Код не подошёл");
        await bridge()?.unlock(); leaveFullscreen(); onDone("unlock-offline"); return;
      }
      const r = await call<{ grant: string; name: string; paused: boolean; status: string }>(examUrl(code, "/emergency"), { token, pin });
      setGrant({ key: r.grant, name: r.name, paused: r.paused, running: r.status === "in_progress" });
    } catch (x) { setError(x instanceof ExamError && x.o.offline ? "Нет связи. Введите код из 8 цифр для этой работы." : (x as Error).message); setPin(""); }
    finally { setBusy(false); }
  };
  const act = async (a: (typeof ACTIONS)[number]) => {
    if (a.danger && pick?.id !== a.id) { setPick(a); return; }
    setBusy(true); setError("");
    try {
      await call(examUrl(code, "/emergency/act"), { token, grant: grant!.key, action: a.id, reason });
      if (a.id === "unlock") { await bridge()?.unlock(); leaveFullscreen(); }
      onDone(a.id);
    } catch (x) { setError((x as Error).message); if (x instanceof ExamError && x.o.code === "grant") setGrant(null); }
    finally { setBusy(false); }
  };
  const list = ACTIONS.filter(a => (grant?.running ? (a.id === "pause" ? !grant.paused : a.id === "resume" ? grant.paused : true) : a.id === "unlock"));
  return (
    <div className="ex-dim" style={{ zIndex: 90 }} role="dialog" aria-modal="true" aria-label="Проктор">
      <div className="ex-dialog">
        <h2>Проктор</h2>
        {!grant ? (
          <form onSubmit={enter} className="mt-4 space-y-3">
            <label className="block"><span className="ex-muted text-sm">Временный код</span>
              <input autoFocus className="ex-input ex-num mt-1 text-center !text-2xl tracking-[0.3em]" inputMode="numeric" autoComplete="off" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} /></label>
            {error && <p className="ex-warn text-sm" role="alert">{error}</p>}
            <div className="flex gap-2"><button type="button" className="ex-btn flex-1" onClick={onClose}>Закрыть</button><button className="ex-btn primary flex-1" disabled={busy || (pin.length !== 6 && pin.length !== 8)}>Войти</button></div>
          </form>
        ) : pick ? (
          <div className="mt-4 space-y-3">
            <p>{pick.label}?</p>
            {pick.reason && <label className="block"><span className="ex-muted text-sm">Причина</span><input autoFocus className="ex-input mt-1" value={reason} onChange={e => setReason(e.target.value.slice(0, 300))} /></label>}
            {error && <p className="ex-warn text-sm" role="alert">{error}</p>}
            <div className="flex gap-2"><button className="ex-btn flex-1" onClick={() => setPick(null)}>Назад</button><button className="ex-btn danger flex-1" disabled={busy || (pick.reason && !reason.trim())} onClick={() => act(pick)}>{pick.label}</button></div>
          </div>
        ) : (
          <div className="mt-4 grid gap-2">
            <p className="ex-muted text-sm">{grant.name}</p>
            {list.map(a => <button key={a.id} className={`ex-btn ${a.danger ? "danger" : ""}`} disabled={busy} onClick={() => act(a)}>{a.label}</button>)}
            {error && <p className="ex-warn text-sm" role="alert">{error}</p>}
            <button className="ex-btn" onClick={onClose}>Закрыть</button>
          </div>
        )}
      </div>
    </div>
  );
}
