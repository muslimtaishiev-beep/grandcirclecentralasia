import React, { useEffect, useMemo, useState } from "react";
import { Button } from "../../../components/ui";
import { ATTENTION_LABEL, durationText, type AttentionLevel } from "../../../shared/examSecurity";
import { MIN_CLASS, type Insights, type PersonInsight } from "../../../shared/examTelemetry";
import { TYPE_LABEL, plainText } from "../../../shared/exams";
import type { Attempt, FrozenQuestion, QuestionStat } from "../../../shared/examRun";
import { input } from "../journals/components/ui";
import type { Api } from "./examApi";
import ProctorPanel from "./ProctorPanel";

/** Аналитика по вопросу и по ученику, внимание и похожие работы. */
const TONE: Record<AttentionLevel, string> = { high: "text-rose-700 dark:text-rose-400 font-semibold", medium: "text-amber-800 dark:text-amber-400", low: "text-[var(--text-muted)]" };
const RANK: Record<AttentionLevel, number> = { high: 2, medium: 1, low: 0 };
const weight = (p: PersonInsight) => p.attention.reasons.reduce((n, r) => n + r.weight, 0);
const time = (ms: number) => (ms > 0 ? durationText(ms) : "—");
const box = "overflow-x-auto border border-[var(--border-color)] rounded-md bg-[var(--bg-surface)]";
const td = "px-3 py-2", num = `${td} text-right tabular-nums whitespace-nowrap`;
const muted = "text-[var(--text-muted)]";

function useSort<K extends string>(first: K, down = true) {
  const [s, set] = useState<{ k: K; down: boolean }>({ k: first, down });
  const th = (k: K, l: string, right = true) => (
    <th key={k} className={`px-3 py-2 font-medium whitespace-nowrap ${right ? "text-right" : "text-left"}`} aria-sort={s.k === k ? (s.down ? "descending" : "ascending") : undefined}>
      <button className={s.k === k ? "text-[var(--text-main)] underline underline-offset-4" : "hover:text-[var(--text-main)]"} onClick={() => set(x => ({ k, down: x.k === k ? !x.down : true }))}>{l}</button>
    </th>
  );
  return { ...s, th };
}
const cmp = (a: string | number, b: string | number, down: boolean) => (typeof a === "string" ? a.localeCompare(String(b), "ru", { numeric: true }) : a - Number(b)) * (down ? -1 : 1);

export function AttentionList({ ins, onOpen }: { ins: Insights; onOpen: (id: string) => void }) {
  const list = ins.people.filter(p => p.attention.level !== "low").sort((a, b) => weight(b) - weight(a));
  if (!list.length) return <p className={`text-sm ${muted}`}>Нет</p>;
  return (
    <ul className="divide-y divide-[var(--border-color)] max-h-96 overflow-y-auto">
      {list.map(p => (
        <li key={p.id} className="py-2 text-sm">
          <button className="flex w-full gap-3 text-left hover:underline" onClick={() => onOpen(p.id)}><span className="flex-1 font-medium text-[var(--text-main)]">{p.name}</span><span className={TONE[p.attention.level]}>{ATTENTION_LABEL[p.attention.level]}</span></button>
          <div className={`text-xs ${muted}`}>{p.attention.reasons.slice(0, 3).map(r => r.text).join(". ")}</div>
        </li>
      ))}
    </ul>
  );
}

export function SimilarList({ ins, onOpen }: { ins: Insights; onOpen: (id: string) => void }) {
  if (!ins.pairs.length) return <p className={`text-sm ${muted}`}>Нет</p>;
  return (
    <ul className="divide-y divide-[var(--border-color)] max-h-96 overflow-y-auto">
      {ins.pairs.map(p => (
        <li key={`${p.a}${p.b}`} className="py-2 text-sm">
          <div className="flex gap-3"><span className="flex-1"><button className="font-medium text-[var(--text-main)] hover:underline" onClick={() => onOpen(p.a)}>{p.aName}</button><span className={muted}> и </span><button className="font-medium text-[var(--text-main)] hover:underline" onClick={() => onOpen(p.b)}>{p.bName}</button></span><span className={TONE[p.level]}>{ATTENTION_LABEL[p.level]}</span></div>
          <div className={`text-xs ${muted}`} title={p.questions.join(", ")}>Одинаковых ошибок {p.same} из {p.bothWrong}{p.near ? `, почти одновременно ${p.near}` : ""}</div>
        </li>
      ))}
    </ul>
  );
}

