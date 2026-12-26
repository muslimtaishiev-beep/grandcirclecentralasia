import { useCallback, useEffect, useRef, useState } from "react";
import { BEAT_MS, LOST_MS, type Severity } from "../../../shared/examSecurity";
import { beatTimeout, call, ExamError, examUrl, instance, readJson, writeJson, type BeatReply } from "./api";
import { steadyInterval } from "./clock";

/** Событие в очереди: время — по часам этого компьютера, на сервер уходит «сколько назад». */
interface Queued { t: string; s?: Severity; d?: string; ms?: number; q?: string; at: number }
export interface Delta { ms: number; visits: number; first?: number; burst?: boolean }
export interface Place { qid?: string; qNo?: number; answered?: number; marked?: number; camera?: "on" | "off" | "none" }

const mobile = typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
export const isAway = () => document.hidden || !document.hasFocus();

/**
 * Сигнал серверу раз в 10 секунд: работа открыта, ученик на вопросе N,
 * накопленные события и время по вопросам. Не ушло — останется в очереди и
 * уйдёт со следующим сигналом. Нет ответа дольше 25 секунд — lost.
 */
export function useBeat(o: {
  code: string; token: string; active: boolean; place: () => Place;
  onReply: (r: BeatReply) => void; onError: (e: ExamError) => void;
}) {
  const key = `exam_${o.code}_events`;
  const opt = useRef(o); opt.current = o;
  const events = useRef<Queued[]>(readJson<Queued[]>(key, []));
  const track = useRef<Record<string, Delta>>({});
  const ack = useRef("");
  const busy = useRef(false);
  const again = useRef(false);
  const lastOk = useRef(performance.now());
  const lastTick = useRef(Date.now());
  const battery = useRef<{ level: number; charging: boolean } | null>(null);
  const [lost, setLost] = useState(false);

  useEffect(() => {
    let b: any; const read = () => { battery.current = b ? { level: Math.round(b.level * 100), charging: !!b.charging } : null; };
    (navigator as any).getBattery?.().then((x: any) => { b = x; read(); b.addEventListener("levelchange", read); b.addEventListener("chargingchange", read); }).catch(() => {});
    return () => { b?.removeEventListener("levelchange", read); b?.removeEventListener("chargingchange", read); };
  }, []);

  const beat = useCallback(async (away?: boolean): Promise<void> => {
    const { code, token, active, place } = opt.current;
    if (!token || !active) return;
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    const ev = events.current.slice(0, 40), tr = track.current; track.current = {};
    const now = Date.now(), b = battery.current;
    try {
      const r = await call<BeatReply>(examUrl(code, "/beat"), {
        token, instance, away: away ?? isAway(), ack: ack.current || undefined, track: tr,
        events: ev.map(({ at, ...e }) => ({ ...e, ago: Math.max(0, now - at) })),
        at: { ...place(), battery: b?.level, charging: b?.charging },
      }, beatTimeout);
      if (r.taken) for (const [id, d] of Object.entries(tr)) merge(track.current, id, d);
      else { events.current = events.current.filter(e => !ev.includes(e)); writeJson(key, events.current.length ? events.current : null); ack.current = ""; }
      lastOk.current = performance.now(); setLost(false);
      opt.current.onReply(r);
    } catch (e) {
      for (const [id, d] of Object.entries(tr)) merge(track.current, id, d);
      const err = e instanceof ExamError ? e : new ExamError(String((e as Error)?.message || e), { offline: true });
      if (!err.o.offline && err.o.status !== 429 && err.o.status !== 500) lastOk.current = performance.now();
      else if (performance.now() - lastOk.current > LOST_MS) setLost(true);
      opt.current.onError(err);
    } finally {
      busy.current = false;
      if (again.current) { again.current = false; setTimeout(() => void beat(), 300); }
    }
  }, [key]);

  const push = useCallback((e: Omit<Queued, "at">, urgent = false) => {
    if (!opt.current.active) return;
    events.current = [...events.current, { ...e, q: e.q || opt.current.place().qid, at: Date.now() }].slice(-200);
    writeJson(key, events.current);
    if (urgent) void beat();
  }, [beat, key]);
  const addTrack = useCallback((id: string, d: Partial<Delta>) => { merge(track.current, id, { ms: 0, visits: 0, ...d }); }, []);
  const setAck = useCallback((id: string) => { ack.current = id; }, []);

  useEffect(() => {
    if (!o.active || !o.token) return;
    lastOk.current = performance.now(); lastTick.current = Date.now(); setLost(false);
    void beat();
    const stop = steadyInterval(BEAT_MS, () => {
      const gap = Date.now() - lastTick.current; lastTick.current = Date.now();
      // Счётчик стоял: компьютер засыпал. На телефоне так же выглядит уход в другую программу — это «ушёл».
      const slept = gap > LOST_MS;
      if (slept && !mobile) push({ t: "SLEEP", ms: gap });
      if (performance.now() - lastOk.current > LOST_MS) setLost(true);
      void beat(slept ? mobile : undefined);
    });
    const online = () => void beat();
    window.addEventListener("online", online);
    return () => { stop(); window.removeEventListener("online", online); };
  }, [o.active, o.token, beat, push]);

  return { beat, push, addTrack, setAck, lost };
}
function merge(all: Record<string, Delta>, id: string, d: Delta) {
  const x = all[id];
  all[id] = x ? { ms: x.ms + d.ms, visits: x.visits + d.visits, ...(x.first ?? d.first) !== undefined ? { first: x.first ?? d.first } : {}, ...(x.burst || d.burst ? { burst: true } : {}) } : { ...d };
}
