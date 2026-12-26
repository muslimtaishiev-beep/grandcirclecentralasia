import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowDown, ArrowUp, Loader2, MessageSquare, MoreHorizontal, Pause, Play, Plus, Settings2, Video } from "lucide-react";
import { Button, confirmDialog, toast } from "../../../components/ui";
import { useLive } from "../../../lib/useLive";
import { ATTENTION_LABEL, durationText, EVENT_LABEL, type AttentionLevel, type Counts, type SessionEvent } from "../../../shared/examSecurity";
import { gradeOf } from "../../../shared/questionnaires";
import type { Row as Applicant } from "../admissions/admissionApi";
import { card, input } from "../journals/components/ui";
import AttemptViewer from "./AttemptViewer";
import type { Api, ExamListItem } from "./examApi";
import ProctorPanel, { Frame, SEV, useFrames } from "./ProctorPanel";
import { AlertDrop, Drop, ProctorCode } from "./proctorTools";

/**
 * «Сейчас»: рабочее место проктора. Выбор экзамена, таблица с настраиваемыми
 * столбцами, действия с отмеченными или со всеми, панель ученика по нажатию.
 */
interface LiveRow {
  id: string; examId: string; examTitle: string; shortId: string; name: string; level: string; startedAt: number;
  section: string; sectionNo: number; sectionCount: number; deadline: number | null; waitingStart: boolean; applicantId: string | null; refNo: number | null; violations: number;
  link: "on" | "off" | "none"; lastSeen: number | null; pause: { at: number; reason: string; hold?: boolean } | null; frozenLeft: number | null;
  questionCount: number; qNo: number; answered: number | null; marked: number; app: string; platform: string; battery: number | null; charging: boolean | null; camera: "on" | "off" | "none";
  counts: Counts; attention: AttentionLevel; lastEvent: SessionEvent | null; callAt: number | null;
}
const no = (n: number) => `№ ${String(n).padStart(4, "0")}`;
const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600); return `${h ? `${h}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const LEVEL: Record<AttentionLevel, number> = { low: 0, medium: 1, high: 2 };
const PLATFORM: Record<string, string> = { mac: "Mac", win: "Windows", linux: "Linux", web: "Браузер" };
/** Зовёт проктора: вызов держится 5 минут. */
const calls = (r: LiveRow, t: number) => !!r.callAt && t - r.callAt < 5 * 60_000;
const rest = (r: LiveRow, t: number) => (r.frozenLeft !== null ? r.frozenLeft : r.deadline ? r.deadline - t : null);

type ColId = "exam" | "section" | "question" | "answered" | "marked" | "rest" | "link" | "attention" | "last" | "device" | "battery" | "camera" | "started";
const COLS: { id: ColId; label: string; on: boolean; sort: (r: LiveRow, t: number) => number | string }[] = [
  { id: "exam", label: "Экзамен", on: false, sort: r => r.examTitle }, { id: "section", label: "Раздел", on: true, sort: r => r.sectionNo }, { id: "question", label: "Вопрос", on: true, sort: r => r.qNo },
  { id: "answered", label: "Отвечено", on: true, sort: r => r.answered ?? -1 }, { id: "marked", label: "Отмечено", on: false, sort: r => r.marked }, { id: "rest", label: "Осталось", on: true, sort: (r, t) => rest(r, t) ?? Infinity },
  { id: "link", label: "Связь", on: true, sort: r => (r.link === "off" ? 0 : 1) }, { id: "attention", label: "Внимание", on: true, sort: r => -(LEVEL[r.attention] * 1000 + r.counts.HIGH * 10 + r.counts.MEDIUM) },
  { id: "last", label: "Последнее событие", on: true, sort: r => -(r.lastEvent?.at || 0) }, { id: "device", label: "Устройство", on: false, sort: r => r.platform }, { id: "battery", label: "Заряд", on: false, sort: r => r.battery ?? 101 },
  { id: "camera", label: "Камера", on: false, sort: r => r.camera }, { id: "started", label: "Начал", on: false, sort: r => r.startedAt },
];
interface View { cols: ColId[]; dense: boolean; cams?: boolean; sort: ColId | "name"; desc: boolean }
const VIEW_KEY = "exam_live_view";
const readView = (): View => {
  const def: View = { cols: COLS.filter(c => c.on).map(c => c.id), dense: false, sort: "attention", desc: false };
  try { const v = JSON.parse(localStorage.getItem(VIEW_KEY) || "null"); return v && Array.isArray(v.cols) ? { ...def, ...v, cols: COLS.map(c => c.id).filter(id => v.cols.includes(id)) } : def; } catch { return def; }
};
const FILTERS = [["", "Все"], ["attention", "Внимание"], ["off", "Нет связи"], ["pause", "Пауза"], ["call", "Зовут"]] as const;

