import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, ListChecks, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { DIFFICULTY_LABEL, type Difficulty } from "../../../shared/exams";
import { DECISION_LABEL, REG_PRESETS, type Decision, type Exam, type ExamSection, type ExamSettings, type RegField, type ScaleBand } from "../../../shared/examRun";
import { Button, InfoHint, confirmDialog, toast } from "../../../components/ui";
import { btn, btnPrimary, card, input, label } from "../journals/components/ui";
import type { Api, DisciplineRow, SetRow } from "./examApi";
import QuestionPicker from "./QuestionPicker";
import GradePartsEditor from "./GradePartsEditor";
import AdmissionGate from "./AdmissionGate";
import SecuritySettings from "./SecuritySettings";
import { securityOf } from "../../../shared/examSecurity";
import CandidateDecisionsEditor from "./CandidateDecisionsEditor";
import EmailTemplateSelect from "../../../components/workspace/EmailTemplateSelect";
import { rpApi, type PageRow } from "../resultPages/resultPagesApi";

const ResultPageEditor = lazy(() => import("../resultPages/ResultPageEditor"));

/** Вступительный экзамен — как isAdmissionExam на сервере. */
const isAdmission = (st: ExamSettings) => { const ad = st.admission; return !!(ad && (ad.candidateForm || ad.referralOnly || (ad.grades || []).length || (ad.stages || []).length)); };

type Plan = { pool: number; have: Record<Difficulty, number>; want: number; short: { difficulty: Difficulty; need: number; have: number }[]; missing?: number };

/**
 * Конструктор экзамена: дисциплины из банка и все настройки, которые раньше
 * были зашиты в «Тесты» и «Срез», — каждая включается для этого экзамена.
 */
