import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, X } from "lucide-react";
import { Button, confirmDialog, toast } from "../../../components/ui";
import { ATTENTION_LABEL, attentionOf, durationText, EVENT_LABEL, eventReasons, type SessionEvent, type Severity } from "../../../shared/examSecurity";
import type { QuestionTrack } from "../../../shared/examTelemetry";
import { input } from "../journals/components/ui";
import { useEscape } from "../../../components/ui/journalKit";
import type { Api } from "./examApi";
import { AttemptCode } from "./proctorTools";

/**
 * Работа глазами проктора: действия, лента событий, время по вопросам и
 * копии ответов. Одна панель для «Сейчас» и для карточки работы.
 */
export interface PanelWork { id: string; name: string; shortId: string; examTitle: string; status: "in_progress" | "finished" | "annulled"; paused: boolean; started: boolean; camera?: "on" | "off" | "none" }
interface Backup { id: string; at: number; reason: string; by: string; answered: number; status: string }

/** Последние кадры камер выбранных работ; обновляются раз в 10 секунд. */
export function useFrames(api: Api, ids: string[]) {
  const [frames, setFrames] = useState<Record<string, { at: number; dataUrl: string }>>({}); const [skew, setSkew] = useState(0);
  const key = ids.join(",");
  useEffect(() => {
    if (!key) return;
    let on = true; const load = () => api(`/frames?ids=${key}`).then(j => { if (on) { setFrames(j.frames); setSkew(j.now - Date.now()); } }).catch(() => {});
    void load(); const t = setInterval(load, 10_000);
    return () => { on = false; clearInterval(t); };
  }, [api, key]);
  return { frames, now: Date.now() + skew };
}
export function Frame({ f, now, name }: { f?: { at: number; dataUrl: string }; now: number; name: string }) {
  const old = f ? now - f.at : 0;
  return (
    <div className="relative aspect-[4/3] bg-[var(--bg-surface-hover)] rounded overflow-hidden">
      {f ? <img src={f.dataUrl} alt={`Камера: ${name}`} className={`w-full h-full object-cover ${old > 40_000 ? "opacity-40" : ""}`} /> : <span className="absolute inset-0 grid place-items-center text-xs text-[var(--text-muted)]">Нет изображения</span>}
      {f && old > 40_000 && <span className="absolute left-1 bottom-1 text-xs px-1 rounded bg-[var(--bg-surface)]">{durationText(old)} назад</span>}
    </div>
  );
}
function Camera({ api, id }: { api: Api; id: string }) {
  const { frames, now } = useFrames(api, [id]);
  const [shots, setShots] = useState<{ type: string; dataUrl: string }[]>([]);
  useEffect(() => { let on = true; const load = () => api(`/attempts/${id}/evidence`).then(j => { if (on) setShots(j.snapshots); }).catch(() => {}); void load(); const t = setInterval(load, 20_000); return () => { on = false; clearInterval(t); }; }, [api, id]);
  return (
    <section className="space-y-2">
      <Frame f={frames[id]} now={now} name="ученик" />
      {shots.length > 0 && <details><summary className="text-sm text-[var(--text-muted)] cursor-pointer">Снимки нарушений: {shots.length}</summary>
        <div className="grid grid-cols-3 gap-2 mt-2">{shots.map((s, i) => <figure key={i}><img src={s.dataUrl} alt="" className="w-full rounded" /><figcaption className="text-xs text-[var(--text-muted)]">{EVENT_LABEL[s.type] || s.type}</figcaption></figure>)}</div></details>}
    </section>
  );
}

const at = (ms: number) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const SEV: Record<Severity, { l: string; c: string }> = { HIGH: { l: "Серьёзное", c: "text-rose-700 dark:text-rose-400 font-semibold" }, MEDIUM: { l: "Среднее", c: "text-amber-800 dark:text-amber-400" }, LOW: { l: "Мелкое", c: "text-[var(--text-muted)]" }, INFO: { l: "", c: "text-[var(--text-muted)]" } };

