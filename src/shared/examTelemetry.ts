/**
 * Экзамены: метрики по вопросам и сравнение работ между собой.
 * Считает сервер (у него есть ключи ответов), показывает кабинет.
 */
import { attentionOf, countEvents, durationText, eventReasons, type Attention, type AttentionReason, type Counts, type SessionEvent } from "./examSecurity.js";
import type { Attempt } from "./examRun.js";

/** Изменение ответа: что стало, когда и верно ли это по ключу. */
export interface AnswerChange { v: string; at: number; ok: boolean }
export interface QuestionTrack {
  /** Чистое время вопроса на экране, мс (окно активно, паузы нет). */
  ms: number;
  /** Сколько раз открывал. */
  visits: number;
  /** Чистое время до первого ответа, мс. */
  first: number | null;
  ch: AnswerChange[];
  /** Текст появился разом. */
  burst?: boolean;
}
export interface Telemetry { attemptId: string; examId: string; q: Record<string, QuestionTrack>; events: SessionEvent[]; updatedAt: number }

export const MAX_EVENTS = 500, MAX_CHANGES = 24;
export const emptyTrack = (): QuestionTrack => ({ ms: 0, visits: 0, first: null, ch: [] });

/** Приращения от программы ученика: { qid: { ms, visits, first?, burst? } }. */
export function applyTrackDelta(q: Record<string, QuestionTrack>, raw: unknown, allowed: Set<string>, maxMs: number): boolean {
  let changed = false;
  if (!raw || typeof raw !== "object") return false;
  for (const [id, d] of Object.entries(raw as Record<string, any>).slice(0, 200)) {
    if (!allowed.has(id)) continue;
    const t = q[id] || emptyTrack();
    const ms = Math.min(maxMs, Math.max(0, Math.round(Number(d?.ms) || 0)));
    const visits = Math.min(50, Math.max(0, Math.round(Number(d?.visits) || 0)));
    t.ms += ms; t.visits += visits;
    if (t.first === null && Number.isFinite(d?.first) && d.first >= 0) t.first = Math.min(Math.round(d.first), 12 * 3600_000);
    if (d?.burst === true) t.burst = true;
    q[id] = t; changed = true;
  }
  return changed;
}

/** Записать новый ответ. Набор одного и того же ответа по буквам — одно изменение. */
export function pushChange(t: QuestionTrack, v: string, ok: boolean, at: number) {
  const last = t.ch[t.ch.length - 1];
  const next = { v: v.slice(0, 80), at, ok };
  if (last && last.v === next.v) return;
  if (last && at - last.at < 4000 && (next.v.startsWith(last.v) || last.v.startsWith(next.v))) t.ch[t.ch.length - 1] = next;
  else if (t.ch.length < MAX_CHANGES) t.ch.push(next);
  else t.ch[t.ch.length - 1] = next;
}

/** Переходы между ответами: верный → неверный, неверный → верный. */
export function flips(ch: AnswerChange[]) {
  let rw = 0, wr = 0, ww = 0;
  for (let i = 1; i < ch.length; i++) {
    if (!ch[i - 1].v.trim()) continue;
    if (ch[i - 1].ok && !ch[i].ok) rw++; else if (!ch[i - 1].ok && ch[i].ok) wr++; else if (!ch[i].ok) ww++;
  }
  return { rw, wr, ww };
}

export const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const a = [...xs].sort((x, y) => x - y), m = a.length >> 1;
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
};

// ── Сводка для кабинета ─────────────────────────────────────────────────

/** Вопрос ученика в сводке. */
export interface QuestionInsight { ms: number; visits: number; first: number | null; changes: number; rw: number; wr: number; burst: boolean }
export interface PersonInsight {
  id: string; name: string; level: string; percent: number | null; status: Attempt["status"];
  q: Record<string, QuestionInsight>;
  counts: Counts; awayMs: number; lostMs: number; pausedMs: number; activeMs: number;
  attention: Attention;
}
export interface QuestionTiming { qid: string; medianMs: number; correctMs: number; wrongMs: number; changed: number; rw: number; wr: number; /** Различает сильных и слабых: −1…1, null — мало работ. */ discrimination: number | null; answers: { answer: string; count: number; correct: boolean }[] }
export interface SimilarPair { a: string; b: string; aName: string; bName: string; /** Одинаковых неверных / оба ошиблись. */ same: number; bothWrong: number; score: number; near: number; level: "medium" | "high"; questions: string[] }
export interface Insights { people: PersonInsight[]; questions: QuestionTiming[]; pairs: SimilarPair[]; tracked: number }

/** С какого числа работ сравнение с классом имеет смысл. */
export const MIN_CLASS = 8;

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();