export default function ExamSettingsTab({ exam, api, bankApi, canEdit, onSaved, onDirty }: {
  exam: Exam; api: Api; bankApi: Api; canEdit: boolean; onSaved: (e: Exam) => void;
  /** Родитель знает о несохранённых правках (предупреждение при уходе) и может сохранить их сам. */
  onDirty?: (dirty: boolean, save: () => Promise<boolean>) => void;
}) {
  const [title, setTitle] = useState(exam.title);
  const [description, setDescription] = useState(exam.description);
  const [group, setGroup] = useState(exam.group);
  const [sections, setSections] = useState<ExamSection[]>(exam.sections);
  const [st, setSt] = useState<ExamSettings>(exam.settings);
  const [disciplines, setDisciplines] = useState<DisciplineRow[]>([]);
  const [sets, setSets] = useState<SetRow[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [tune, setTune] = useState(false);
  const [pageRows, setPageRows] = useState<PageRow[]>([]);
  const admissionExam = isAdmission(st);
  useEffect(() => {
    if (st.results.delivery !== "page") return;
    rpApi(exam.tenantId).then(j => setPageRows(j.pages || [])).catch(() => {});
  }, [exam.tenantId, st.results.delivery, st.results.pageId, editorOpen]);
  /** Раздел, вопросы которого сейчас отмечают. */
  const [picking, setPicking] = useState<number | null>(null);
  const [plans, setPlans] = useState<Record<string, Plan>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    bankApi("/disciplines").then(j => setDisciplines(j.disciplines)).catch(() => {});
    bankApi("/sets").then(j => setSets(j.sets)).catch(() => {});
  }, [bankApi]);
  // Сколько вопросов найдётся под каждый раздел — пересчёт при правке.
  useEffect(() => {
    const t = setTimeout(() => { api(`/exams/${exam.id}/plan`, { method: "POST", body: JSON.stringify({ sections }) }).then(j => setPlans(j.plans)).catch(() => {}); }, 400);
    return () => clearTimeout(t);
  }, [api, exam.id, sections]);

  const dirty = JSON.stringify({ title, description, group, sections, st }) !== JSON.stringify({ title: exam.title, description: exam.description, group: exam.group, sections: exam.sections, st: exam.settings });
  const set = <K extends Exclude<keyof ExamSettings, "paper">>(k: K, p: Partial<NonNullable<ExamSettings[K]>>) => setSt(s => ({ ...s, [k]: { ...(s[k] as object), ...p } }));
  const upd = (i: number, p: Partial<ExamSection>) => setSections(xs => xs.map((x, k) => (k === i ? { ...x, ...p } : x)));
  const move = (i: number, d: number) => setSections(xs => { const n = [...xs]; const j = i + d; if (j < 0 || j >= n.length) return xs; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const addSection = () => {
    const d = disciplines.find(x => !sections.some(s => s.disciplineId === x.code)) || disciplines[0];
    if (d) include(d);
  };
  /** Подтянуть дисциплину из банка в экзамен — в конец порядка прохождения. */
  const include = (d: DisciplineRow) =>
    setSections(xs => [...xs, { id: `s${Date.now().toString(36)}${xs.length}`, disciplineId: d.code, title: d.name, minutes: 30, mode: "all", levels: [], counts: { 1: 0, 2: 0, 3: 0 }, shuffle: false }]);
  /** Включить / выключить дисциплину одним нажатием. */
  const toggle = async (d: DisciplineRow) => {
    if (sections.some(s => s.disciplineId === d.code)) {
      if (!(await confirmDialog({ title: `Убрать «${d.name}» из экзамена?`, message: "Настройки раздела сбросятся", confirmLabel: "Убрать", danger: true }))) return;
      setSections(xs => xs.filter(s => s.disciplineId !== d.code));
    } else include(d);
  };

  const save = async (): Promise<boolean> => {
    setBusy(true); setError(null);
    try {
      const j = await api(`/exams/${exam.id}`, { method: "PUT", body: JSON.stringify({ title, description, group, sections, settings: st }) });
      setSections(j.exam.sections); setSt(j.exam.settings); onSaved(j.exam);
      toast.success("Сохранено"); dropDraft();
      return true;
    } catch (e: any) { setError(e.message); return false; }
    finally { setBusy(false); }
  };
  // Копия несохранённых правок в браузере: уход по меню или обрыв не стирают работу.
  const draftKey = `exam_draft_${exam.id}`;
  const [draft, setDraft] = useState<any>(() => {
    try { const d = JSON.parse(localStorage.getItem(draftKey) || "null"); return d && d.base === exam.updatedAt ? d : null; } catch { return null; }
  });
  useEffect(() => {
    if (!dirty || draft) return;
    const t = setTimeout(() => { try { localStorage.setItem(draftKey, JSON.stringify({ base: exam.updatedAt, title, description, group, sections, st })); } catch { /* хранилище недоступно */ } }, 600);
    return () => clearTimeout(t);
  }, [dirty, draft, draftKey, exam.updatedAt, title, description, group, sections, st]);
  const dropDraft = () => { try { localStorage.removeItem(draftKey); } catch { /* недоступно */ } setDraft(null); };
  const applyDraft = () => { setTitle(draft.title); setDescription(draft.description); setGroup(draft.group); setSections(draft.sections); setSt(draft.st); setDraft(null); };
  const saveRef = useRef(save); saveRef.current = save;
  useEffect(() => { onDirty?.(dirty, () => saveRef.current()); }, [dirty, onDirty]);
  useEffect(() => () => onDirty?.(false, async () => true), [onDirty]);

  const totalMinutes = sections.reduce((n, s, i) => n + (i > 0 && s.joinPrev ? 0 : s.minutes), 0);
  const totalQuestions = sections.reduce((n, s) => n + (plans[s.id]?.want ?? 0), 0);
  const toLocal = (ms: number | null) => (ms ? new Date(ms - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
  const fromLocal = (v: string) => (v ? new Date(v).getTime() : null);
  const Check = ({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) => (
    <label className="flex items-start gap-2 text-sm text-[var(--text-main)]"><input type="checkbox" className="mt-1" checked={checked} onChange={e => onChange(e.target.checked)} /> <span>{children}</span></label>
  );

  return (
    <fieldset disabled={!canEdit} className="space-y-4 pb-24">
      {canEdit && draft && dirty === false && (
        <div className={`${card} p-3 flex flex-wrap items-center gap-2`}>
          <span className="text-sm text-[var(--text-main)]">Найдены несохранённые правки</span>
          <button type="button" className={btnPrimary} onClick={applyDraft}>Восстановить</button>
          <button type="button" className={btn} onClick={dropDraft}>Отбросить</button>
        </div>
      )}
      <section className={`${card} p-4 grid sm:grid-cols-3 gap-3`}>
        <div className="sm:col-span-2"><span className={label}>Название</span><input className={input} value={title} onChange={e => setTitle(e.target.value)} /></div>
        <div><span className={label}>Папка</span><input className={input} value={group} onChange={e => setGroup(e.target.value)} placeholder="Вступительные 2027" /></div>
        <div className="sm:col-span-3"><span className={label}>Описание для ученика</span><textarea rows={2} className={input} value={description} onChange={e => setDescription(e.target.value)} placeholder="Что взять с собой, сколько длится, правила" /></div>
      </section>

      {/* Дисциплины банка — нажал и включил в этот экзамен, нажал ещё раз — убрал.
          Ничего не применяется ко всем экзаменам: у каждого свой набор. */}
      <section className={`${card} p-4 space-y-3`}>
        <div>
          <h3 className="font-bold text-[var(--text-main)]">Дисциплины из банка</h3>
        </div>
        {!disciplines.length && <p className="text-sm text-[var(--text-muted)]">В банке пока нет дисциплин.</p>}
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
          {disciplines.map(d => {
            const on = sections.some(s => s.disciplineId === d.code);
            return (
              <button key={d.code} type="button" onClick={() => toggle(d)} aria-pressed={on}
                className={`text-left rounded-xl border-2 p-3 transition ${on ? "border-[var(--accent)] bg-[var(--accent)]/5" : "border-[var(--border-color)] hover:border-[var(--accent)]/50"}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 min-w-0">
                    <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${on ? "bg-[var(--accent)] text-white" : "bg-[var(--bg-surface-hover)] text-[var(--text-muted)]"}`}>{d.code}</span>
                    <span className="font-semibold text-sm text-[var(--text-main)] truncate">{d.name}</span>
                  </span>
                  <span className={`relative w-9 h-5 rounded-full shrink-0 transition ${on ? "bg-[var(--accent)]" : "bg-[var(--border-color)]"}`}>
                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
                  </span>
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-1">{d.active} вопр.{d.levels.length ? ` · кл. ${d.levels.join(", ")}` : ""}</div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-end justify-between gap-2">
          <div>
            <h3 className="font-bold text-[var(--text-main)]">Порядок прохождения</h3>
            {!st.paper && <p className="text-xs text-[var(--text-muted)] tabular-nums">{totalMinutes} мин · {totalQuestions} вопр.</p>}
          </div>
          <button className={btn} onClick={addSection} disabled={!disciplines.length} title="Ещё одна часть, например вторая часть той же дисциплины"><Plus className="w-4 h-4" /> Часть</button>
        </div>
        <Check checked={!!st.paper} onChange={v => setSt(x => ({ ...x, paper: v }))}>Тест на бумаге — без вопросов, вводится число правильных</Check>
        {!sections.length && <div className={`${card} p-6 text-sm text-[var(--text-muted)] text-center`}>Включите дисциплины выше — они появятся здесь в порядке прохождения.</div>}
        {sections.map((s, i) => {
          const disc = disciplines.find(d => d.code === s.disciplineId);
          const plan = plans[s.id];
          return (
            <div key={s.id} className={`${card} p-4 space-y-3`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-[var(--text-muted)] w-5">{i + 1}.</span>
                <select className={`${input} !w-auto`} value={s.disciplineId} onChange={e => { const d = disciplines.find(x => x.code === e.target.value); upd(i, { disciplineId: e.target.value, title: d?.name || s.title, levels: [], questionIds: s.mode === "picked" ? [] : undefined }); }}>
                  {disciplines.map(d => <option key={d.code} value={d.code}>{d.code} · {d.name}</option>)}
                </select>
                <input className={`${input} flex-1 min-w-[160px]`} value={s.title} onChange={e => upd(i, { title: e.target.value })} placeholder="Название раздела для ученика" />
                {st.paper
                  ? <div className="flex items-center gap-1"><span className="text-xs text-[var(--text-muted)]">заданий</span><input type="number" min={1} className={`${input} !w-20`} value={s.tasks || ""} onChange={e => upd(i, { tasks: Math.max(0, Number(e.target.value) || 0) || undefined })} /></div>
                  : i > 0 && s.joinPrev
                  ? <span className="text-xs text-[var(--text-muted)] px-2">общий таймер</span>
                  : <div className="flex items-center gap-1"><input type="number" min={1} className={`${input} !w-20`} value={s.minutes} onChange={e => upd(i, { minutes: Number(e.target.value) || 1 })} /><span className="text-xs text-[var(--text-muted)]">мин</span></div>}
                <button className={btn} onClick={() => move(i, -1)} disabled={i === 0}><ArrowUp className="w-4 h-4" /></button>
                <button className={btn} onClick={() => move(i, 1)} disabled={i === sections.length - 1}><ArrowDown className="w-4 h-4" /></button>
                <button className={btn} onClick={() => setSections(xs => xs.filter((_, k) => k !== i))}><Trash2 className="w-4 h-4 text-rose-600" /></button>
              </div>
              {!st.paper && <>
              {s.mode !== "picked" && sets.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-[var(--text-main)]">Вопросы из</span>
                  <select className={`${input} !w-auto`} value={s.setId || ""} onChange={e => upd(i, { setId: e.target.value || undefined })}>
                    <option value="">всей дисциплины (все наборы)</option>
                    {sets.map(x => <option key={x.id} value={x.id}>набора «{x.name}»</option>)}
                  </select>
                  {!s.setId && <span className="text-[11px] text-amber-700">вопросы разных экзаменов смешаются — лучше выбрать набор</span>}
                </div>
              )}
              {s.mode !== "picked" && disc && disc.levels.length > 0 && (
                <div>
                  <span className={label}>Классы (уровни) вопросов</span>
                  <div className="flex flex-wrap gap-1.5">
                    {disc.levels.map(l => {
                      const on = s.levels.includes(l);
                      return <button key={l} type="button" onClick={() => upd(i, { levels: on ? s.levels.filter(x => x !== l) : [...s.levels, l] })}
                        className={`px-3 py-1 rounded-full text-xs font-medium border ${on ? "bg-[var(--accent)] border-[var(--accent)] text-white" : "border-[var(--border-color)] text-[var(--text-main)]"}`}>{l}</button>;
                    })}
                    <span className="text-[11px] text-[var(--text-muted)] self-center ml-1">{s.levels.length ? "" : "не выбрано — все классы"}</span>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-sm"><input type="radio" checked={s.mode === "all"} onChange={() => upd(i, { mode: "all" })} /> Все вопросы по порядку (фиксированный тест)</label>
                <label className="flex items-center gap-2 text-sm"><input type="radio" checked={s.mode === "random"} onChange={() => upd(i, { mode: "random" })} /> Случайный вариант по сложности</label>
                <label className="flex items-center gap-2 text-sm"><input type="radio" checked={s.mode === "picked"} onChange={() => upd(i, { mode: "picked", questionIds: s.questionIds || [] })} /> Только отмеченные вопросы</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.shuffle} onChange={e => upd(i, { shuffle: e.target.checked })} /> Перемешать порядок</label>
                {i > 0 && <label className="flex items-center gap-2 text-sm" title="Одна страница и один таймер с предыдущей дисциплиной; баллы — отдельно"><input type="checkbox" checked={!!s.joinPrev} onChange={e => upd(i, { joinPrev: e.target.checked })} /> Вместе с предыдущей (общий таймер)</label>}
              </div>
              {s.mode === "random" && (
                <div className="grid grid-cols-3 gap-2 max-w-md">
                  {([1, 2, 3] as Difficulty[]).map(d => (
                    <div key={d}>
                      <span className={label}>{DIFFICULTY_LABEL[d]}</span>
                      <input type="number" min={0} className={input} value={s.counts[d]} onChange={e => upd(i, { counts: { ...s.counts, [d]: Math.max(0, Number(e.target.value) || 0) } })} />
                      <div className="text-[11px] text-[var(--text-muted)] mt-0.5">в банке: {plan?.have[d] ?? "…"}</div>
                    </div>
                  ))}
                </div>
              )}
              {s.mode === "picked" && (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={btnPrimary} onClick={() => setPicking(i)}><ListChecks className="w-4 h-4" /> {(s.questionIds || []).length ? `Отмечено ${(s.questionIds || []).length} — изменить` : "Отметить вопросы"}</button>
                </div>
              )}
              {plan && (
                <div className={`text-xs ${plan.pool === 0 || plan.short.length || plan.missing ? "text-amber-700" : "text-[var(--text-muted)]"}`}>
                  {plan.pool === 0 ? <><AlertTriangle className="inline w-3.5 h-3.5 -mt-0.5" /> Нет активных вопросов под эти условия</>
                    : s.mode === "picked" ? <>Ученик получит {plan.want} вопр.{plan.missing ? ` · ${plan.missing} отмеченных выключены или удалены в банке — их не будет` : ""}</>
                    : <>Ученик получит {plan.want} вопр. из {plan.pool} подходящих{plan.short.map(x => ` · не хватает «${DIFFICULTY_LABEL[x.difficulty].toLowerCase()}»: нужно ${x.need}, есть ${x.have}`).join("")}</>}
                </div>
              )}
              </>}
            </div>
          );
        })}
      </section>

      <div className="grid lg:grid-cols-2 gap-4">
        <section className={`${card} p-4 space-y-3`}>
          <h3 className="font-bold text-[var(--text-main)]">Доступ</h3>
          <div>
            <span className={label}>PIN для входа</span>
            <select className={input} value={st.access.pinMode} onChange={e => set("access", { pinMode: e.target.value as any })}>
              <option value="hourly">Меняется каждый час — объявляет организатор в аудитории</option>
              <option value="fixed">Постоянный</option>
              <option value="none">Без PIN — по одной ссылке</option>
            </select>
            {st.access.pinMode === "fixed" && <input className={`${input} mt-2`} value={st.access.fixedPin} onChange={e => set("access", { fixedPin: e.target.value.replace(/\D/g, "").slice(0, 8) })} placeholder="Например 2580" />}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div><span className={label}>Открыт с</span><input type="datetime-local" className={input} value={toLocal(st.access.opensAt)} onChange={e => set("access", { opensAt: fromLocal(e.target.value) })} /></div>
            <div><span className={label}>по</span><input type="datetime-local" className={input} value={toLocal(st.access.closesAt)} onChange={e => set("access", { closesAt: fromLocal(e.target.value) })} /></div>
          </div>
          <div className="max-w-[220px]"><span className={label}>Попыток на человека</span><input type="number" min={1} max={20} className={input} value={st.access.maxAttempts} onChange={e => set("access", { maxAttempts: Number(e.target.value) || 1 })} /></div>
        </section>

        <section className={`${card} p-4 space-y-3`}>
          <h3 className="font-bold text-[var(--text-main)]">Допуск поступающих</h3>
          <AdmissionGate tenantId={exam.tenantId} value={st.admission || { referralOnly: false, grades: [], stages: [] }} onChange={admission => setSt(x => ({ ...x, admission }))} />
        </section>

        <section className={`${card} p-4 space-y-3 lg:col-span-2`}>
          <h3 className="font-bold text-[var(--text-main)]">Как ученик видит вопросы</h3>
          <div className="grid sm:grid-cols-2 gap-2">
            {([["paged", "По одному на экран", "Вопрос в центре экрана, прокрутка или «Далее» — к следующему. Внизу карта номеров: видно, что отвечено, можно вернуться."], ["list", "Все вопросы раздела списком", "Одна длинная страница, вопросы друг за другом."]] as const).map(([k, l, h]) => (
              <label key={k} className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 cursor-pointer ${(st.display?.layout || "paged") === k ? "border-[var(--accent)] bg-[var(--accent)]/5" : "border-[var(--border-color)]"}`}>
                <input type="radio" className="mt-1" checked={(st.display?.layout || "paged") === k} onChange={() => setSt(x => ({ ...x, display: { layout: k } }))} />
                <span><span className="block text-sm font-medium text-[var(--text-main)]">{l}</span><span className="block text-[11px] text-[var(--text-muted)]">{h}</span></span>
              </label>
            ))}
          </div>
        </section>

        <section className={`${card} p-4 space-y-2`}>
          <h3 className="font-bold text-[var(--text-main)]">Регистрация ученика</h3>
          <Check checked={st.registration.phone} onChange={v => set("registration", { phone: v })}>Телефон (по нему узнаём повторную попытку)</Check>
          <Check checked={st.registration.email} onChange={v => set("registration", { email: v })}>Почта</Check>
          <Check checked={st.registration.level} onChange={v => set("registration", { level: v })}>Спросить уровень</Check>
          {st.registration.level && <input className={`${input} ml-6 !w-60`} value={st.registration.levelLabel} onChange={e => set("registration", { levelLabel: e.target.value })} placeholder="Класс" />}
          <Check checked={st.registration.photo} onChange={v => set("registration", { photo: v })}>Фото с камеры перед началом (для сертификата и сверки личности)</Check>
          {/* Вступительный экзамен: вопросы «о себе» задаёт анкета кандидата — готовые поля здесь не дублируются. */}
          {(!admissionExam || (st.registration.extra || []).length > 0) && <RegFields value={st.registration.extra || []} onChange={extra => set("registration", { extra })} />}
        </section>

        <section className={`${card} p-4 space-y-2`}>
          <h3 className="font-bold text-[var(--text-main)]">Прокторинг</h3>
          <Check checked={st.proctoring.enabled} onChange={v => set("proctoring", { enabled: v })}>Наблюдение через камеру: нарушения со временем и снимки в досье</Check>
          {st.proctoring.enabled && (
            <div className="ml-6 space-y-1.5">
              {([["gazeAway", "Взгляд в сторону"], ["faceCount", "Второй человек в кадре / нет лица"], ["handTracking", "Руки и жесты"], ["audioAnalysis", "Разговор и подсказки (микрофон)"], ["phoneDetection", "Телефон и книги в кадре"]] as const).map(([k, l]) => (
                <Check key={k} checked={st.proctoring.detectors[k]} onChange={v => set("proctoring", { detectors: { ...st.proctoring.detectors, [k]: v } })}>{l}</Check>
              ))}
              <Check checked={st.proctoring.tabSwitch} onChange={v => set("proctoring", { tabSwitch: v })}>Уход со вкладки — нарушение</Check>
              <InfoHint>Без камеры экзамен не прерывается — работа помечается «без наблюдения». На балл прокторинг не влияет.</InfoHint>
            </div>
          )}
        </section>

        {!st.paper && <section className={`${card} p-4 space-y-3 lg:col-span-2`}>
          <h3 className="font-bold text-[var(--text-main)]">Ограничения</h3>
          <SecuritySettings value={securityOf(st)} onChange={security => setSt(x => ({ ...x, security }))} />
        </section>}

        <section className={`${card} p-4 space-y-3 lg:col-span-2`}>
          <h3 className="font-bold text-[var(--text-main)]">Оценка</h3>
          <GradePartsEditor parts={st.scoring.parts || []} sections={sections} onChange={parts => set("scoring", { parts })} />
          {(st.scoring.parts || []).length > 0 && <Check checked={!st.scoring.hideTotal} onChange={v => set("scoring", { hideTotal: !v })}>Общий итог по всем дисциплинам</Check>}
          {!((st.scoring.parts || []).length > 0 && st.scoring.hideTotal) && (<>
          <Check checked={st.scoring.marks.enabled} onChange={v => set("scoring", { marks: { ...st.scoring.marks, enabled: v } })}>Отметка 2–5 по процентам</Check>
          {st.scoring.marks.enabled && (
            <div className="ml-6 grid grid-cols-3 gap-2 max-w-sm">
              {([["pass", "«3» от, %"], ["good", "«4» от, %"], ["excellent", "«5» от, %"]] as const).map(([k, l]) => (
                <div key={k}><span className={label}>{l}</span><input type="number" min={0} max={100} className={input} value={st.scoring.marks[k]} onChange={e => set("scoring", { marks: { ...st.scoring.marks, [k]: Number(e.target.value) || 0 } })} /></div>
              ))}
            </div>
          )}
          <Check checked={st.scoring.band} onChange={v => set("scoring", { band: v })}>Балл 1,0–5,0 с половинками (как в IELTS)</Check>
          <ScaleEditor scale={st.scoring.scale} onChange={scale => set("scoring", { scale })} />
          </>)}
        </section>

        <section className={`${card} p-4 space-y-3 lg:col-span-2`}>
          <h3 className="font-bold text-[var(--text-main)]">Результаты</h3>
          <div className="grid sm:grid-cols-3 gap-2">
            {([["after_publish", "Ученик видит после публикации"], ["immediately", "Сразу после сдачи"], ["never", "Не показывать ученику"]] as const).map(([k, l]) => (
              <label key={k} className={`flex items-center gap-2 text-sm rounded-lg border px-3 py-2 ${st.results.showToStudent === k ? "border-[var(--accent)]" : "border-[var(--border-color)]"}`}>
                <input type="radio" checked={st.results.showToStudent === k} onChange={() => set("results", { showToStudent: k })} /> {l}
              </label>
            ))}
          </div>
          <Check checked={st.results.requireReview} onChange={v => set("results", { requireReview: v })}>Публиковать только проверенные работы</Check>
          <Check checked={st.results.certificate} onChange={v => set("results", { certificate: v })}>Сертификат (печать и PDF, у ученика — после публикации)</Check>
          {st.results.certificate && <input className={`${input} ml-6 !w-96 max-w-full`} value={st.results.certificateTitle} onChange={e => set("results", { certificateTitle: e.target.value })} />}
          {admissionExam
            ? <CandidateDecisionsEditor tenantId={exam.tenantId} />
            : <Check checked={st.results.decisions} onChange={v => set("results", { decisions: v })}>Решение по работе: принят / резерв / не принят, с комментарием</Check>}
          <GroupsEditor groups={st.results.groups} onChange={groups => set("results", { groups })} />
          <EmailTemplateSelect tenantId={exam.tenantId} kind="tested" title="Письмо после теста" value={st.results.emailTemplate || ""} onChange={emailTemplate => set("results", { emailTemplate })} />
          <div className="border-t border-[var(--border-color)] pt-3 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-[var(--text-main)]">Результаты приходят</span>
                {([["email", admissionExam ? "Письмом" : "Как обычно"], ["page", "Страницей по ссылке"]] as const).map(([k, l]) => (
                  <label key={k} className={`flex items-center gap-2 text-sm rounded-lg border px-3 py-1.5 ${st.results.delivery === k ? "border-[var(--accent)]" : "border-[var(--border-color)]"}`}>
                    <input type="radio" disabled={!canEdit} checked={st.results.delivery === k} onChange={() => set("results", { delivery: k })} /> {l}
                  </label>
                ))}
              </div>
              {st.results.delivery === "page" && (<>
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-color)] p-3">
                  <span className="text-sm text-[var(--text-muted)]">Страница</span>
                  <span className="text-sm font-semibold text-[var(--text-main)]">{st.results.pageId ? (pageRows.find(x => x.id === st.results.pageId)?.name || "Выбрана") : "не выбрана"}</span>
                  {canEdit && <Button className="ml-auto" size="sm" variant="secondary" onClick={() => setEditorOpen(true)}>Открыть редактор</Button>}
                </div>
                <div><button type="button" className="text-sm text-[var(--accent)] font-semibold hover:underline" aria-expanded={tune} onClick={() => setTune(v => !v)}>Настроить письмо</button></div>
                {tune && <>
                <EmailTemplateSelect tenantId={exam.tenantId} kind="results_ready" title="Письмо «Результаты готовы»" value={st.results.readyEmail || ""} onChange={readyEmail => set("results", { readyEmail })} disabled={!canEdit} />
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-[var(--text-main)]">Отправлять письмо</span>
                  {([["publish", "При публикации"], ["manual", "Вручную"]] as const).map(([k, l]) => (
                    <label key={k} className={`flex items-center gap-2 text-sm rounded-lg border px-3 py-1.5 ${st.results.sendOn === k ? "border-[var(--accent)]" : "border-[var(--border-color)]"}`}>
                      <input type="radio" disabled={!canEdit} checked={st.results.sendOn === k} onChange={() => set("results", { sendOn: k })} /> {l}
                    </label>
                  ))}
                </div>
                </>}
              </>)}
            </div>
        </section>
      </div>

      {editorOpen && (
        <Suspense fallback={null}>
          <ResultPageEditor tenantId={exam.tenantId} pageId={st.results.pageId || null} {...(admissionExam ? {} : { pageKind: "exam" as const, outcomes: st.results.decisions ? (Object.keys(DECISION_LABEL) as Decision[]).map(id => ({ id, label: DECISION_LABEL[id] })) : [] })} onClose={() => setEditorOpen(false)}
            onBound={(pageId, nm) => { set("results", { pageId }); setPageRows(rows => (rows.some(x => x.id === pageId) ? rows.map(x => (x.id === pageId ? { ...x, name: nm } : x)) : [...rows, { id: pageId, name: nm, updatedAt: Date.now(), outcomes: [] }])); }} />
        </Suspense>
      )}

      {picking !== null && sections[picking] && (
        <QuestionPicker bankApi={bankApi} disciplineId={sections[picking].disciplineId} title={sections[picking].title} sets={sets}
          initial={sections[picking].questionIds || []} canEdit={canEdit}
          onApply={ids => { upd(picking, { questionIds: ids }); setPicking(null); }} onClose={() => setPicking(null)} />
      )}

      {canEdit && (
        <div className="fixed bottom-3 left-3 right-3 md:left-auto md:bottom-4 md:right-4 z-40 flex flex-col-reverse md:flex-row items-stretch md:items-center gap-2">
          {error && <div className="text-sm text-rose-600 bg-[var(--bg-surface)] border border-rose-500/30 rounded-lg px-3 py-2 shadow md:max-w-md">{error}</div>}
          {dirty && <div className="text-sm text-amber-600 bg-[var(--bg-surface)] border border-amber-500/30 rounded-lg px-3 py-2 shadow">Есть несохранённые изменения</div>}
          <button className={`${btnPrimary} shadow-lg px-5 py-3 justify-center`} onClick={save} disabled={busy}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Сохранить</button>
        </div>
      )}
    </fieldset>
  );
}

function ScaleEditor({ scale, onChange }: { scale: ScaleBand[]; onChange: (s: ScaleBand[]) => void }) {
  // Без пересортировки при наборе — строка не должна прыгать под курсором; порядок наводит сервер.
  const rows = scale;
  return (
    <div>
      <span className={label}>Шкала уровней (необязательно)</span>
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-2 mb-1">
          <span className="text-xs text-[var(--text-muted)]">от</span>
          <input type="number" min={0} max={100} className={`${input} !w-20`} value={r.minPercent} onChange={e => onChange(rows.map((x, k) => (k === i ? { ...x, minPercent: Number(e.target.value) || 0 } : x)))} />
          <span className="text-xs text-[var(--text-muted)]">%</span>
          <input className={`${input} flex-1`} value={r.label} onChange={e => onChange(rows.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)))} />
          <button type="button" className={btn} onClick={() => onChange(rows.filter((_, k) => k !== i))}><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}
      <button type="button" className={btn} onClick={() => onChange([...rows, { minPercent: 0, label: "" }])}><Plus className="w-3.5 h-3.5" /> Уровень</button>
    </div>
  );
}

function GroupsEditor({ groups, onChange }: { groups: string[]; onChange: (g: string[]) => void }) {
  const [text, setText] = useState(groups.join(", "));
  useEffect(() => { setText(groups.join(", ")); }, [groups.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <span className={label}>Распределение по группам (классам)</span>
      <input className={input} value={text} onChange={e => setText(e.target.value)} onBlur={() => onChange(text.split(/[,;\n]/).map(x => x.trim()).filter(Boolean))} placeholder="7А, 7Б, 7В — пусто: не распределять" />
    </div>
  );
}

/** Поля «о себе» на странице регистрации: готовые — кнопкой, свои — строкой. */
function RegFields({ value, onChange }: { value: RegField[]; onChange: (v: RegField[]) => void }) {
  const has = (id: string) => value.some(f => f.id === id);
  const upd = (k: number, p: Partial<RegField>) => onChange(value.map((f, j) => (j === k ? { ...f, ...p } : f)));
  return (
    <div className="pt-2 space-y-2">
      <span className={label}>О себе</span>
      <div className="flex flex-wrap gap-1.5">
        {REG_PRESETS.map(p => (
          <button key={p.id} type="button" onClick={() => onChange(has(p.id) ? value.filter(f => f.id !== p.id) : [...value, p])}
            className={`px-3 py-1 rounded-full text-xs font-medium border ${has(p.id) ? "bg-[var(--accent)] border-[var(--accent)] text-white" : "border-[var(--border-color)] text-[var(--text-main)]"}`}>{p.label}</button>
        ))}
      </div>
      {value.map((f, k) => (
        <div key={f.id} className="flex flex-wrap items-center gap-1.5">
          <input className={`${input} flex-1 min-w-[160px]`} value={f.label} onChange={e => upd(k, { label: e.target.value })} />
          <select className={`${input} !w-auto`} value={f.kind} onChange={e => upd(k, { kind: e.target.value as RegField["kind"] })}><option value="text">текст</option><option value="date">дата</option><option value="phone">телефон</option></select>
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={f.required} onChange={e => upd(k, { required: e.target.checked })} /> обязательно</label>
          <button type="button" className={btn} onClick={() => onChange(value.filter((_, j) => j !== k))}><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}
      <button type="button" className={btn} onClick={() => onChange([...value, { id: `f${Date.now().toString(36)}`, label: "Поле", kind: "text", required: false }])}><Plus className="w-4 h-4" /> Своё поле</button>
    </div>
  );
}
