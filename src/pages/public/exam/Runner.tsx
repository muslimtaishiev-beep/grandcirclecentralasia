import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, ChevronUp, Eye, EyeOff, Hand, MoreHorizontal, RotateCw, Type, X } from "lucide-react";
import QuestionFactory from "../../../components/tests/QuestionFactory";
import type { SectionState } from "./api";
import { serverNow } from "./clock";
import { HoldNumber } from "./Page";

/**
 * Экран теста: сверху раздел и таймер, снизу навигация и карта вопросов.
 * Пометки «вернуться» и зачёркнутые варианты живут на устройстве — на ответ
 * и балл они не влияют.
 */
export interface Marks { flag: string[]; struck: Record<string, string[]>; cur: string }
export const NO_MARKS: Marks = { flag: [], struck: {}, cur: "" };
export type SaveState = "saved" | "saving" | "offline";

/** Остаток времени; перерисовывает только себя, а не весь экран с вопросом. */
export function useLeft(deadline: number | null): number {
  const [, tick] = useState(0);
  useEffect(() => { if (deadline === null) return; const t = setInterval(() => tick(n => n + 1), 500); return () => clearInterval(t); }, [deadline]);
  return deadline === null ? 0 : Math.max(0, deadline - serverNow());
}
export const clockText = (ms: number) => { const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`; };

function Timer({ deadline }: { deadline: number }) {
  const left = useLeft(deadline);
  const [hide, setHide] = useState(false);
  const low = left < 5 * 60_000;
  return (
    <div className="flex items-center gap-1.5">
      {hide && !low ? <span className="ex-muted text-sm">Время скрыто</span> : <span className={`ex-num text-xl font-semibold ${low ? "ex-warn" : ""}`} role="timer">{clockText(left)}</span>}
      {!low && <button className="ex-btn small !px-2 !border-transparent" onClick={() => setHide(h => !h)} aria-label={hide ? "Показать время" : "Скрыть время"} title={hide ? "Показать время" : "Скрыть время"}>{hide ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}</button>}
    </div>
  );
}

export default function Runner(p: {
  examTitle: string; shortId: string; sec: SectionState; secNo: number; secCount: number; nextTitle: string | null; layout: "paged" | "list";
  answers: Record<string, string>; onAnswer: (id: string, v: unknown) => void;
  marks: Marks; setMarks: (f: (m: Marks) => Marks) => void;
  save: SaveState; busy: boolean; error: string | null; banner: string | null;
  /** Тест идёт и виден: время вопроса считается. */
  live: boolean;
  onTrack: (id: string, d: { ms?: number; visits?: number; first?: number; burst?: boolean }) => void;
  onPlace: (x: { qid: string; qNo: number }) => void;
  onFinish: () => void; onLook: () => void; onCall: () => void; onRestart: () => void; onEmergency: () => void; called: boolean;
  /** Состояние камеры словами; само изображение видит только проктор. */
  camera?: string | null;
}) {
  const { sec, answers, marks, setMarks, layout } = p;
  const qs = sec.questions;
  const at = Math.max(0, qs.findIndex(q => q.id === marks.cur));
  const [review, setReview] = useState(false);
  const [map, setMap] = useState(false);
  const [menu, setMenu] = useState(false);
  const top = useRef<HTMLDivElement | null>(null);
  const done = (id: string) => !!String(answers[id] ?? "").trim();
  const q = qs[at];
  const go = useCallback((i: number) => {
    const id = qs[Math.min(qs.length - 1, Math.max(0, i))]?.id; if (!id) return;
    setReview(false); setMap(false); setMarks(m => ({ ...m, cur: id }));
    if (layout === "list") setTimeout(() => document.getElementById(`q-${id}`)?.scrollIntoView({ block: "start" }), 0);
    else top.current?.scrollTo({ top: 0 });
  }, [qs, setMarks, layout]);
  useEffect(() => { setReview(false); top.current?.scrollTo({ top: 0 }); }, [sec.id]);

  // ── Время вопроса: только пока он на экране, окно активно и нет паузы ──
  const { onTrack, onPlace } = p;
  const onQ = p.live && !review && q ? q.id : "";
  const spent = useRef<Record<string, number>>({});
  const firsts = useRef(new Set<string>(Object.keys(answers).filter(k => done(k))));
  useEffect(() => { if (q) onPlace({ qid: q.id, qNo: at + 1 }); }, [q, at, onPlace]);
  useEffect(() => {
    if (!onQ) return;
    onTrack(onQ, { visits: 1 });
    let last = performance.now();
    const add = () => { const n = performance.now(), ms = n - last; last = n; if (document.hidden || !document.hasFocus() || ms > 5000) return; spent.current[onQ] = (spent.current[onQ] || 0) + ms; onTrack(onQ, { ms }); };
    const t = setInterval(add, 1000);
    return () => { clearInterval(t); add(); };
  }, [onQ, onTrack]);
  const answer = (id: string, v: unknown) => {
    const next = typeof v === "string" ? v : JSON.stringify(v), was = String(answers[id] ?? "");
    if (!firsts.current.has(id) && next.trim()) { firsts.current.add(id); onTrack(id, { first: Math.round(spent.current[id] || 0) }); }
    // Длинный текст одним изменением: набрать его так нельзя.
    const typed = ["text_input", "free_text", "two_step"].includes(String(qs.find(x => x.id === id)?.type));
    if (typed && next.length - was.length >= 12) onTrack(id, { burst: true });
    p.onAnswer(id, v);
  };

  // Лентой: текущий вопрос — тот, что в верхней части экрана.
  const onScroll = () => {
    if (layout !== "list" || !top.current) return;
    const mid = top.current.getBoundingClientRect().top + top.current.clientHeight * 0.35; let id = qs[0]?.id;
    top.current.querySelectorAll<HTMLElement>("[data-q]").forEach(el => { if (el.getBoundingClientRect().top <= mid) id = el.dataset.q!; });
    if (id && id !== marks.cur) setMarks(m => ({ ...m, cur: id! }));
  };
  const flag = (id: string) => setMarks(m => ({ ...m, flag: m.flag.includes(id) ? m.flag.filter(x => x !== id) : [...m.flag, id] }));
  const strike = (id: string) => (opt: string) => setMarks(m => { const s = m.struck[id] || []; return { ...m, struck: { ...m.struck, [id]: s.includes(opt) ? s.filter(x => x !== opt) : [...s, opt] } }; });
  const blockOf = useMemo(() => { const out: string[] = []; let t = ""; for (const x of qs) { t = sec.blocks?.find(b => b.first === x.id)?.title || t; out.push(t); } return out; }, [qs, sec.blocks]);
  const left = qs.filter(x => !done(x.id)).length;

  const card = (x: any, i: number) => (
    <article key={x.id} id={`q-${x.id}`} data-q={x.id} className="scroll-mt-4">
      <div className="flex items-center gap-3 mb-3 border-b pb-2" style={{ borderColor: "var(--ex-line)" }}>
        <span className="ex-num font-semibold">Вопрос {i + 1}</span>
        {blockOf[i] && <span className="ex-muted text-sm truncate">{blockOf[i]}</span>}
        {x.points !== 1 && x.points !== undefined && <span className="ex-muted text-sm ex-num">Баллов: {x.points}</span>}
        <button className="ex-btn small ml-auto" aria-pressed={marks.flag.includes(x.id)} onClick={() => flag(x.id)}><Bookmark className="w-4 h-4" fill={marks.flag.includes(x.id) ? "currentColor" : "none"} /><span className="hidden sm:inline">Вернуться позже</span></button>
      </div>
      <QuestionFactory question={x} value={answers[x.id] ?? ""} onChange={v => answer(x.id, v)} struck={marks.struck[x.id]} onStrike={strike(x.id)} />
    </article>
  );
  const grid = (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(42px,1fr))] gap-1.5">
      {qs.map((x, i) => (
        <button key={x.id} onClick={() => go(i)} aria-label={`Вопрос ${i + 1}${done(x.id) ? ", есть ответ" : ", без ответа"}${marks.flag.includes(x.id) ? ", отмечен" : ""}`} aria-current={i === at && !review ? "step" : undefined}
          className="relative h-10 border rounded-[3px] ex-num text-sm cursor-pointer"
          style={{ borderColor: done(x.id) || i === at ? "var(--ex-accent)" : "var(--ex-line)", background: done(x.id) ? "var(--ex-accent)" : "transparent", color: done(x.id) ? "var(--ex-on-accent)" : "inherit", borderStyle: done(x.id) ? "solid" : "dashed", boxShadow: i === at && !review ? "0 0 0 2px var(--ex-bg), 0 0 0 4px var(--ex-accent)" : undefined }}>
          {i + 1}{marks.flag.includes(x.id) && <Bookmark className="absolute -top-1.5 -right-1 w-4 h-4" fill="var(--ex-warn)" stroke="var(--ex-bg)" />}
        </button>
      ))}
    </div>
  );
  const legend = <p className="ex-muted text-sm mt-3">Закрашен: есть ответ. Пунктир: ответа нет. Закладка: вернуться позже.</p>;
  const finishText = p.nextTitle ? "Завершить раздел" : "Сдать работу";

  return (
    <div className="h-dvh flex flex-col">
      <header className="shrink-0 border-b" style={{ borderColor: "var(--ex-line)" }}>
        <div className="px-4 lg:px-6 h-16 flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="font-semibold truncate">{sec.title}</div>
            <div className="ex-muted text-[13px] truncate ex-num">Раздел {p.secNo} из {p.secCount} · работа <HoldNumber value={p.shortId} onHold={p.onEmergency} /></div>
          </div>
          <Timer deadline={sec.deadline} />
          <div className="hidden sm:flex items-center gap-2">
            <button className="ex-btn small" onClick={p.onLook}><Type className="w-4 h-4" />Вид</button>
            <button className="ex-btn small" onClick={p.onCall} disabled={p.called}><Hand className="w-4 h-4" />{p.called ? "Проктор вызван" : "Позвать проктора"}</button>
          </div>
          <div className="relative">
            <button className="ex-btn small !px-2" aria-label="Ещё" aria-expanded={menu} onClick={() => setMenu(m => !m)}><MoreHorizontal className="w-4 h-4" /></button>
            {menu && <>
              <div className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
              <div className="absolute right-0 top-11 z-50 w-60 border rounded p-1.5 grid gap-1" style={{ background: "var(--ex-bg)", borderColor: "var(--ex-line)" }} onClick={() => setMenu(false)}>
                <button className="ex-btn small !justify-start !border-transparent sm:!hidden" onClick={p.onLook}><Type className="w-4 h-4" />Вид</button>
                <button className="ex-btn small !justify-start !border-transparent sm:!hidden" onClick={p.onCall} disabled={p.called}><Hand className="w-4 h-4" />{p.called ? "Проктор вызван" : "Позвать проктора"}</button>
                <button className="ex-btn small !justify-start !border-transparent" onClick={p.onRestart}><RotateCw className="w-4 h-4" />Перезапустить экран</button>
              </div>
            </>}
          </div>
        </div>
      </header>
      {p.banner && <div role="status" className="shrink-0 px-4 lg:px-6 py-2 text-sm border-b" style={{ background: "var(--ex-accent-soft)", borderColor: "var(--ex-line)" }}>{p.banner}</div>}

      <main ref={top} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
        <div className="max-w-3xl mx-auto px-4 py-6 lg:py-8">
          {review ? (
            <div>
              <h1>Проверка перед сдачей</h1>
              <p className="ex-muted mt-1 mb-5 ex-num">{left ? `Без ответа: ${left}` : "На все вопросы есть ответ"}{marks.flag.some(f => qs.some(x => x.id === f)) ? ` · отмечено: ${qs.filter(x => marks.flag.includes(x.id)).length}` : ""}</p>
              {grid}{legend}
              <p className="mt-6">{p.nextTitle ? `Дальше раздел «${p.nextTitle}». Вернуться к этому будет нельзя.` : "После сдачи изменить ответы нельзя."}</p>
              {p.error && <p className="ex-warn mt-3" role="alert">{p.error}</p>}
              <div className="flex flex-wrap gap-2 mt-4"><button className="ex-btn" onClick={() => setReview(false)}>Вернуться к вопросам</button><button className="ex-btn primary" disabled={p.busy} onClick={p.onFinish}>{p.busy ? "Отправляем…" : finishText}</button></div>
            </div>
          ) : layout === "list" ? <div className="space-y-10">{qs.map(card)}</div> : q ? card(q, at) : null}
        </div>
      </main>

      {map && (
        <div className="ex-dim" style={{ zIndex: 50, placeItems: "end center" }} onClick={() => setMap(false)}>
          <div className="ex-dialog !max-w-2xl mb-16 max-h-[70dvh] overflow-auto" role="dialog" aria-label="Все вопросы" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4"><h2>{sec.title}</h2><button className="ex-btn small !px-2" onClick={() => setMap(false)} aria-label="Закрыть"><X className="w-4 h-4" /></button></div>
            {grid}{legend}
            <button className="ex-btn mt-4" onClick={() => { setMap(false); setReview(true); }}>Проверить всё</button>
          </div>
        </div>
      )}
      <footer className="shrink-0 border-t pb-[env(safe-area-inset-bottom)]" style={{ borderColor: "var(--ex-line)" }}>
        <div className="px-4 lg:px-6 h-16 flex items-center gap-2 justify-between">
          <span className={`hidden md:block text-[13px] w-48 ${p.save === "offline" ? "ex-warn" : "ex-muted"}`} role="status">{p.save === "saved" ? "Ответы сохранены" : p.save === "saving" ? "Сохраняем…" : "Сохранено на устройстве"}{p.camera && <span className="block ex-muted">{p.camera}</span>}</span>
          <button className="ex-btn ex-num" onClick={() => setMap(true)} aria-haspopup="dialog">{review ? "Все вопросы" : <><span className="hidden sm:inline">Вопрос </span>{at + 1} из {qs.length}</>}<ChevronUp className="w-4 h-4" /></button>
          <div className="flex gap-2 md:w-48 justify-end">
            <button className="ex-btn" disabled={!review && at === 0} onClick={() => (review ? setReview(false) : go(at - 1))}>Назад</button>
            {!review && <button className="ex-btn primary" onClick={() => (at < qs.length - 1 ? go(at + 1) : setReview(true))}>Далее</button>}
          </div>
        </div>
      </footer>
    </div>
  );
}