export function buildInsights(attempts: Attempt[], tele: Map<string, Telemetry>): Insights {
  const list = attempts.filter(a => !a.superseded && a.status !== "annulled");
  const done = list.filter(a => a.status === "finished" && a.result);
  type Cell = { a: Attempt; answer: string; correct: boolean; ms: number; at: number | null };
  const byQ = new Map<string, Cell[]>();
  for (const a of done) for (const it of a.result!.items) {
    const t = tele.get(a.id)?.q?.[it.qid];
    byQ.set(it.qid, [...(byQ.get(it.qid) || []), { a, answer: it.answer, correct: it.correct, ms: t?.ms || 0, at: t?.ch?.length ? t.ch[t.ch.length - 1].at : null }]);
  }

  // Вопросы.
  const ranked = [...done].sort((x, y) => y.result!.percent - x.result!.percent);
  const third = Math.max(1, Math.round(ranked.length * 0.3));
  const strong = new Set(ranked.slice(0, third).map(a => a.id)), weak = new Set(ranked.slice(-third).map(a => a.id));
  const questions: QuestionTiming[] = [...byQ].map(([qid, cells]) => {
    const timed = cells.filter(c => c.ms > 0);
    const counts = new Map<string, { answer: string; count: number; correct: boolean }>();
    for (const c of cells) {
      const k = norm(c.answer);
      const x = counts.get(k) || { answer: c.answer.trim(), count: 0, correct: c.correct };
      x.count++; counts.set(k, x);
    }
    let rw = 0, wr = 0, changed = 0;
    for (const c of cells) { const f = flips(tele.get(c.a.id)?.q?.[qid]?.ch || []); rw += f.rw; wr += f.wr; if (f.rw + f.wr + f.ww) changed++; }
    const share = (ids: Set<string>) => { const xs = cells.filter(c => ids.has(c.a.id)); return xs.length ? xs.filter(c => c.correct).length / xs.length : 0; };
    return {
      qid, medianMs: median(timed.map(c => c.ms)), correctMs: median(timed.filter(c => c.correct).map(c => c.ms)), wrongMs: median(timed.filter(c => !c.correct).map(c => c.ms)),
      changed, rw, wr, discrimination: done.length >= MIN_CLASS ? Math.round((share(strong) - share(weak)) * 100) / 100 : null,
      answers: [...counts.values()].sort((x, y) => y.count - x.count).slice(0, 12),
    };
  });

  // Похожие работы: редкая общая ошибка весит больше частой.
  const wrong = new Map<string, Map<string, { v: string; at: number | null }>>();
  const share = new Map<string, number>();
  for (const [qid, cells] of byQ) {
    const c = new Map<string, number>();
    for (const x of cells) if (!x.correct && x.answer.trim()) {
      const v = norm(x.answer); c.set(v, (c.get(v) || 0) + 1);
      if (!wrong.has(x.a.id)) wrong.set(x.a.id, new Map());
      wrong.get(x.a.id)!.set(qid, { v, at: x.at });
    }
    for (const [v, n] of c) share.set(`${qid}|${v}`, n / cells.length);
  }
  const pairs: SimilarPair[] = [];
  for (let i = 0; i < done.length; i++) for (let j = i + 1; j < done.length; j++) {
    const A = wrong.get(done[i].id), B = wrong.get(done[j].id);
    if (!A || !B) continue;
    let same = 0, both = 0, score = 0, near = 0; const qs: string[] = [];
    for (const [qid, x] of A) {
      const y = B.get(qid); if (!y) continue;
      both++;
      if (x.v !== y.v) continue;
      same++; qs.push(qid); score += -Math.log2(Math.max(0.01, share.get(`${qid}|${x.v}`) || 1));
      if (x.at && y.at && Math.abs(x.at - y.at) < 30_000) near++;
    }
    if (same < 3 || same / both < 0.6) continue;
    // Весь класс идёт по вопросам в одном темпе: совпадение по времени — слабый довод, решает редкость ошибки.
    const s = Math.round((score + near * 0.5) * 10) / 10;
    if (s < 9) continue;
    pairs.push({ a: done[i].id, b: done[j].id, aName: done[i].student.name, bName: done[j].student.name, same, bothWrong: both, score: s, near, level: s >= 14 ? "high" : "medium", questions: qs });
  }
  pairs.sort((x, y) => y.score - x.score);

  // Люди.
  const correctMed = new Map(questions.map(q => {
    const xs = (byQ.get(q.qid) || []).filter(c => c.correct && c.ms > 0);
    return [q.qid, xs.length >= MIN_CLASS ? q.correctMs : 0] as const;
  }));
  const people: PersonInsight[] = list.map(a => {
    const t = tele.get(a.id);
    const q: Record<string, QuestionInsight> = {};
    let activeMs = 0;
    for (const [id, x] of Object.entries(t?.q || {})) {
      const f = flips(x.ch || []);
      q[id] = { ms: x.ms, visits: x.visits, first: x.first, changes: Math.max(0, (x.ch || []).length - 1), rw: f.rw, wr: f.wr, burst: !!x.burst };
      activeMs += x.ms;
    }
    const events = t?.events || [];
    const reasons: AttentionReason[] = eventReasons(events);
    const fast = (a.result?.items || []).filter(it => { const m = correctMed.get(it.qid) || 0, ms = q[it.qid]?.ms || 0; return it.correct && m > 0 && ms > 0 && ms < Math.max(3000, m * 0.25); });
    if (fast.length >= 3) reasons.push({ text: `Верные ответы намного быстрее класса: ${fast.length}`, weight: Math.min(4, 1 + Math.floor(fast.length / 3)), q: fast[0].qid });
    for (const p of pairs.filter(p => p.a === a.id || p.b === a.id).slice(0, 3)) {
      reasons.push({ text: `Одинаковые ошибки с «${p.a === a.id ? p.bName : p.aName}»: ${p.same} из ${p.bothWrong}${p.near ? `, почти одновременно ${p.near}` : ""}`, weight: p.level === "high" ? 6 : 3, q: p.questions[0] });
    }
    const sum = (types: string[]) => events.filter(e => types.includes(e.t)).reduce((n, e) => n + (e.ms || 0), 0);
    return {
      id: a.id, name: a.student.name, level: a.student.level, percent: a.result?.percent ?? null, status: a.status, q, counts: countEvents(events),
      awayMs: sum(["BLUR", "HIDDEN", "TAB_SWITCH"]), lostMs: sum(["LINK_LOST"]), pausedMs: sum(["RESUME"]), activeMs, attention: attentionOf(reasons),
    };
  });
  return { people, questions, pairs: pairs.slice(0, 100), tracked: tele.size };
}

export { durationText };
