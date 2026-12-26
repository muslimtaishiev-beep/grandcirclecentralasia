import React, { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { examAnalytics, partResults, type Attempt, type Exam } from "../../../shared/examRun";
import { card, input } from "../journals/components/ui";
import { Tabs, useUrlTab } from "../../../components/ui";
import type { Insights } from "../../../shared/examTelemetry";
import type { Api } from "./examApi";
import { AttentionList, PeopleView, QuestionsView, SimilarList } from "./ExamInsights";

/**
 * Аналитика экзамена — всё, что было в аналитике среза, но для любого
 * экзамена: успеваемость, распределение, разделы, темы, вопросы, риски.
 * Три вида: класс, вопросы, ученики; время и сравнение работ считает сервер.
 */
export default function ExamAnalyticsTab({ exam, api, onOpen, canReview }: { exam: Exam; api: Api; onOpen?: (id: string) => void; canReview?: boolean }) {
  const [attempts, setAttempts] = useState<Attempt[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState("");
  const [seg, setSeg] = useUrlTab<"class" | "questions" | "people">("view", ["class", "questions", "people"], "class");
  const [ins, setIns] = useState<Insights | null>(null);
  useEffect(() => {
    if (!canReview) return;
    let on = true;
    api(`/exams/${exam.id}/insights${level ? `?level=${encodeURIComponent(level)}` : ""}`).then(j => { if (on) setIns(j.insights); }).catch(() => {});
    return () => { on = false; };
  }, [api, exam.id, level, canReview]);
  useEffect(() => { api(`/exams/${exam.id}/attempts?full=1`).then(j => setAttempts(j.attempts)).catch(e => setError(e.message)); }, [api, exam.id]);

  const levels = useMemo(() => [...new Set((attempts || []).map(a => a.student.level).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru", { numeric: true })), [attempts]);
  const an = useMemo(() => attempts && examAnalytics(attempts.filter(a => !level || a.student.level === level), exam.settings, Object.fromEntries(exam.sections.map(s => [s.id, s.title]))), [attempts, level, exam]);

  // Части оценки: средний процент и сколько учеников получили каждый итог.
  const partStats = useMemo(() => {
    const done = (attempts || []).filter(a => a.status === "finished" && !a.superseded && a.result && (!level || a.student.level === level));
    return (exam.settings.scoring.parts || []).map(p => {
      const rs = done.map(a => partResults(a.result!.sections, { ...exam.settings.scoring, parts: [p] })[0]).filter(r => r.max > 0);
      const counts = new Map<string, number>();
      for (const r of rs) counts.set(r.value, (counts.get(r.value) || 0) + 1);
      const order = p.kind === "labels" ? (p.bands || []).map(b => b.label) : [];
      const dist = [...counts].sort((a, b) => (order.length ? order.indexOf(a[0]) - order.indexOf(b[0]) : b[1] - a[1]));
      return { p, n: rs.length, avg: rs.length ? Math.round(rs.reduce((x, r) => x + r.percent, 0) / rs.length * 10) / 10 : 0, dist: p.kind === "points" || p.kind === "percent" ? [] : dist };
    });
  }, [attempts, level, exam]);
  const hideTotal = partStats.length > 0 && !!exam.settings.scoring.hideTotal;

  if (error) return <div className="text-sm text-rose-600">{error}</div>;
  if (!an) return <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-[var(--text-muted)]" /></div>;
  if (!an.finished) return <div className={`${card} p-10 text-center text-sm text-[var(--text-muted)]`}>Пока нет сданных работ{an.inProgress ? ` — сейчас сдают ${an.inProgress}` : ""}.</div>;

  const s = exam.settings;
  const histMax = Math.max(1, ...an.histogram.map(h => h.count));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex-1 min-w-[260px]"><Tabs tabs={[{ id: "class", label: "Класс" }, { id: "questions", label: "Вопросы" }, ...(ins ? [{ id: "people", label: "Ученики" }] : [])]} value={seg} onChange={v => setSeg(v as typeof seg)} /></div>
        {levels.length > 1 && <select aria-label={s.registration.levelLabel} className={`${input} !w-auto`} value={level} onChange={e => setLevel(e.target.value)}><option value="">{s.registration.levelLabel}: все</option>{levels.map(l => <option key={l} value={l}>{l}</option>)}</select>}
      </div>
      {seg === "questions" && <QuestionsView stats={an.questions} ins={ins} sections={Object.fromEntries(exam.sections.map(x => [x.id, x.title]))} api={api} attempts={attempts!} />}
      {seg === "people" && ins && <PeopleView ins={ins} attempts={attempts!} api={api} canReview={!!canReview} onOpen={onOpen} levelLabel={s.registration.levelLabel} />}
      {seg === "class" && <>
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Tile t="Сдали" v={an.finished} sub={an.inProgress ? `ещё сдают: ${an.inProgress}` : ""} />
        {partStats.map(x => <Tile key={x.p.id} t={x.p.title} v={`${x.avg}%`} sub="средний процент" />)}
        {!hideTotal && <Tile t="Средний результат" v={`${an.avgPercent}%`} sub={`медиана ${an.medianPercent}%`} />}
        {!hideTotal && an.passRate != null && <Tile t="Успеваемость" v={`${an.passRate}%`} sub="отметка 3 и выше" />}
        {!hideTotal && an.qualityRate != null && <Tile t="Качество" v={`${an.qualityRate}%`} sub="отметки 4 и 5" />}
        {s.proctoring.enabled && <Tile t="Честность" v={an.honesty.avg != null ? `${an.honesty.avg}/100` : "—"} sub={`с нарушениями: ${an.honesty.flagged}${an.honesty.noCamera ? ` · без камеры: ${an.honesty.noCamera}` : ""}`} />}
      </div>

      <div className="grid lg:grid-cols-2 gap-4">
        {partStats.filter(x => x.dist.length).map(x => <Panel key={x.p.id} title={x.p.title}>{x.dist.map(([v, c]) => <Bar key={v} label={v} value={c} max={x.n} />)}</Panel>)}
        {!hideTotal && <Panel title="Распределение результатов">
          <div className="flex items-end gap-1 h-36">
            {an.histogram.map(h => (
              <div key={h.from} className="flex-1 flex flex-col items-center justify-end h-full" title={`${h.from}–${Math.floor(h.to)}%: ${h.count}`}>
                <span className="text-[10px] text-[var(--text-muted)] tabular-nums">{h.count || ""}</span>
                <div className="w-full rounded-t bg-[var(--accent)]" style={{ height: `${(h.count / histMax) * 100}%`, minHeight: h.count ? 2 : 0 }} />
              </div>
            ))}
          </div>
          <div className="flex gap-1 mt-1">{an.histogram.map(h => <span key={h.from} className="flex-1 text-center text-[10px] text-[var(--text-muted)]">{h.from}</span>)}</div>
        </Panel>}
        <Panel title="По разделам">{an.sections.map(x => <Bar key={x.id} label={x.title} value={x.avgPercent} suffix="%" />)}</Panel>
        {!hideTotal && an.marks.length > 0 && <Panel title="Отметки">{an.marks.map(m => <Bar key={m.mark} label={`«${m.mark}»`} value={m.count} max={an.finished} />)}</Panel>}
        {!hideTotal && an.scale.length > 0 && s.scoring.scale.length > 0 && <Panel title="Уровни по шкале">{an.scale.map(x => <Bar key={x.label} label={x.label} value={x.count} max={an.finished} />)}</Panel>}
        {an.levels.length > 1 && !level && <Panel title={`По ${s.registration.levelLabel.toLowerCase()}ам`}>{an.levels.map(x => <Bar key={x.level} label={`${x.level} (${x.count})`} value={x.avgPercent} suffix="%" />)}</Panel>}
        {s.results.groups.length > 0 && <Panel title="Распределение по группам">{an.groups.map(x => <Bar key={x.group} label={x.group} value={x.count} max={an.finished} />)}</Panel>}
        {s.results.decisions && <Panel title="Решения">{an.decisions.map(x => <Bar key={x.decision} label={x.decision} value={x.count} max={an.finished} />)}</Panel>}
        <Panel title="Темы — от проблемных к освоенным">
          <div className="max-h-80 overflow-y-auto pr-1">{an.topics.map(t => <Bar key={t.topic} label={t.topic} value={t.avgPercent} suffix="%" warn={t.avgPercent < 50} />)}</div>
        </Panel>
      </div>

      {ins && (ins.pairs.length > 0 || ins.people.some(x => x.attention.level !== "low")) && (
        <div className="grid lg:grid-cols-2 gap-4">
          <Panel title="Внимание"><AttentionList ins={ins} onOpen={id => onOpen?.(id)} /></Panel>
          <Panel title="Похожие работы"><SimilarList ins={ins} onOpen={id => onOpen?.(id)} /></Panel>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-4">
        <Panel title="Лучшие">{an.top.map((x, i) => <Person key={x.id} n={i + 1} name={x.name} right={`${x.percent}%`} onClick={() => onOpen?.(x.id)} />)}</Panel>
        <Panel title="Слабые результаты и нарушения">{an.risk.length ? an.risk.map((x, i) => <Person key={x.id} n={i + 1} name={x.name} right={`${x.percent}%`} sub={x.reason} onClick={() => onOpen?.(x.id)} />) : <p className="text-sm text-[var(--text-muted)]">Нет</p>}</Panel>
      </div>
      </>}
    </div>
  );
}

function Tile({ t, v, sub }: { t: string; v: React.ReactNode; sub?: string }) {
  return <div className={`${card} p-4`}><div className="text-[11px] uppercase font-bold text-[var(--text-muted)] tracking-wider">{t}</div><div className="text-2xl font-bold tabular-nums text-[var(--text-main)] mt-1">{v}</div>{sub && <div className="text-[11px] text-[var(--text-muted)]">{sub}</div>}</div>;
}
function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className={`${card} p-4`}><h4 className="font-semibold text-sm text-[var(--text-main)] mb-3">{title}</h4><div className="space-y-2">{children}</div></div>;
}
function Bar({ label: l, value, max = 100, suffix = "", warn }: { label: string; value: number; max?: number; suffix?: string; warn?: boolean }) {
  return (
    <div title={`${l}: ${value}${suffix}`}>
      <div className="flex justify-between gap-3 text-sm"><span className="truncate text-[var(--text-main)]">{l}</span><span className={`tabular-nums font-medium ${warn ? "text-rose-600" : "text-[var(--text-main)]"}`}>{value}{suffix}</span></div>
      <div className="h-1.5 mt-1 rounded-full bg-[var(--bg-surface-hover)]"><div className={`h-1.5 rounded-full ${warn ? "bg-rose-500" : "bg-[var(--accent)]"}`} style={{ width: `${Math.min(100, (value / Math.max(1, max)) * 100)}%` }} /></div>
    </div>
  );
}
function Person({ n, name, right, sub, onClick }: { n: number; name: string; right: string; sub?: string; onClick?: () => void }) {
  return (
    <button onClick={onClick} className="w-full flex items-center gap-3 text-left text-sm py-1 hover:bg-[var(--bg-surface-hover)] rounded px-1">
      <span className="w-5 text-[var(--text-muted)] tabular-nums">{n}</span>
      <span className="flex-1 min-w-0"><span className="text-[var(--text-main)]">{name}</span>{sub && <span className="block text-[11px] text-[var(--text-muted)]">{sub}</span>}</span>
      <span className="font-semibold tabular-nums">{right}</span>
    </button>
  );
}
