import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import ProctoringWarningOverlay from "../../components/ProctoringWarningOverlay";
import { useProctoringEngine } from "../../lib/useProctoringEngine";
import type { Severity } from "../../shared/examSecurity";
import { call, download, ExamError, examUrl, instance, readJson, workFile, writeJson, type BeatReply, type Command, type Info, type State, type StateReply } from "./exam/api";
import { bridge, type OfflineProof } from "./exam/bridge";
import { serverNow } from "./exam/clock";
import Emergency from "./exam/Emergency";
import Login from "./exam/Login";
import { lookAttrs, LookPanel, useLook } from "./exam/look";
import { HoldNumber, Page } from "./exam/Page";
import { ResultCard, ResultLookup } from "./exam/Result";
import Runner, { clockText, NO_MARKS, type Marks, type SaveState } from "./exam/Runner";
import { useBeat } from "./exam/useBeat";
import { goFullscreen, leaveFullscreen, restartPage, useEmergencyKey, useGuard } from "./exam/useGuard";
import Welcome from "./exam/Welcome";

/**
 * Страница ученика: вход, вводные экраны, тест, итог и поиск результата.
 *
 * Время считает сервер. Ответы уходят пачкой через секунду после правки и
 * при уходе со страницы, до отправки лежат в браузере. Работа продолжается
 * после перезагрузки: токен хранится на устройстве.
 */
type Gone = null | "annulled" | "moved";