export default function LiveTab({ api, admApi, tenant }: { api: Api; admApi: Api | null; tenant: any }) {
  const tenantId = String(tenant?.id || ""); const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [live, setLive] = useState<LiveRow[] | null>(null);
  const [skew, setSkew] = useState(0); const [now, setNow] = useState(Date.now());
  const [psych, setPsych] = useState<Applicant[]>([]); const [exams, setExams] = useState<ExamListItem[]>([]);
  const [canReview, setCanReview] = useState(false); const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState(readView); const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>(""); const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false); const [full, setFull] = useState<LiveRow | null>(null);
  /** Открытая панель помнит последнюю строку: работу сдали — панель не исчезает. */
  const [last, setLast] = useState<LiveRow | null>(null);
  const examId = params.get("exam") || "", student = params.get("student") || "";
  const setParam = (k: string, v: string) => setParams(p => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  useEffect(() => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* недоступно */ } }, [view]);

  const load = useCallback(async () => {
    try { const j = await api("/live"); setLive(j.live); setCanReview(!!j.canReview); setSkew(j.now - Date.now()); setError(null); } catch (e: any) { setError(e.message); }
  }, [api]);
  const loadSide = useCallback(async () => {
    if (!admApi) return;
    admApi("/applicants").then(j => setPsych((j.applicants as Applicant[]).filter(r => Object.values(r.stages).some(s => s.status === "draft")))).catch(() => {});
    api("/exams").then(j => setExams(j.exams)).catch(() => {});
  }, [api, admApi]);
  useEffect(() => { void load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, [load]);
  useEffect(() => { void loadSide(); const t = setInterval(loadSide, 30_000); return () => clearInterval(t); }, [loadSide]);
  useLive(tenant?.id, ["exams"], () => { void load(); });
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const t = now + skew;
  const running = useMemo(() => [...(live || []).reduce((m, r) => m.set(r.examId, { title: r.examTitle, n: (m.get(r.examId)?.n || 0) + 1 }), new Map<string, { title: string; n: number }>())], [live]);
  const inExam = (live || []).filter(r => !examId || r.examId === examId);
  const pass = (r: LiveRow, f: string) => (f === "attention" ? r.attention !== "low" : f === "off" ? r.link === "off" : f === "pause" ? !!r.pause : f === "call" ? calls(r, t) : true);
  const col = COLS.find(c => c.id === view.sort);
  const rows = inExam.filter(r => pass(r, filter) && (!q.trim() || `${r.name} ${r.shortId} ${r.level}`.toLowerCase().includes(q.trim().toLowerCase()))).sort((a, b) => {
    // Кто зовёт — всегда сверху, какой бы ни была сортировка.
    const c = Number(calls(b, t)) - Number(calls(a, t)); if (c) return c;
    const x = col ? col.sort(a, t) : a.name, y = col ? col.sort(b, t) : b.name;
    const d = typeof x === "string" ? x.localeCompare(String(y), "ru", { numeric: true }) : x - Number(y);
    return (view.desc ? -d : d) || a.name.localeCompare(b.name, "ru");
  });
  const open = (live || []).find(r => r.id === student) || (last?.id === student ? last : null);
  const seen = useRef(""); useEffect(() => { const r = (live || []).find(x => x.id === student); if (r) { setLast(r); seen.current = r.id; } }, [live, student]);
  // Ссылка из уведомления на уже сданную работу: в «Сейчас» её нет — показываем саму работу.
  const missing = !!student && !!live && !open && !!examId;

  /** Действие с отмеченными; никто не отмечен — со всеми, кто виден в выбранном экзамене. */
  const targets = picked.size ? inExam.filter(r => picked.has(r.id)) : rows;
  const run = async (action: string, extra: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      const by = targets.reduce((m, r) => m.set(r.examId, [...(m.get(r.examId) || []), r.id]), new Map<string, string[]>());
      let ok = 0; const bad: string[] = [];
      for (const [id, ids] of by) { const j = await api(`/exams/${id}/live`, { method: "POST", body: JSON.stringify({ action, ids, ...extra }) }); ok += j.ok; bad.push(...(j.errors || []).map((e: { error: string }) => e.error)); }
      if (ok) toast.success(`${done}: ${ok}`); if (bad.length) toast.error(bad[0]); if (!ok && !bad.length) toast(`Некому: ${done.toLowerCase()}`);
      setPicked(new Set()); void load();
    } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };
  const toggleCol = (id: ColId) => setView(v => ({ ...v, cols: v.cols.includes(id) ? v.cols.filter(c => c !== id) : COLS.map(c => c.id).filter(c => c === id || v.cols.includes(c)) }));
  const importWork = async (file: File | undefined, id: string) => {
    if (!file) return;
    try { const f = JSON.parse(await file.text()); const j = await api(`/exams/${id}/import-work`, { method: "POST", body: JSON.stringify({ payload: f.payload, sig: f.sig }) }); toast.success(`${j.name}: изменилось ответов ${j.changed}`); await load(); }
    catch (e: any) { toast.error(e instanceof SyntaxError ? "Это не файл работы" : e.message); }
  };
  /** Ученик — на странице экзамена его класса. */
  const openApplicant = (id: string, grade: string) => {
    const g = gradeOf(grade); const exam = exams.find(e => g !== null && (e.grades || []).includes(g));
    navigate(exam ? `/workspace/${tenantId}/exams/${exam.id}?open=${id}` : `/workspace/${tenantId}/exams?tab=admissions&open=${id}`);
  };

  if (!live) return error ? <div className="text-sm text-rose-600">{error}</div> : <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-[var(--text-muted)]" /></div>;
  const pad = view.dense ? "px-3 py-1" : "px-3 py-2.5";
  const cell = (r: LiveRow, id: ColId): React.ReactNode => {
    const left = rest(r, t);
    switch (id) {
      case "exam": return r.examTitle;
      case "section": return r.waitingStart ? <span className="text-[var(--text-muted)]">вводные экраны</span> : <>{r.sectionNo}/{r.sectionCount} {r.section}</>;
      case "question": return r.qNo ? `${r.qNo} из ${r.questionCount}` : "";
      case "answered": return r.answered === null || r.waitingStart ? "" : `${r.answered} из ${r.questionCount}`;
      case "marked": return r.marked || "";
      case "rest": return left === null ? "" : r.pause ? <span title="Пауза">{clock(left)} <span className="text-[var(--text-muted)]">пауза</span></span> : left <= 0 ? "время вышло" : <span className={left < 5 * 60_000 && r.frozenLeft === null ? "text-rose-700 dark:text-rose-400 font-semibold" : ""}>{clock(left)}{r.frozenLeft !== null && <span className="text-[var(--text-muted)]"> стоит</span>}</span>;
      case "link": return r.link === "off" ? <span className="text-rose-700 dark:text-rose-400">нет, {durationText(t - r.lastSeen!)}</span> : r.link === "on" ? "есть" : "";
      case "attention": return <span title={`Серьёзных ${r.counts.HIGH}, средних ${r.counts.MEDIUM}`} className={r.attention === "high" ? SEV.HIGH.c : r.attention === "medium" ? SEV.MEDIUM.c : "text-[var(--text-muted)]"}>{ATTENTION_LABEL[r.attention]}{r.counts.HIGH + r.counts.MEDIUM ? ` · ${r.counts.HIGH + r.counts.MEDIUM}` : ""}</span>;
      case "last": return r.lastEvent ? <span className={SEV[r.lastEvent.s].c}>{EVENT_LABEL[r.lastEvent.t] || r.lastEvent.t}, {new Date(r.lastEvent.at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</span> : "";
      case "device": return r.platform ? `${PLATFORM[r.platform] || r.platform}${r.app ? ` ${r.app}` : ""}` : "";
      case "battery": return r.battery === null ? "" : <span className={r.battery < 20 && !r.charging ? "text-rose-700 dark:text-rose-400" : ""}>{r.battery}%{r.charging ? ", заряжается" : ""}</span>;
      case "camera": return r.camera === "none" ? "" : r.camera === "on" ? "есть" : <span className="text-rose-700 dark:text-rose-400">нет</span>;
      case "started": return new Date(r.startedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    }
  };
  const head = (id: ColId | "name", label: string) => (
    <th key={id} className={`${pad} text-left font-medium whitespace-nowrap`} aria-sort={view.sort === id ? (view.desc ? "descending" : "ascending") : undefined}>
      <button className="inline-flex items-center gap-1 hover:text-[var(--text-main)]" onClick={() => setView(v => ({ ...v, sort: id, desc: v.sort === id ? !v.desc : false }))}>{label}{view.sort === id && (view.desc ? <ArrowDown className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />)}</button>
    </th>
  );
  const withCam = rows.filter(r => r.camera !== "none"), cams = !!view.cams && canReview && withCam.length > 0;
  const who = picked.size ? `Отмечено: ${picked.size}` : "Все";
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Экзамен" className={`${input} !w-auto max-w-full font-medium`} value={running.some(([id]) => id === examId) || !examId ? examId : ""} onChange={e => { setParam("exam", e.target.value); setPicked(new Set()); }}>
            <option value="">Все экзамены · {live.length}</option>{running.map(([id, x]) => <option key={id} value={id}>{x.title} · {x.n}</option>)}
          </select>
          {live.length > 0 && <input className={`${input} !w-52`} value={q} onChange={e => setQ(e.target.value)} placeholder="Имя или номер работы" />}
          <div className="ml-auto flex flex-wrap gap-2">
            {canReview && withCam.length > 0 && <Button size="sm" aria-pressed={cams} icon={<Video className="w-3.5 h-3.5" />} onClick={() => setView(v => ({ ...v, cams: !cams }))}>{cams ? "Таблица" : "Камеры"}</Button>}
            {canReview && <ProctorCode api={api} />}
            {canReview && <AlertDrop api={api} />}
            <Drop label="Столбцы" icon={<Settings2 className="w-3.5 h-3.5" />} width={240}>
              {() => <div className="space-y-1.5 text-sm">{COLS.map(c => <label key={c.id} className="flex items-center gap-2"><input type="checkbox" checked={view.cols.includes(c.id)} onChange={() => toggleCol(c.id)} />{c.label}</label>)}<label className="flex items-center gap-2 pt-2 mt-2 border-t border-[var(--border-color)]"><input type="checkbox" checked={view.dense} onChange={e => setView(v => ({ ...v, dense: e.target.checked }))} />Плотные строки</label></div>}
            </Drop>
          </div>
        </div>
        {live.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-y border-[var(--border-color)] py-2">
            <div className="flex flex-wrap gap-1 mr-auto">
              {FILTERS.map(([k, l]) => { const n = inExam.filter(r => pass(r, k)).length; return <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)} className={`px-2.5 py-1 rounded text-sm ${filter === k ? "bg-[var(--bg-surface-hover)] text-[var(--text-main)] font-medium" : "text-[var(--text-muted)] hover:text-[var(--text-main)]"}`}>{l} <span className="tabular-nums">{n}</span></button>; })}
            </div>
            {canReview && targets.length > 0 && <>
              <span className="text-sm text-[var(--text-muted)]">{who}</span>
              <Button size="sm" disabled={busy} icon={<Pause className="w-3.5 h-3.5" />} onClick={() => run("pause", {}, "На паузе")}>Пауза</Button>
              <Button size="sm" disabled={busy} icon={<Play className="w-3.5 h-3.5" />} onClick={() => run("resume", {}, "Продолжили")}>Продолжить</Button>
              <Drop label="Время" icon={<Plus className="w-3.5 h-3.5" />} width={220} disabled={busy}>{close => <TimeForm onAdd={m => { close(); void run("extend", { minutes: m }, `Добавлено ${m} мин`); }} />}</Drop>
              <Drop label="Сообщение" icon={<MessageSquare className="w-3.5 h-3.5" />} width={320} disabled={busy}>{close => <MessageForm onSend={text => { close(); void run("message", { text }, "Отправлено"); }} />}</Drop>
              <Drop label="Ещё" icon={<MoreHorizontal className="w-3.5 h-3.5" />} width={240} disabled={busy}>
                {close => (
                  <div className="grid gap-1.5">
                    <Button size="sm" onClick={() => { close(); void run("restart", {}, "Перезапуск отправлен"); }}>Перезапустить экран</Button>
                    {(examId || running.length === 1) && <label className="inline-flex items-center justify-center px-3 py-1.5 rounded-lg text-sm font-medium border border-[var(--border-color)] cursor-pointer hover:bg-[var(--bg-surface-hover)]">Загрузить файл работы<input type="file" accept=".json" className="sr-only" onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; close(); void importWork(f, examId || running[0][0]); }} /></label>}
                    <Button size="sm" variant="danger" onClick={async () => { close(); if (await confirmDialog({ title: `Завершить работы: ${targets.length}?`, message: "Результат посчитается по текущим ответам", confirmLabel: "Завершить", danger: true })) void run("finish", {}, "Завершено"); }}>Завершить работы</Button>
                  </div>
                )}
              </Drop>
            </>}
          </div>
        )}
        {error && <div className="text-sm text-rose-600">{error}</div>}
        {!rows.length ? <p className="py-12 text-center text-sm text-[var(--text-muted)]">{live.length ? "Никого не найдено" : "Сейчас никто не пишет тест"}</p> : cams ? <Cameras api={api} rows={withCam} onOpen={id => setParam("student", id)} /> : (
          <div className="overflow-x-auto border border-[var(--border-color)] rounded-md bg-[var(--bg-surface)]">
            <table className="w-full text-sm tabular-nums text-[var(--text-main)]">
              <thead className="text-xs text-[var(--text-muted)] border-b border-[var(--border-color)]"><tr>
                {canReview && <th className="pl-3 w-8"><input type="checkbox" aria-label="Отметить всех" checked={rows.every(r => picked.has(r.id))} onChange={e => setPicked(e.target.checked ? new Set(rows.map(r => r.id)) : new Set())} /></th>}
                {head("name", "Ученик")}{COLS.filter(c => view.cols.includes(c.id)).map(c => head(c.id, c.label))}
              </tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id} className={`border-b last:border-b-0 border-[var(--border-color)] hover:bg-[var(--bg-surface-hover)] cursor-pointer ${student === r.id ? "bg-[var(--bg-surface-hover)]" : ""}`} onClick={() => setParam("student", r.id)}>
                    {canReview && <td className="pl-3" onClick={e => e.stopPropagation()}><input type="checkbox" aria-label={`Отметить: ${r.name}`} checked={picked.has(r.id)} onChange={() => setPicked(p => { const n = new Set(p); if (!n.delete(r.id)) n.add(r.id); return n; })} /></td>}
                    <td className={pad}><button className="font-medium text-[var(--text-main)] text-left" onClick={e => { e.stopPropagation(); setParam("student", r.id); }}>{r.name}</button>{calls(r, t) && <span className="ml-2 text-xs font-semibold text-rose-700 dark:text-rose-400">зовёт проктора</span>}{!view.dense && <div className="text-xs text-[var(--text-muted)]">{r.refNo ? no(r.refNo) : r.shortId}{r.level ? ` · ${r.level}` : ""}</div>}</td>
                    {COLS.filter(c => view.cols.includes(c.id)).map(c => <td key={c.id} className={`${pad} whitespace-nowrap`}>{cell(r, c.id)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {admApi && psych.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold text-[var(--text-main)]">На сессии · {psych.length}</h3>
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-2">
            {psych.map(r => {
              const s = Object.values(r.stages).find(x => x.status === "draft")!;
              return (
                <button key={r.id} className={`${card} p-3 text-left hover:border-[var(--accent)] transition`} onClick={() => openApplicant(r.id, r.child.grade)}>
                  <div className="font-medium text-[var(--text-main)]">{r.child.name}</div>
                  <div className="text-xs text-[var(--text-muted)]">{no(r.refNo)} · {r.child.grade} класс · {s.byName} · {new Date(s.at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {open && !full && <ProctorPanel api={api} canReview={canReview} onClose={() => { setParam("student", ""); setLast(null); }} onChanged={load} onOpenWork={() => setFull(open)}
        work={{ id: open.id, name: open.name, shortId: open.shortId, examTitle: open.examTitle, status: (live || []).some(r => r.id === open.id) ? "in_progress" : "finished", paused: !!open.pause, started: !open.waitingStart, camera: open.camera }} />}
      {full && <AttemptViewer tenant={tenant} attemptId={full.id} examId={full.examId} onClose={() => setFull(null)} onChanged={load} />}
      {missing && <AttemptViewer tenant={tenant} attemptId={student} examId={examId} onClose={() => setParam("student", "")} onChanged={load} />}
    </div>
  );
}

/** Все камеры сразу: последний кадр каждого, нарушения подписаны. */
function Cameras({ api, rows, onOpen }: { api: Api; rows: LiveRow[]; onOpen: (id: string) => void }) {
  const { frames, now } = useFrames(api, rows.slice(0, 60).map(r => r.id).sort());
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
      {rows.slice(0, 60).map(r => (
        <button key={r.id} className={`text-left rounded-md border p-1.5 bg-[var(--bg-surface)] hover:border-[var(--accent)] ${r.attention === "high" ? "border-rose-600" : "border-[var(--border-color)]"}`} onClick={() => onOpen(r.id)}>
          <Frame f={frames[r.id]} now={now} name={r.name} />
          <span className="block mt-1.5 text-sm font-medium truncate text-[var(--text-main)]">{r.name}</span>
          <span className={`block text-xs truncate ${r.attention === "low" ? "text-[var(--text-muted)]" : SEV[r.attention === "high" ? "HIGH" : "MEDIUM"].c}`}>{r.link === "off" ? "нет связи" : r.lastEvent && r.lastEvent.s !== "INFO" ? EVENT_LABEL[r.lastEvent.t] || r.lastEvent.t : `вопрос ${r.qNo || 1}`}</span>
        </button>
      ))}
    </div>
  );
}

function TimeForm({ onAdd }: { onAdd: (m: number) => void }) {
  const [m, setM] = useState("");
  const n = Math.round(Number(m));
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-1.5">{[5, 10, 15].map(x => <Button key={x} size="sm" onClick={() => onAdd(x)}>+{x}</Button>)}</div>
      <form className="flex gap-1.5" onSubmit={e => { e.preventDefault(); if (n >= 1) onAdd(Math.min(180, n)); }}><input className={input} inputMode="numeric" placeholder="Минут" value={m} onChange={e => setM(e.target.value.replace(/\D/g, "").slice(0, 3))} /><Button type="submit" size="sm" disabled={!(n >= 1)}>Добавить</Button></form>
    </div>
  );
}
function MessageForm({ onSend }: { onSend: (text: string) => void }) {
  const [v, setV] = useState("");
  return <form className="space-y-2" onSubmit={e => { e.preventDefault(); if (v.trim()) onSend(v.trim()); }}><textarea autoFocus className={input} rows={3} maxLength={300} value={v} onChange={e => setV(e.target.value)} placeholder="Текст на экран ученика" /><Button type="submit" size="sm" variant="primary" disabled={!v.trim()}>Отправить</Button></form>;
}