type QKey = "qid" | "percent" | "ms" | "changed" | "disc";
export function QuestionsView({ stats, ins, sections, api, attempts }: { stats: QuestionStat[]; ins: Insights | null; sections: Record<string, string>; api: Api; attempts: Attempt[] }) {
  const { k, down, th } = useSort<QKey>("percent", false);
  const [open, setOpen] = useState(""); const [q, setQ] = useState("");
  const [texts, setTexts] = useState<Record<string, FrozenQuestion>>({});
  const byId = useMemo(() => new Map((ins?.questions || []).map(x => [x.qid, x])), [ins]);
  // Текст вопроса берём из любой работы, где он был: там он ровно такой, каким его видели.
  useEffect(() => {
    if (!open || texts[open]) return;
    const a = attempts.find(x => x.result?.items.some(i => i.qid === open));
    if (a) api(`/attempts/${a.id}`).then(j => setTexts(t => ({ ...j.attempt.questions, ...t }))).catch(() => {});
  }, [open, texts, attempts, api]);
  const val = (x: QuestionStat): string | number => { const t = byId.get(x.qid); return k === "qid" ? x.qid : k === "percent" ? x.percent : k === "ms" ? t?.medianMs || 0 : k === "changed" ? t?.changed || 0 : t?.discrimination ?? -2; };
  const rows = stats.filter(x => !q.trim() || `${x.qid} ${x.topic} ${sections[x.sectionId] || ""}`.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => cmp(val(a), val(b), down) || a.qid.localeCompare(b.qid));
  return (
    <div className="space-y-3">
      <input className={`${input} !w-64`} placeholder="Код, тема или раздел" value={q} onChange={e => setQ(e.target.value)} />
      <div className={box}>
        <table className="w-full text-[var(--text-main)] text-sm min-w-[720px]">
          <thead className={`text-xs ${muted} border-b border-[var(--border-color)]`}><tr>{th("qid", "Вопрос", false)}<th className="px-3 py-2 text-left font-medium">Тема</th>{th("percent", "Верно")}{th("ms", "Время, медиана")}{th("changed", "Меняли ответ")}{th("disc", "Отличает сильных")}</tr></thead>
          <tbody>
            {rows.map(x => {
              const t = byId.get(x.qid), on = open === x.qid, d = t?.discrimination ?? null;
              const total = (t?.answers || []).reduce((n, a) => n + a.count, 0) || 1;
              const text = texts[x.qid];
              return (
                <React.Fragment key={x.qid}>
                  <tr className="border-b border-[var(--border-color)] hover:bg-[var(--bg-surface-hover)] cursor-pointer" onClick={() => setOpen(on ? "" : x.qid)}>
                    <td className={td}><button aria-expanded={on} className="font-mono text-xs text-[var(--text-main)]">{x.qid}</button></td>
                    <td className={`${td} text-xs ${muted}`}>{[sections[x.sectionId], x.topic].filter(Boolean).join(" · ")}</td>
                    <td className={`${num} font-semibold ${x.percent < 30 ? "text-rose-700 dark:text-rose-400" : ""}`}>{x.percent}% <span className={`font-normal text-xs ${muted}`}>{x.correct}/{x.asked}</span></td>
                    <td className={num}>{time(t?.medianMs || 0)}</td>
                    <td className={num}>{t?.changed || ""}</td>
                    <td className={`${num} ${d !== null && d < 0.1 ? "text-amber-800 dark:text-amber-400" : ""}`} title={d === null ? `Считается от ${MIN_CLASS} работ` : `${d}`}>{d === null ? "—" : d < 0 ? "наоборот" : d < 0.1 ? "нет" : d < 0.3 ? "слабо" : "да"}</td>
                  </tr>
                  {on && (
                    <tr className="border-b border-[var(--border-color)] bg-[var(--bg-app)]"><td colSpan={6} className="px-3 py-4">
                      <div className="grid md:grid-cols-2 gap-6 text-[var(--text-main)]">
                        <div className="space-y-2 text-sm">
                          {text ? <><div className={`text-xs ${muted}`}>{TYPE_LABEL[text.type]}</div><p className="whitespace-pre-wrap text-[var(--text-main)]">{plainText({ ...text, text: String(text.text || "") })}</p></> : <p className={muted}>Загрузка</p>}
                          {t && t.medianMs > 0 && <p className={`text-xs ${muted}`}>Время ответивших верно: {time(t.correctMs)}; неверно: {time(t.wrongMs)}. Исправили на верный: {t.wr}, на неверный: {t.rw}.</p>}
                        </div>
                        <div className="space-y-2">
                          {(t?.answers || x.wrong.map(w => ({ ...w, correct: false }))).map((a, i) => (
                            <div key={i} className="text-sm">
                              <div className="flex gap-3"><span className={`flex-1 truncate ${a.correct ? "font-semibold" : ""}`} title={a.answer}>{a.answer || "нет ответа"}{a.correct ? " (верно)" : ""}</span><span className="tabular-nums">{a.count}</span></div>
                              <div className="h-1 mt-1 bg-[var(--bg-surface-hover)]"><div className={`h-1 ${a.correct ? "bg-[var(--accent)]" : "bg-[var(--text-muted)]"}`} style={{ width: `${(a.count / total) * 100}%` }} /></div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </td></tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className={`text-sm ${muted}`}>Ничего не найдено</p>}
    </div>
  );
}

type PKey = "name" | "percent" | "active" | "away" | "attention";
export function PeopleView({ ins, attempts, api, canReview, onOpen, levelLabel }: { ins: Insights; attempts: Attempt[]; api: Api; canReview: boolean; onOpen?: (id: string) => void; levelLabel: string }) {
  const { k, down, th } = useSort<PKey>("attention");
  const [q, setQ] = useState(""); const [open, setOpen] = useState(""); const [trace, setTrace] = useState<PersonInsight | null>(null);
  const val = (p: PersonInsight): string | number => (k === "name" ? p.name : k === "percent" ? p.percent ?? -1 : k === "active" ? p.activeMs : k === "away" ? p.awayMs : RANK[p.attention.level] * 1000 + weight(p));
  const rows = ins.people.filter(p => !q.trim() || `${p.name} ${p.level}`.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => cmp(val(a), val(b), down) || a.name.localeCompare(b.name, "ru"));
  const work = attempts.find(a => a.id === trace?.id);
  return (
    <div className="space-y-3">
      <input className={`${input} !w-64`} placeholder={`Имя или ${levelLabel.toLowerCase()}`} value={q} onChange={e => setQ(e.target.value)} />
      <div className={box}>
        <table className="w-full text-[var(--text-main)] text-sm min-w-[680px]">
          <thead className={`text-xs ${muted} border-b border-[var(--border-color)]`}><tr>{th("name", "Ученик", false)}{th("percent", "Результат")}{th("active", "Чистое время")}{th("away", "Вне окна")}{th("attention", "Внимание")}</tr></thead>
          <tbody>
            {rows.map(p => {
              const on = open === p.id;
              return (
                <React.Fragment key={p.id}>
                  <tr className="border-b border-[var(--border-color)] hover:bg-[var(--bg-surface-hover)] cursor-pointer" onClick={() => setOpen(on ? "" : p.id)}>
                    <td className={td}><button aria-expanded={on} className="font-medium text-[var(--text-main)] text-left">{p.name}</button>{p.level && <span className={`text-xs ${muted}`}> · {p.level}</span>}</td>
                    <td className={num}>{p.percent === null ? <span className={muted}>сдаёт</span> : `${p.percent}%`}</td>
                    <td className={num}>{time(p.activeMs)}</td><td className={num}>{time(p.awayMs)}</td>
                    <td className={`${num} ${TONE[p.attention.level]}`}>{ATTENTION_LABEL[p.attention.level]}</td>
                  </tr>
                  {on && <tr className="border-b border-[var(--border-color)] bg-[var(--bg-app)]"><td colSpan={5} className="px-3 py-4"><PersonDetail p={p} ins={ins} attempt={attempts.find(a => a.id === p.id)} onTrace={() => setTrace(p)} onOpen={onOpen} /></td></tr>}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className={`text-sm ${muted}`}>Никого не найдено</p>}
      {trace && work && <ProctorPanel api={api} canReview={canReview} onClose={() => setTrace(null)} onChanged={() => {}} onOpenWork={onOpen && (() => { setTrace(null); onOpen(work.id); })}
        work={{ id: work.id, name: trace.name, shortId: work.shortId, examTitle: work.examTitle, status: work.status, paused: !!work.pause, started: !!work.sections?.[work.current]?.deadline }} />}
    </div>
  );
}

/** Время ученика по вопросам рядом с медианой класса. */
function PersonDetail({ p, ins, attempt, onTrace, onOpen }: { p: PersonInsight; ins: Insights; attempt?: Attempt; onTrace: () => void; onOpen?: (id: string) => void }) {
  const med = new Map(ins.questions.map(q => [q.qid, q.medianMs]));
  const items = new Map((attempt?.result?.items || []).map(i => [i.qid, i]));
  const ids = [...new Set([...items.keys(), ...Object.keys(p.q)])];
  const max = Math.max(1, ...ids.map(id => Math.max(p.q[id]?.ms || 0, med.get(id) || 0)));
  return (
    <div className="space-y-4 text-[var(--text-main)]">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 min-w-[240px] text-sm">{p.attention.reasons.length ? <ul className="space-y-0.5">{p.attention.reasons.map(r => <li key={r.text}>{r.text}{r.q && <span className={`text-xs ${muted}`}> · {r.q}</span>}</li>)}</ul> : <span className={muted}>Замечаний нет</span>}</div>
        <Button size="sm" onClick={onTrace}>Ход работы</Button>{onOpen && <Button size="sm" onClick={() => onOpen(p.id)}>Вся работа</Button>}
      </div>
      {ids.length > 0 && (
        <table className="w-full text-[var(--text-main)] text-sm">
          <thead className={`text-xs ${muted}`}><tr><th className="text-left font-medium py-1">Вопрос</th><th className="text-left font-medium">Ответ</th><th className="text-left font-medium w-1/3">Время; черта — медиана класса</th><th className="text-right font-medium">Менял</th></tr></thead>
          <tbody>
            {ids.map(id => {
              const x = p.q[id], m = med.get(id) || 0, it = items.get(id);
              return (
                <tr key={id} className="border-t border-[var(--border-color)]">
                  <td className="py-1.5 pr-3 font-mono text-xs whitespace-nowrap">{id}</td>
                  <td className="py-1.5 pr-3 max-w-[220px] truncate" title={it?.answer}>{it ? <><span className={it.correct ? "" : "text-rose-700 dark:text-rose-400"}>{it.correct ? "верно" : it.answer.trim() ? "неверно" : "нет ответа"}</span>{it.answer.trim() && <span className={`text-xs ${muted}`}> {it.answer.slice(0, 40)}</span>}</> : ""}</td>
                  <td className="py-1.5 pr-3"><div className="flex items-center gap-2"><div className="relative flex-1 h-2 bg-[var(--bg-surface-hover)]" title={`Ученик ${time(x?.ms || 0)}, класс ${time(m)}`}><div className="absolute inset-y-0 left-0 bg-[var(--accent)]" style={{ width: `${((x?.ms || 0) / max) * 100}%` }} />{m > 0 && <div className="absolute -inset-y-0.5 w-0.5 bg-[var(--text-main)]" style={{ left: `${Math.min(99, (m / max) * 100)}%` }} />}</div><span className="w-20 text-right tabular-nums text-xs">{time(x?.ms || 0)}</span></div></td>
                  <td className="py-1.5 text-right tabular-nums text-xs">{x?.changes ? `${x.changes}${x.rw ? `, на неверный ${x.rw}` : ""}${x.wr ? `, на верный ${x.wr}` : ""}` : ""}{x?.burst && <span className="block text-amber-800 dark:text-amber-400">текст разом</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