export default function ExamTake({ resultMode = false }: { resultMode?: boolean }) {
  const { code = "" } = useParams();
  const C = code.toUpperCase();
  const [search] = useSearchParams();
  // Вход по направлению (QR психолога): ученик уже в карточке поступающего.
  const refToken = search.get("ref") || "";
  const storeKey = `exam_${C}`, pendKey = `${storeKey}_pending`, copyKey = `${storeKey}_copy`, marksKey = `${storeKey}_marks`;
  const app = bridge();

  const [look, setLook] = useLook();
  const [lookOpen, setLookOpen] = useState(false);
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<State | null>(null);
  const stateRef = useRef(state); stateRef.current = state;
  const [saved] = useState(() => readJson<{ token?: string; shortId?: string }>(storeKey, {}));
  const [token, setToken] = useState(saved.token || "");
  const tokenRef = useRef(token); tokenRef.current = token;
  const [phase, setPhase] = useState<"loading" | "offline" | "login" | "welcome" | "exam" | "final">("loading");
  const [gone, setGone] = useState<Gone>(null);
  const [endedBy, setEndedBy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const answersRef = useRef(answers); answersRef.current = answers;
  const [marks, setMarks] = useState<Marks>(() => ({ ...NO_MARKS, ...readJson<Partial<Marks>>(marksKey, {}) }));
  const [banner, setBanner] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [taken, setTaken] = useState(false);
  const [message, setMessage] = useState<Command | null>(null);
  const [emergency, setEmergency] = useState(false);
  const [called, setCalled] = useState(false);
  const [offline, setOffline] = useState<OfflineProof | null>(null);
  const [signal, setSignal] = useState("");

  useEffect(() => { writeJson(marksKey, marks); }, [marks, marksKey]);
  const post = useCallback(<T = any,>(path: string, body: object) => call<T>(examUrl(C, path), body), [C]);

  // ── Состояние с сервера ──
  const pending = useRef<Record<string, string>>(readJson<Record<string, string>>(pendKey, {}));
  const sending = useRef<Record<string, string>>({});
  /** Только что сохранённое: ответ сервера, собранный раньше, его не затирает. */
  const recent = useRef<Record<string, { v: string; at: number }>>({});
  const keepPending = useCallback(() => writeJson(pendKey, Object.keys(pending.current).length ? pending.current : null), [pendKey]);
  const applyState = useCallback((s: State) => {
    setState(s); setGone(null);
    if (s.section) {
      // Неотправленное — только этого раздела: остальные сервер уже не примет.
      const ids = new Set(s.section.questions.map(q => q.id));
      for (const k of Object.keys(pending.current)) if (!ids.has(k)) delete pending.current[k];
      const fresh = Object.fromEntries(Object.entries(recent.current).filter(([k, x]) => ids.has(k) && performance.now() - x.at < 8000).map(([k, x]) => [k, x.v]));
      setAnswers({ ...s.section.answers, ...fresh, ...sending.current, ...pending.current });
    } else if (s.status !== "in_progress") pending.current = {};
    keepPending();
    setPhase(s.status !== "in_progress" ? "final" : s.waitingStart ? "welcome" : "exam");
  }, [keepPending]);

  const reportRef = useRef<() => Promise<void>>(async () => {});
  const finishing = useRef(false);
  const handleCmdRef = useRef<(c: Command | null | undefined) => void>(() => {});
  /** Отказ, после которого продолжать здесь нельзя. true — обработан. */
  const refused = useCallback((e: unknown): boolean => {
    if (!(e instanceof ExamError)) return false;
    if (e.o.code === "annulled" || e.o.code === "moved") { setGone(e.o.code); setPhase("final"); return true; }
    if (e.o.code === "taken") { setTaken(true); return true; }
    if (e.o.reset) { writeJson(storeKey, null); setToken(""); setState(null); setPhase("login"); setError("Работа не найдена. Войдите заново."); return true; }
    return false;
  }, [storeKey]);

  const syncing = useRef(false), syncAgain = useRef(false);
  /** Сверка с сервером: после сигнала, расхождения в ответе /beat, обрыва. claim — забрать работу в это окно. */
  const sync = useCallback(async (claim = false): Promise<void> => {
    if (!tokenRef.current) return;
    if (syncing.current || finishing.current) { syncAgain.current = true; return; }
    syncing.current = true;
    try {
      const was = stateRef.current;
      const r = await post<StateReply>("/state", { token: tokenRef.current, instance, claim, away: false });
      setTaken(r.taken); setSignal(r.signal); setOffline(r.offline);
      const s = r.state;
      if (was?.status === "in_progress" && !was.waitingStart && s.status !== "in_progress") { setEndedBy(true); await reportRef.current(); }
      else if (was?.section && s.section && was.section.id !== s.section.id) setBanner(`Начался раздел «${s.section.title}»`);
      applyState(s);
      handleCmdRef.current(r.cmd);
    } catch (e) { if (!refused(e) && claim) throw e; }
    finally { syncing.current = false; if (syncAgain.current) { syncAgain.current = false; setTimeout(() => void sync(), 200); } }
  }, [post, applyState, refused]);

  // ── Загрузка; без связи — повтор каждые 5 секунд ──
  const load = useCallback(async () => {
    try {
      const j = await call<Info>(`${examUrl(C)}${refToken ? `?ref=${encodeURIComponent(refToken)}` : ""}`);
      setInfo(j); setError(null);
      if (resultMode) { setPhase("final"); return; }
      if (!tokenRef.current) { setPhase("login"); return; }
      await sync(true);
    } catch (e) {
      const x = e as ExamError;
      if (x.o?.offline) { setPhase("offline"); return; }
      setError(x.message); setPhase("login");
    }
  }, [C, refToken, resultMode, sync]);
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (phase !== "offline") return; const t = setInterval(() => void load(), 5000); return () => clearInterval(t); }, [phase, load]);

  // ── Ответы ──
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<Promise<boolean> | null>(null);
  /**
   * Отправить накопленное. true — всё сохранено. Отправка в пути дожидается:
   * иначе «Завершить раздел» обгонял бы её, и сервер отбрасывал бы ответы.
   */
  const flush = useCallback(async (): Promise<boolean> => {
    if (flushTimer.current) { clearTimeout(flushTimer.current); flushTimer.current = null; }
    while (inflight.current) await inflight.current;
    const batch = pending.current;
    if (!Object.keys(batch).length || !tokenRef.current) return true;
    pending.current = {}; sending.current = batch; setSaveState("saving");
    const p = (async () => {
      try {
        await post("/answer", { token: tokenRef.current, instance, answers: batch });
        for (const [k, v] of Object.entries(batch)) recent.current[k] = { v, at: performance.now() };
        sending.current = {}; keepPending(); setSaveState(Object.keys(pending.current).length ? "saving" : "saved"); return true;
      } catch (e) {
        sending.current = {};
        const x = e as ExamError;
        // Работа сдана или время вышло: повторять нечего. Другое окно — ответы уже ушли в копию на сервере.
        if (x.o?.status === 409 || x.o?.status === 410 || x.o?.status === 404) { keepPending(); setSaveState("saved"); if (!refused(x)) setTimeout(() => void sync(), 0); return false; }
        pending.current = { ...batch, ...pending.current }; keepPending(); setSaveState("offline");
        flushTimer.current = setTimeout(() => void flush(), 4000);
        return false;
      }
    })();
    inflight.current = p;
    try { return await p; } finally { if (inflight.current === p) inflight.current = null; }
  }, [post, keepPending, refused, sync]);
  useEffect(() => { if (phase === "exam" && !taken && Object.keys(pending.current).length) void flush(); }, [phase, taken, flush]);
  const setAnswer = useCallback((qid: string, v: unknown) => {
    const val = typeof v === "string" ? v : JSON.stringify(v);
    setAnswers(a => ({ ...a, [qid]: val }));
    pending.current[qid] = val; keepPending();
    if (flushTimer.current) clearTimeout(flushTimer.current);
    flushTimer.current = setTimeout(() => void flush(), 1200);
  }, [flush, keepPending]);
  useEffect(() => {
    const h = () => {
      if (!Object.keys(pending.current).length || !tokenRef.current) return;
      navigator.sendBeacon?.(examUrl(C, "/answer"), new Blob([JSON.stringify({ token: tokenRef.current, instance, answers: pending.current })], { type: "application/json" }));
    };
    window.addEventListener("pagehide", h);
    return () => window.removeEventListener("pagehide", h);
  }, [C]);

  // Копия всех ответов на устройстве: из неё собирается файл для проктора.
  useEffect(() => {
    if (phase !== "exam" || !state) return;
    const t = setTimeout(() => {
      const all = { ...readJson<{ answers?: Record<string, string> }>(copyKey, {}).answers, ...answers };
      writeJson(copyKey, { answers: all });
      void app?.save({ code: C, token, shortId: state.shortId, title: info?.exam.title || "", name: state.student.name, at: Date.now(), answers: all, offline, running: true }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [answers, phase, state, copyKey, app, C, token, info, offline]);
  const saveFile = useCallback(async () => {
    const shortId = stateRef.current?.shortId || saved.shortId || "";
    const text = await workFile({ token: tokenRef.current, shortId, code: C, answers: { ...readJson<{ answers?: Record<string, string> }>(copyKey, {}).answers, ...answersRef.current, ...pending.current } });
    const name = `rabota-${shortId}.json`;
    if (app) await app.saveFile(name, text); else download(name, text);
  }, [C, copyKey, app, saved.shortId]);

  // ── Камера и прокторинг ──
  const proctorOn = !!info?.exam.proctoring.enabled;
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [camFail, setCamFail] = useState(false);
  const opening = useRef(false), streamRef = useRef<MediaStream | null>(null);
  const openCamera = useCallback(async () => {
    if (opening.current || streamRef.current) return;
    opening.current = true; setCamFail(false);
    try {
      const audio = !!info?.exam.proctoring.enabled && info.exam.proctoring.detectors.audioAnalysis !== false;
      const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" }, audio });
      streamRef.current = s; setStream(s);
      // Камеру вынули или запретили посреди теста.
      s.getVideoTracks()[0]?.addEventListener("ended", () => { streamRef.current = null; setStream(null); setCamFail(true); pushRef.current({ t: "CAMERA_OFF", s: "HIGH" }, true); });
    } catch { setCamFail(true); }
    finally { opening.current = false; }
  }, [info]);
  const closeCamera = useCallback(() => { streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null; setStream(null); }, []);
  useEffect(() => { if (phase === "exam" && proctorOn && !stream && !camFail) void openCamera(); if (phase === "final") closeCamera(); }, [phase, proctorOn, stream, camFail, openCamera, closeCamera]);
  useEffect(() => { if (phase === "exam" && stream && !proctorOn) closeCamera(); }, [phase, stream, proctorOn, closeCamera]);
  useEffect(() => closeCamera, [closeCamera]);
  const videoRef = useRef<HTMLVideoElement | null>(null), canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [camOk, setCamOk] = useState(false);
  const startedAt = useRef(0);
  useEffect(() => {
    const v = videoRef.current;
    if (phase !== "exam" || !proctorOn || !stream || !v) { setCamOk(false); return; }
    v.srcObject = stream; void v.play().catch(() => {}); startedAt.current ||= Date.now(); setCamOk(true);
  }, [phase, proctorOn, stream]);
  const proctor = useProctoringEngine(videoRef, canvasRef, camOk, undefined, {
    enabled: proctorOn && phase !== "final" && !resultMode,
    detectors: info?.exam.proctoring.detectors,
    // Уход из окна и вставку записывает защита окна — второй раз не нужно.
    suppressEvents: ["TAB_SWITCH", "PASTE_DETECTED"],
  });

  // ── Сеанс ──
  const place = useRef<{ qid?: string; qNo?: number }>({});
  const [lostHold, setLostHold] = useState(false);
  const onReply = useCallback((r: BeatReply) => {
    const s = stateRef.current; if (!s) return;
    setTaken(!!r.taken); if (r.taken) return;
    const p = r.pause || null;
    if (r.status !== "in_progress" || (s.section && r.sectionId !== s.section.id) || !!p !== !!s.pause || (p && s.pause && (p.reason !== s.pause.reason || p.hold !== s.pause.hold))) { void sync(); return; }
    if (s.section && r.deadline && r.deadline !== s.section.deadline) setState({ ...s, section: { ...s.section, deadline: r.deadline } });
    handleCmdRef.current(r.cmd);
  }, [sync]);
  const beat = useBeat({
    code: C, token, active: phase === "exam" && !gone, onReply, onError: e => { refused(e); },
    place: () => ({
      ...place.current, answered: state?.section?.questions.filter(q => String(answersRef.current[q.id] ?? "").trim()).length || 0,
      marked: state?.section?.questions.filter(q => marks.flag.includes(q.id)).length || 0, camera: !proctorOn ? "none" : camOk ? "on" : "off",
    }),
  });
  const pushRef = useRef<(e: { t: string; s?: Severity; d?: string; ms?: number }, urgent?: boolean) => void>(() => {}); pushRef.current = beat.push;
  const linkPause = !!info?.exam.security.link.pause;
  const lost = phase === "exam" && beat.lost && linkPause;
  const live = phase === "exam" && !!state?.section && !state.pause && !lost && !taken && !gone;
  const security = info?.exam.security;
  const guard = useGuard({
    active: phase === "exam" && !gone && !taken && !!security, security: security || GUARD_OFF,
    watchAway: !!security && (security.fullscreen || (proctorOn && !!info?.exam.proctoring.tabSwitch)),
    push: e => { if (!stateRef.current?.pause) beat.push(e, true); },
  });
  useEmergencyKey(() => { if ((phase === "exam" || (phase === "welcome" && app)) && !gone) setEmergency(true); });

  // Команды проктора. Выполненный перезапуск запоминается: второй раз не сработает.
  const { setAck } = beat; const beatNow = beat.beat;
  handleCmdRef.current = c => {
    if (!c) return;
    const doneKey = `${storeKey}_cmd`;
    if (sessionStorage.getItem(doneKey) === c.id) { setAck(c.id); return; }
    if (c.kind === "message") { setMessage(m => (m?.id === c.id ? m : c)); return; }
    sessionStorage.setItem(doneKey, c.id); setAck(c.id);
    void flush().finally(() => beatNow().finally(restartPage));
  };
  const readMessage = () => { if (message) { sessionStorage.setItem(`${storeKey}_cmd`, message.id); setAck(message.id); void beatNow(); } setMessage(null); };

  // Сигнал «проверь состояние»: пауза и сообщения доходят сразу. Недоступен — то же придёт с /beat.
  useEffect(() => {
    if (!signal || (phase !== "exam" && gone !== "annulled")) return;
    let stop = () => {}, dead = false, first = true;
    void Promise.all([import("firebase/firestore"), import("../../lib/firebase")]).then(([f, { db }]) => {
      if (dead) return;
      stop = f.onSnapshot(f.doc(db, "exam_signals", signal), () => { if (first) { first = false; return; } void sync(); }, () => {});
    }).catch(() => {});
    return () => { dead = true; stop(); };
  }, [signal, phase, gone, sync]);
  // Работу аннулировали: если проктор отменит решение, тест вернётся сам.
  useEffect(() => { if (gone !== "annulled") return; const t = setInterval(() => void sync(), 20_000); return () => clearInterval(t); }, [gone, sync]);
  useEffect(() => { if (phase === "exam" && !beat.lost) setLostHold(false); }, [phase, beat.lost]);

  // Нарушения с камеры — в ленту; снимок среднего и серьёзного, не больше 20, кадр 640px.
  const snaps = useRef<{ type: string; atMs: number; dataUrl: string }[]>([]);
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const ev of proctor.events) {
      if (seen.current.has(ev.id)) continue;
      seen.current.add(ev.id);
      if (!live) continue;
      pushRef.current({ t: ev.type, s: ev.severity }, ev.severity === "HIGH");
      const v = videoRef.current, c = canvasRef.current;
      if (ev.severity === "LOW" || snaps.current.length >= 20 || !v?.videoWidth || !c) continue;
      try {
        const k = Math.min(1, 640 / v.videoWidth);
        c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
        c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
        const shot = { type: ev.type, atMs: ev.timestamp, dataUrl: c.toDataURL("image/jpeg", 0.6) };
        snaps.current.push(shot);
        // Проктор видит снимок сразу; в конце весь протокол уйдёт ещё раз — на случай, если этот не дошёл.
        void post("/frame", { token: tokenRef.current, shot }).catch(() => {});
      } catch { /* кадр не снялся — экзамен важнее */ }
    }
  }, [proctor.events, live, post]);
  // Кадр для проктора раз в 15 секунд; на сервере лежит только последний.
  useEffect(() => {
    if (!live || !camOk) return;
    const send = () => {
      const v = videoRef.current; if (!v?.videoWidth || document.hidden) return;
      const c = document.createElement("canvas"); c.width = 320; c.height = Math.round(320 * v.videoHeight / v.videoWidth);
      c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
      void post("/frame", { token: tokenRef.current, frame: c.toDataURL("image/jpeg", 0.55) }).catch(() => {});
    };
    const first = setTimeout(send, 2500), t = setInterval(send, 15_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [live, camOk, post]);
  const reported = useRef(false);
  reportRef.current = async () => {
    if (!proctorOn || reported.current || !token || (!startedAt.current && !camFail)) return;
    reported.current = true;
    // Работа сдана — это важнее протокола: ошибка отправки ученику не мешает.
    await post("/proctoring", {
      token, unavailable: !startedAt.current, honestyIndex: proctor.honestyIndex, startedAt: 0, endedAt: Date.now(),
      violations: proctor.events.map(e => ({ type: e.type, severity: e.severity, description: e.description, timestamp: e.timestamp })), snapshots: snaps.current,
    }).catch(() => {});
  };

  // ── Разделы ──
  const finishSection = useCallback(async (auto: boolean) => {
    const sec = stateRef.current?.section;
    if (!sec || finishing.current) return;
    finishing.current = true; setBusy(true); setError(null);
    try {
      // Ответы не сохранились — раздел не закрываем: иначе они пропадут. По времени закрываем всё равно.
      const ok = await flush();
      if (!ok && !auto) { setError("Последние ответы ещё не отправлены: нет связи. Повторите, когда она появится."); return; }
      await beatNow();
      const { state: s } = await post<{ state: State }>("/finish-section", { token: tokenRef.current, sectionId: sec.id, auto, instance });
      if (s.status !== "in_progress") await reportRef.current();
      else if (s.section && s.section.id !== sec.id) setBanner(`${auto ? "Время раздела вышло. " : ""}Начался раздел «${s.section.title}»`);
      applyState(s);
    } catch (e) {
      if (e instanceof ExamError && e.o.code === "paused") syncAgain.current = true;
      else if (!refused(e) && !auto) setError((e as Error).message);
    } finally { finishing.current = false; setBusy(false); if (syncAgain.current) { syncAgain.current = false; void sync(); } }
  }, [flush, post, applyState, refused, sync, beatNow]);
  const deadline = state?.section?.deadline ?? null;
  // Время вышло — сдаём раздел; не получилось (нет связи) — повторяем раз в 5 секунд.
  useEffect(() => {
    if (!live || deadline === null) return;
    let tried = 0;
    const t = setInterval(() => { if (serverNow() < deadline || Date.now() - tried < 5000) return; tried = Date.now(); void finishSection(true); }, 500);
    return () => clearInterval(t);
  }, [live, deadline, finishSection]);
  useEffect(() => { if (!banner) return; const t = setTimeout(() => setBanner(null), 8000); return () => clearTimeout(t); }, [banner]);

  // ── Блокировка программы ──
  const lockApp = useCallback(async () => {
    if (!app || !security) return;
    await app.lock({ closeApps: security.closeApps, allowApps: security.allowApps, capture: security.capture, singleDisplay: security.singleDisplay, remote: security.remote });
  }, [app, security]);
  const paused = !!state?.pause;
  useEffect(() => {
    // После паузы блокировка возвращается: проктор мог снимать её.
    if (phase === "exam" && !gone && !taken && !paused) void lockApp();
    if (phase === "final") {
      void app?.unlock(); leaveFullscreen();
      if (!gone) { writeJson(copyKey, null); void app?.save(null).catch(() => {}); }
    }
  }, [phase, gone, taken, paused, lockApp, app, copyKey]);

  const begin = async () => {
    setBusy(true); setError(null);
    try {
      if (security?.fullscreen) await goFullscreen();
      await lockApp();
      const j = await post<{ state: State }>("/begin", { token, instance });
      applyState(j.state); void sync();
    } catch (e) { void app?.unlock(); leaveFullscreen(); if (!refused(e)) setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const callProctor = () => { setCalled(true); beat.push({ t: "CALL" }, true); setTimeout(() => setCalled(false), 60_000); };
  const reset = () => { for (const k of [storeKey, pendKey, copyKey, marksKey, `${storeKey}_events`]) writeJson(k, null); void app?.save(null).catch(() => {}); restartPage(); };

  // ── Экраны ──
  const panel = lookOpen && <div className="ex !min-h-0" {...lookAttrs(look)}><LookPanel look={look} set={setLook} onClose={() => setLookOpen(false)} /></div>;
  if (phase === "loading") return <Page look={look} legal={false}><p className="ex-muted text-center">Загружаем…</p></Page>;
  if (phase === "offline") return (
    <Page look={look} legal={false}>
      <h1>Нет связи</h1>
      <p className="mt-2">Проверьте интернет. Страница откроется сама, когда связь появится.{token ? " Ответы сохранены на этом устройстве." : ""}</p>
      {token && <button className="ex-btn mt-5" onClick={() => void saveFile()}>Сохранить работу в файл</button>}
    </Page>
  );
  if (!info) return <Page look={look}><h1>Экзамен не открылся</h1><p className="mt-2">{error}</p><Link className="ex-link inline-block mt-5" to="/exam">Ввести другой код</Link></Page>;
  if (resultMode || (phase === "final" && !state && !gone)) return <ResultLookup info={info} code={C} look={look} />;

  if (phase === "final") {
    const title = gone === "moved" ? "Работа продолжается на другом компьютере" : gone === "annulled" ? "Работа аннулирована" : endedBy ? "Работу завершил проктор" : "Работа сдана";
    const mode = info.exam.resultsMode;
    return (
      <Page look={look} org={info.org}>
        <h1>{title}</h1>
        {gone === "annulled" && <p className="mt-2">Если считаете это ошибкой, обратитесь к проктору. Не закрывайте страницу: если решение отменят, тест продолжится здесь.</p>}
        {!gone && endedBy && <p className="mt-2">Ответы сохранены и будут проверены.</p>}
        {gone !== "moved" && <><p className="ex-muted mt-6">Номер работы, сохраните его</p><p className="ex-num text-4xl font-semibold tracking-wider">{state?.shortId || saved.shortId}</p></>}
        {!gone && state?.result ? <div className="mt-6"><ResultCard r={state.result} /></div>
          : !gone && mode === "after_publish" ? <p className="mt-6">Результат появится после проверки. <Link to={`/exam/${C}/result`} className="ex-link">Узнать результат</Link></p>
          : !gone && mode === "never" ? <p className="mt-6">Результат сообщит организатор.</p> : null}
        <div className="flex gap-2 mt-8">
          {app && <button className="ex-btn" onClick={() => void app.quit()}>Закрыть программу</button>}
          <button className="ex-btn" onClick={reset}>Начать заново под другим именем</button>
        </div>
      </Page>
    );
  }
  if (phase === "login") return (
    <Login info={info} code={C} refToken={refToken} look={look} post={post} note={error} onStarted={(t, shortId, s) => {
      for (const k of [pendKey, copyKey, marksKey, `${storeKey}_events`]) writeJson(k, null);
      pending.current = {}; recent.current = {}; setMarks(NO_MARKS); setError(null);
      writeJson(storeKey, { token: t, shortId }); setToken(t); tokenRef.current = t;
      if (s.waitingStart) applyState(s); else void sync(true).catch(e => setError((e as Error).message));
    }} />
  );
  if (phase === "welcome" && state) return (
    <>
      <Welcome info={info} state={state} look={look} onLook={() => setLookOpen(true)} stream={stream} camFail={camFail} openCamera={openCamera} needCamera={proctorOn || info.exam.registration.photo}
        onPhoto={photo => post("/photo", { token, photo })} onBegin={begin} onLock={() => void lockApp().catch(() => {})} error={error} busy={busy} />
      {emergency && <Emergency code={C} token={token} offline={offline} onClose={() => setEmergency(false)} onDone={a => { setEmergency(false); if (a === "restart") restartPage(); else void sync(); }} />}
      {panel}
    </>
  );
  if (!state?.section && !state?.pause) return <Page look={look} legal={false}><p className="ex-muted text-center">Загружаем…</p></Page>;

  const veil = taken ? "taken" : state.pause ? "pause" : lost ? "lost" : guard.offScreen ? "screen" : null;
  const number = <p className="ex-muted text-sm mt-8">Работа <HoldNumber value={state.shortId} onHold={() => setEmergency(true)} /></p>;
  const callButton = <button className="ex-btn" disabled={called} onClick={callProctor}>{called ? "Проктор вызван" : "Позвать проктора"}</button>;
  return (
    <div className={`ex ${info.exam.security.clipboard ? "ex-locked" : ""}`} {...lookAttrs(look)}>
      <div inert={!!veil || !!message || emergency} style={veil ? { visibility: "hidden" } : undefined}>
        {state.section && <Runner examTitle={info.exam.title} shortId={state.shortId} sec={state.section} secNo={state.current + 1} secCount={state.sections.length} nextTitle={state.sections[state.current + 1]?.title || null}
          layout={info.exam.layout === "list" ? "list" : "paged"} answers={answers} onAnswer={setAnswer} marks={marks} setMarks={setMarks} save={saveState} busy={busy} error={error}
          banner={banner || (beat.lost && !linkPause ? "Нет связи. Ответы сохраняются на устройстве и отправятся сами." : null)} live={live && !veil}
          onTrack={beat.addTrack} onPlace={x => { place.current = x; }} onFinish={() => void finishSection(false)} onLook={() => setLookOpen(true)} onCall={callProctor} called={called}
          camera={!proctorOn ? null : camOk ? "Камера включена" : camFail ? "Камера недоступна" : "Включаем камеру"}
          onRestart={() => { beat.push({ t: "RELOAD" }); void flush().finally(() => beatNow().finally(restartPage)); }} onEmergency={() => setEmergency(true)} />}
      </div>
      {proctorOn && (
        // Ученик себя не видит: видео нужно только для проверки кадра и снимков проктору. display:none остановил бы его.
        <div className="fixed bottom-0 left-0 w-px h-px overflow-hidden opacity-0 pointer-events-none" aria-hidden>
          <video ref={videoRef} muted playsInline className="w-40 h-24" /><canvas ref={canvasRef} className="hidden" />
        </div>
      )}
      {proctorOn && camFail && !veil && <button className="ex-btn small fixed right-3 bottom-[70px] z-30" onClick={() => void openCamera()}>Включить камеру</button>}
      <ProctoringWarningOverlay events={proctor.events} isActive={camOk && !veil} />

      {veil && (
        <div className="ex-veil" role="alertdialog" aria-live="assertive">
          <div className="max-w-md w-full">
            {veil === "taken" ? <>
              <h1>Работа открыта в другом окне</h1><p className="mt-2">Решать можно только в одном. Ответы сохранены.</p>
              <button className="ex-btn primary mt-6" onClick={() => void sync(true).catch(e => setError((e as Error).message))}>Продолжить здесь</button>
            </> : veil === "pause" ? <>
              <h1>{state.pause!.reason === "link" ? "Нужно разрешение проктора" : "Пауза"}</h1>
              <p className="mt-2">{state.pause!.reason === "link" ? "Связь пропадала слишком часто или надолго. Проктор разрешит продолжить." : "Тест остановил проктор. Он продолжится сам, когда паузу снимут."}</p>
              <p className="mt-2">Время не идёт, осталось <span className="ex-num">{clockText(state.pause!.leftMs)}</span>. Ответы сохранены.</p>
              <div className="mt-6">{callButton}</div>
            </> : veil === "lost" ? <>
              <h1>Нет связи</h1><p className="mt-2">Таймер остановлен, ответы сохранены на устройстве. Тест продолжится сам, когда связь появится.</p>
              <button className="ex-btn mt-6" onClick={() => { setLostHold(true); void saveFile(); }}>Сохранить работу в файл</button>
              {lostHold && <p className="ex-muted text-sm mt-2">Передайте файл проктору.</p>}
            </> : <>
              <h1>Вернитесь в полный экран</h1><p className="mt-2">Вопросы скрыты. Время идёт.</p>
              <button className="ex-btn primary mt-6" onClick={() => void goFullscreen()}>Вернуться к тесту</button>
            </>}
            {number}
          </div>
        </div>
      )}
      {message && (
        <div className="ex-dim" style={{ zIndex: 80 }} role="alertdialog" aria-label="Сообщение проктора">
          <div className="ex-dialog"><h2>Сообщение проктора</h2><p className="mt-3 whitespace-pre-line break-words">{message.text}</p><button autoFocus className="ex-btn primary mt-6 w-full" onClick={readMessage}>Понятно</button></div>
        </div>
      )}
      {emergency && <Emergency code={C} token={token} offline={offline} onClose={() => setEmergency(false)} onDone={a => { setEmergency(false); if (a === "restart") restartPage(); else void sync(); }} />}
      {panel}
    </div>
  );
}
const GUARD_OFF = { preset: "custom" as const, where: "any" as const, fullscreen: false, clipboard: false, closeApps: false, allowApps: [], capture: false, singleDisplay: false, remote: false, link: { pause: true, maxDrops: 0, maxMinutes: 0, waitMinutes: 0 } };