export default function ProctorPanel({ api, work, canReview, onClose, onChanged, onOpenWork }: {
  api: Api; work: PanelWork; canReview: boolean; onClose: () => void; onChanged: () => void; onOpenWork?: () => void;
}) {
  const [tab, setTab] = useState<"log" | "time" | "copies">("log");
  const [log, setLog] = useState<{ events: SessionEvent[]; q: Record<string, QuestionTrack> } | null>(null);
  const [copies, setCopies] = useState<Backup[] | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const [all, setAll] = useState(false);
  const [ask, setAsk] = useState<null | "message" | "annul">(null); const [text, setText] = useState("");
  const load = useCallback(async () => {
    try { const j = await api(`/attempts/${work.id}/timeline`); setLog({ events: j.events, q: j.q }); setError(""); } catch (e: any) { setError(e.message); }
    if (tab === "copies") api(`/attempts/${work.id}/backups`).then(j => setCopies(j.rows)).catch(e => setError(e.message));
  }, [api, work.id, tab]);
  const running = work.status === "in_progress";
  useEffect(() => { void load(); if (!running) return; const t = setInterval(load, 10_000); return () => clearInterval(t); }, [load, running]);
  useEscape(onClose);

  const act = async (action: string, extra: Record<string, unknown> = {}, done = "") => {
    setBusy(true);
    try { await api(`/attempts/${work.id}/action`, { method: "POST", body: JSON.stringify({ action, ...extra }) }); if (done) toast.success(done); setAsk(null); setText(""); onChanged(); await load(); }
    catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };
  const events = [...(log?.events || [])].reverse();
  const shown = all ? events : events.filter(e => e.s !== "LOW");
  const attention = attentionOf(eventReasons(log?.events || []));
  const tracks = Object.entries(log?.q || {}).sort((a, b) => b[1].ms - a[1].ms);
  // В body: страница кабинета лежит на своём слое и обрезала бы панель.
  return createPortal(
    <>
      <div className="fixed inset-0 z-[55] bg-black/30" onMouseDown={onClose} />
      <aside role="dialog" aria-label={work.name} className="fixed z-[56] inset-y-0 right-0 w-full sm:w-[480px] bg-[var(--bg-surface)] border-l border-[var(--border-color)] text-[var(--text-main)] flex flex-col">
        <header className="shrink-0 flex items-start gap-3 px-5 py-4 border-b border-[var(--border-color)]">
          <div className="min-w-0 flex-1"><h3 className="font-semibold text-[var(--text-main)] truncate">{work.name}</h3><p className="text-xs text-[var(--text-muted)] truncate tabular-nums">Работа {work.shortId} · {work.examTitle}</p></div>
          {onOpenWork && <Button size="sm" onClick={onOpenWork}>Вся работа</Button>}
          <button onClick={onClose} aria-label="Закрыть" className="p-2 -mr-2 rounded hover:bg-[var(--bg-surface-hover)] text-[var(--text-muted)]"><X className="w-4 h-4" /></button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {canReview && running && (
            <section className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {work.paused ? <Button size="sm" variant="primary" disabled={busy} onClick={() => act("resume", {}, "Продолжено")}>Продолжить</Button> : <Button size="sm" disabled={busy || !work.started} onClick={() => act("pause", {}, "Пауза")}>Пауза</Button>}
                {[5, 10].map(m => <Button key={m} size="sm" disabled={busy || !work.started} onClick={() => act("extend", { minutes: m }, `Добавлено ${m} мин`)}>+{m} мин</Button>)}
                <Button size="sm" disabled={busy} onClick={() => setAsk(ask === "message" ? null : "message")}>Сообщение</Button>
                <Button size="sm" disabled={busy} onClick={() => act("restart", {}, "Команда отправлена")}>Перезапустить экран</Button>
                <Button size="sm" disabled={busy} onClick={async () => { if (await confirmDialog({ title: "Завершить работу сейчас?", message: "Результат посчитается по текущим ответам", confirmLabel: "Завершить", danger: true })) void act("finish"); }}>Завершить</Button>
                <Button size="sm" variant="danger" disabled={busy} onClick={() => setAsk(ask === "annul" ? null : "annul")}>Дисквалифицировать</Button>
              </div>
              {ask && (
                <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void (ask === "message" ? act("message", { text }, "Отправлено") : act("annul", { reason: text }, "Дисквалифицирован")); }}>
                  <input autoFocus className={input} value={text} onChange={e => setText(e.target.value.slice(0, 300))} placeholder={ask === "message" ? "Текст на экран ученика" : "Причина"} />
                  <Button type="submit" variant={ask === "annul" ? "danger" : "primary"} disabled={busy || !text.trim()}>{ask === "message" ? "Отправить" : "Подтвердить"}</Button>
                </form>
              )}
              <details className="pt-1"><summary className="text-sm text-[var(--text-muted)] cursor-pointer">Коды</summary>
                <div className="mt-2 divide-y divide-[var(--border-color)]"><AttemptCode api={api} attemptId={work.id} kind="transfer" label="Перенести на другой компьютер" /><AttemptCode api={api} attemptId={work.id} kind="offline-code" label="Снять блокировку без интернета" /></div>
              </details>
            </section>
          )}
          {canReview && work.status === "annulled" && <Button disabled={busy} onClick={() => act("restore", {}, "Дисквалификация отменена")}>Отменить дисквалификацию</Button>}

          {running && work.camera && work.camera !== "none" && <Camera api={api} id={work.id} />}

          <section>
            <div className="text-sm text-[var(--text-main)]">Внимание: <b>{ATTENTION_LABEL[attention.level].toLowerCase()}</b></div>
            {attention.reasons.length > 0 && <ul className="mt-1 text-sm text-[var(--text-muted)] space-y-0.5">{attention.reasons.slice(0, 6).map(r => <li key={r.text}>{r.text}</li>)}</ul>}
          </section>

          <section>
            <div role="tablist" className="flex gap-4 border-b border-[var(--border-color)] mb-3">
              {([["log", "События"], ["time", "Время по вопросам"], ["copies", "Копии ответов"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`pb-2 -mb-px text-sm border-b-2 ${tab === k ? "border-[var(--accent)] text-[var(--text-main)] font-medium" : "border-transparent text-[var(--text-muted)]"}`}>{l}</button>)}
            </div>
            {error && <p className="text-sm text-rose-600">{error}</p>}
            {!log ? !error && <Loader2 className="w-5 h-5 animate-spin text-[var(--text-muted)]" /> : tab === "log" ? (
              <>
                {events.some(e => e.s === "LOW") && <label className="flex items-center gap-2 text-sm mb-2"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Показать мелкие</label>}
                {!shown.length ? <p className="text-sm text-[var(--text-muted)]">Событий нет</p> : (
                  <table className="w-full text-sm"><tbody>
                    {shown.map((e, i) => (
                      <tr key={i} className="border-b border-[var(--border-color)] align-top">
                        <td className="py-1.5 pr-3 tabular-nums text-xs text-[var(--text-muted)] whitespace-nowrap">{at(e.at)}</td>
                        <td className="py-1.5"><span className={SEV[e.s].c}>{EVENT_LABEL[e.t] || e.t}</span>{e.ms ? <span className="text-[var(--text-muted)]"> · {durationText(e.ms)}</span> : ""}{e.d && <span className="block text-xs text-[var(--text-muted)] break-words">{e.d}</span>}</td>
                        <td className="py-1.5 pl-2 text-xs text-[var(--text-muted)] text-right whitespace-nowrap">{e.q || ""}</td>
                      </tr>
                    ))}
                  </tbody></table>
                )}
              </>
            ) : tab === "time" ? (!tracks.length ? <p className="text-sm text-[var(--text-muted)]">Данных нет</p> : (
              <table className="w-full text-sm tabular-nums">
                <thead><tr className="text-xs text-[var(--text-muted)] text-right"><th className="text-left font-medium py-1">Вопрос</th><th className="font-medium">Время</th><th className="font-medium">Открывал</th><th className="font-medium">Менял ответ</th></tr></thead>
                <tbody>{tracks.map(([id, q]) => <tr key={id} className="border-t border-[var(--border-color)] text-right"><td className="text-left py-1.5">{id}{q.burst && <span className="block text-xs text-amber-800 dark:text-amber-400">текст появился разом</span>}</td><td>{durationText(q.ms)}</td><td>{q.visits}</td><td title={(q.ch || []).map(c => `${at(c.at)} ${c.v || "пусто"} ${c.ok ? "верно" : "неверно"}`).join("\n")}>{Math.max(0, (q.ch || []).length - 1)}</td></tr>)}</tbody>
              </table>
            )) : !copies ? <Loader2 className="w-5 h-5 animate-spin text-[var(--text-muted)]" /> : !copies.length ? <p className="text-sm text-[var(--text-muted)]">Копий пока нет</p> : (
              <ul className="divide-y divide-[var(--border-color)]">
                {copies.map(c => (
                  <li key={c.id} className="py-2 flex items-center gap-3 text-sm">
                    <div className="flex-1 min-w-0"><div className="tabular-nums">{new Date(c.at).toLocaleString("ru-RU")} · ответов {c.answered}</div><div className="text-xs text-[var(--text-muted)]">{c.reason}{c.by ? ` · ${c.by}` : ""}</div></div>
                    {canReview && work.status !== "annulled" && <Button size="sm" disabled={busy} onClick={async () => { if (await confirmDialog({ title: "Вернуть эти ответы?", message: "Нынешние ответы сохранятся отдельной копией", confirmLabel: "Вернуть" })) void act("restore_copy", { backupId: c.id }, "Ответы возвращены"); }}>Вернуть</Button>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </aside>
    </>, document.body
  );
}
