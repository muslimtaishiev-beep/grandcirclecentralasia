/**
 * Экзамен: конструктор, вариант, подсчёт, отметки, аналитика.
 *
 * Всё, что раньше было зашито в «Тесты» и «Вступительный срез» (классы 5–11,
 * два предмета, SAT, отметки 2–5, рекомендация класса, решение о приёме),
 * здесь — настройки конкретного экзамена. Организация собирает экзамен из
 * дисциплин своего банка и включает только то, что ей нужно.
 *
 * Проверка ответа — lib/scoringEngine.isAnswerCorrect, как у прежнего теста.
 * Модуль общий для сервера и браузера.
 */
import { isAnswerCorrect } from "../lib/scoringEngine.js";
import type { BankQuestion, Difficulty, QuestionType } from "./exams.js";
import { NORMAL_SECURITY, sanitizeSecurity, type AttemptPause, type ExamSecurity } from "./examSecurity.js";

// ── Конструктор ─────────────────────────────────────────────────────────

export interface ExamSection {
  id: string;
  disciplineId: string;
  title: string;
  minutes: number;
  /**
   * all — все активные вопросы дисциплины для уровней по порядку;
   * random — выборка по сложности;
   * picked — только вопросы, отмеченные в этом экзамене (questionIds): так
   * вопросы одного экзамена не попадают в другой через общий банк.
   */
  mode: "all" | "random" | "picked";
  /** Для picked — номера вопросов банка в порядке прохождения. */
  questionIds?: string[];
  /** Из какого набора брать вопросы (для all и random). Пусто — из всей дисциплины. */
  setId?: string;
  /** Какие уровни (классы) брать. Пусто — все вопросы дисциплины. */
  levels: string[];
  counts: Record<Difficulty, number>;
  shuffle: boolean;
  /**
   * Идёт вместе с предыдущей дисциплиной: одна страница и общий таймер
   * (минуты берутся у первой в группе). Баллы — по-прежнему по каждой
   * дисциплине. Так был устроен прежний вступительный тест: русский,
   * математика и логика — одной частью на 90 минут.
   */
  joinPrev?: boolean;
  /** Тест на бумаге: сколько заданий в разделе — от него считается процент. */
  tasks?: number;
}

export interface ScaleBand { minPercent: number; label: string }

/** Поле регистрации ученика. По направлению заполняется из карточки поступающего (prefill). */
export interface RegField { id: string; label: string; kind: "text" | "date" | "phone"; required: boolean }
/** Готовые поля «о себе»: id совпадает с полем карточки поступающего — так они подставляются сами. */
export const REG_PRESETS: RegField[] = [
  { id: "birthDate", label: "Дата рождения", kind: "date", required: true },
  { id: "school", label: "Школа, из которой переходит", kind: "text", required: true },
  { id: "studentPhone", label: "Телефон ученика", kind: "phone", required: false },
  { id: "parentName", label: "ФИО родителя", kind: "text", required: true },
  { id: "parentPhone", label: "Телефон родителя", kind: "phone", required: true },
];
export function sanitizeExtra(raw: unknown): RegField[] {
  const seen = new Set<string>();
  return (Array.isArray(raw) ? raw : []).slice(0, 12).map((f: any, i: number) => ({
    id: /^[A-Za-z0-9_-]{1,32}$/.test(String(f?.id)) ? String(f.id) : `f${i + 1}`,
    label: String(f?.label ?? "").trim().slice(0, 80),
    kind: (["text", "date", "phone"].includes(f?.kind) ? f.kind : "text") as RegField["kind"],
    required: f?.required === true,
  })).filter(f => f.label && !seen.has(f.id) && (seen.add(f.id), true));
}
/** Ответы на поля «о себе»: только объявленные, обязательные — заполнены. */
export function readExtra(fields: RegField[], raw: any): { values: Record<string, string>; missing: string[] } {
  const values: Record<string, string> = {}; const missing: string[] = [];
  for (const f of fields) {
    let v = String(raw?.[f.id] ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 160);
    if (f.kind === "date" && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) v = "";
    if (f.kind === "phone" && v && v.replace(/\D/g, "").length < 9) v = "";
    if (v) values[f.id] = v; else if (f.required) missing.push(f.label);
  }
  return { values, missing };
}

/**
 * Часть оценки: свои дисциплины и свой вид итога. Так основная часть
 * (русский, математика, логика) получает баллы, а английский — уровень, и
 * они не смешиваются в один процент.
 * - percent — процент; points — «набрано / из»;
 * - mark5 — отметка 2–5 по порогам; band — 1,0–5,0 с половинками;
 * - labels — свои слова по порогам процента: «Молодец», A–F, «+ / −», 1–9, уровни.
 */
export type GradeKind = "percent" | "points" | "mark5" | "band" | "labels";
export interface GradePart {
  id: string;
  title: string;
  /** id разделов (дисциплин) экзамена, которые входят в часть. */
  sections: string[];
  kind: GradeKind;
  marks?: { pass: number; good: number; excellent: number };
  bands?: ScaleBand[];
}
export interface PartResult { id: string; title: string; kind: GradeKind; earned: number; max: number; percent: number; value: string }

export interface ExamSettings {
  registration: {
    phone: boolean; email: boolean; level: boolean; levelLabel: string; photo: boolean;
    /** Дополнительные поля «о себе» на странице регистрации — попадают в работу и отчёт. */
    extra?: RegField[];
  };
  access: {
    pinMode: "hourly" | "fixed" | "none";
    fixedPin: string;
    opensAt: number | null;
    closesAt: number | null;
    /** Сколько раз один человек может сдать без разрешения менеджера. */
    maxAttempts: number;
  };
  proctoring: {
    enabled: boolean;
    detectors: { gazeAway: boolean; faceCount: boolean; handTracking: boolean; audioAnalysis: boolean; phoneDetection: boolean };
    /** Считать нарушением уход со вкладки. */
    tabSwitch: boolean;
  };
  scoring: {
    /** Отметка 2–5 по порогам процента. */
    marks: { enabled: boolean; pass: number; good: number; excellent: number };
    /** Балл 1.0–5.0 с половинками (как band score в IELTS). */
    band: boolean;
    /** Шкала результата: от процента — подпись (уровень, рекомендация). */
    scale: ScaleBand[];
    /** Части оценки, каждая со своим итогом. Пусто — только общий итог. */
    parts?: GradePart[];
    /** Не показывать общий итог по всем дисциплинам — когда части нельзя смешивать. */
    hideTotal?: boolean;
  };
  results: {
    showToStudent: "never" | "after_publish" | "immediately";
    /** Публиковать только проверенные работы. */
    requireReview: boolean;
    certificate: boolean;
    certificateTitle: string;
    /** Решение по работе: принят / резерв / не принят. */
    decisions: boolean;
    /** Распределение по группам (классам): список групп. Пусто — выключено. */
    groups: string[];
    /** Шаблон письма после теста (email_templates). Пусто — письма нет. */
    emailTemplate?: string;
    /** Как приходят результаты поступающему: письмом с решением или страницей по ссылке. */
    delivery: "email" | "page";
    /** Страница результатов (result_pages), когда delivery = page. */
    pageId?: string;
    /** Шаблон письма «Результаты готовы»; пусто — встроенное. */
    readyEmail?: string;
    /** Когда уходит письмо «Результаты готовы»: при публикации или отдельной кнопкой. */
    sendOn: "publish" | "manual";
  };
  display: {
    /** paged — один вопрос на экран, листается прокруткой и кнопками; list — все вопросы раздела лентой. */
    layout: "paged" | "list";
  };
  /**
   * Допуск поступающих. stages — анкеты (шаблоны), которые нужно пройти до
   * теста, и какие их итоги пускают (пусто — по «пускает к тесту» в самом
   * шаблоне). grades — для поступающих в какие классы этот экзамен.
   * referralOnly — войти можно только по направлению (QR), без ручной регистрации.
   */
  admission?: {
    referralOnly: boolean; grades: number[]; stages: { templateId: string; passOutcomes: string[] }[];
    /** Уровень по предмету в анкете кандидата: «средний» от mid %, «отличный» от high %. */
    levels?: { mid: number; high: number };
    /** Вместо сертификата и «Отчёта по темам» — анкета кандидата организации. */
    candidateForm?: boolean;
    /** Шаблон письма родителю с направлением на этот экзамен. Пусто — письма нет. */
    referralEmail?: string;
  };
  /**
   * Тест на бумаге: вопросов нет, ученик пишет в школе, администратор вносит
   * число правильных по разделам (из «заданий» раздела). Онлайн не открывается.
   */
  paper?: boolean;
  /** Ограничения на время теста и пауза при обрыве связи. Нет — экзамен сохранён до появления настройки. */
  security?: ExamSecurity;
}

export type ExamStatus = "draft" | "open" | "closed";

export interface Exam {
  id: string;
  tenantId: string;
  code: string;
  title: string;
  description: string;
  group: string;
  status: ExamStatus;
  sections: ExamSection[];
  settings: ExamSettings;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
  archived?: boolean;
}

export const DEFAULT_SETTINGS: ExamSettings = {
  registration: { phone: true, email: false, level: false, levelLabel: "Класс", photo: false },
  access: { pinMode: "hourly", fixedPin: "", opensAt: null, closesAt: null, maxAttempts: 1 },
  proctoring: {
    enabled: false,
    detectors: { gazeAway: true, faceCount: true, handTracking: true, audioAnalysis: true, phoneDetection: true },
    tabSwitch: false,
  },
  scoring: {
    marks: { enabled: false, pass: 50, good: 65, excellent: 85 },
    band: false,
    scale: [],
  },
  results: {
    showToStudent: "after_publish",
    requireReview: false,
    certificate: false,
    certificateTitle: "Сертификат о результатах экзамена",
    decisions: false,
    groups: [],
    delivery: "email",
    sendOn: "publish",
  },
  display: { layout: "paged" },
  admission: { referralOnly: false, grades: [], stages: [], levels: { mid: 50, high: 77 }, candidateForm: false },
  paper: false,
  security: NORMAL_SECURITY,
};

const num = (v: unknown, min: number, max: number, def: number) => {
  const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const s = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const b = (v: unknown, def: boolean) => (typeof v === "boolean" ? v : def);

export function sanitizeSections(raw: unknown): ExamSection[] {
  const out: ExamSection[] = [];
  const ids = new Set<string>();
  for (const r of (Array.isArray(raw) ? raw : []).slice(0, 20) as any[]) {
    const disciplineId = s(r?.disciplineId, 8).toUpperCase();
    if (!disciplineId) continue;
    let id = s(r?.id, 40);
    if (!/^[\w-]{2,40}$/.test(id) || ids.has(id)) id = `s${Date.now().toString(36)}${out.length}`;
    ids.add(id);
    const c = r?.counts || {};
    out.push({
      id, disciplineId,
      title: s(r?.title, 80) || disciplineId,
      minutes: Math.round(num(r?.minutes, 1, 600, 30)),
      mode: r?.mode === "random" ? "random" : r?.mode === "picked" ? "picked" : "all",
      // Только вопросы своей дисциплины, без повторов, не больше 500.
      ...(r?.mode !== "picked" && /^set_[a-z0-9]{4,24}$/.test(String(r?.setId || "")) ? { setId: String(r.setId) } : {}),
      ...(r?.mode === "picked" ? { questionIds: [...new Set<string>((Array.isArray(r?.questionIds) ? r.questionIds : []).map((x: unknown) => s(x, 20).toUpperCase())
        .filter((x: string) => /^[A-Z][A-Z0-9]{1,7}-\d{4,6}$/.test(x) && x.startsWith(`${disciplineId}-`)))].slice(0, 500) } : {}),
      levels: (Array.isArray(r?.levels) ? r.levels : []).map((x: unknown) => s(x, 20)).filter(Boolean).slice(0, 30),
      counts: { 1: Math.round(num(c[1], 0, 500, 0)), 2: Math.round(num(c[2], 0, 500, 0)), 3: Math.round(num(c[3], 0, 500, 0)) },
      shuffle: b(r?.shuffle, false),
      ...(out.length && r?.joinPrev === true ? { joinPrev: true } : {}),
      ...(Number(r?.tasks) > 0 ? { tasks: Math.round(num(r.tasks, 1, 500, 1)) } : {}),
    });
  }
  return out;
}

const KINDS: GradeKind[] = ["percent", "points", "mark5", "band", "labels"];
function sanitizeBands(v: unknown): ScaleBand[] {
  return (Array.isArray(v) ? v : [])
    .map((x: any) => ({ minPercent: Math.round(num(x?.minPercent, 0, 100, 0)), label: s(x?.label, 60) }))
    .filter((x: ScaleBand) => x.label).slice(0, 20)
    .sort((a: ScaleBand, c: ScaleBand) => c.minPercent - a.minPercent);
}
export function sanitizeParts(v: unknown): GradePart[] {
  return (Array.isArray(v) ? v : []).slice(0, 12).map((p: any, i: number) => {
    const kind: GradeKind = KINDS.includes(p?.kind) ? p.kind : "percent";
    const m = p?.marks || {};
    return {
      id: /^[A-Za-z0-9_-]{1,40}$/.test(String(p?.id)) ? String(p.id) : `p${i + 1}`,
      title: s(p?.title, 60) || `Часть ${i + 1}`,
      sections: [...new Set<string>((Array.isArray(p?.sections) ? p.sections : []).map((x: unknown) => s(x, 60)).filter(Boolean))].slice(0, 50),
      kind,
      ...(kind === "mark5" ? { marks: { pass: Math.round(num(m.pass, 0, 100, 50)), good: Math.round(num(m.good, 0, 100, 65)), excellent: Math.round(num(m.excellent, 0, 100, 85)) } } : {}),
      ...(kind === "labels" ? { bands: sanitizeBands(p?.bands) } : {}),
    };
  });
}

/** Id шаблона письма или пусто. */
const tplId = (v: unknown): string => (/^[A-Za-z0-9_-]{4,64}$/.test(String(v ?? "")) ? String(v) : "");

export function sanitizeSettings(raw: any): ExamSettings {
  const d = DEFAULT_SETTINGS;
  const r = raw || {};
  const scale = (Array.isArray(r.scoring?.scale) ? r.scoring.scale : [])
    .map((x: any) => ({ minPercent: Math.round(num(x?.minPercent, 0, 100, 0)), label: s(x?.label, 60) }))
    .filter((x: ScaleBand) => x.label).slice(0, 12)
    .sort((a: ScaleBand, c: ScaleBand) => c.minPercent - a.minPercent);
  const m = r.scoring?.marks || {};
  const toTime = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
  return {
    registration: {
      phone: b(r.registration?.phone, d.registration.phone),
      email: b(r.registration?.email, d.registration.email),
      level: b(r.registration?.level, d.registration.level),
      levelLabel: s(r.registration?.levelLabel, 30) || d.registration.levelLabel,
      photo: b(r.registration?.photo, d.registration.photo),
      extra: sanitizeExtra(r.registration?.extra),
    },
    access: {
      pinMode: ["hourly", "fixed", "none"].includes(r.access?.pinMode) ? r.access.pinMode : d.access.pinMode,
      fixedPin: s(r.access?.fixedPin, 12).replace(/\s/g, ""),
      opensAt: toTime(r.access?.opensAt),
      closesAt: toTime(r.access?.closesAt),
      maxAttempts: Math.round(num(r.access?.maxAttempts, 1, 20, 1)),
    },
    proctoring: {
      enabled: b(r.proctoring?.enabled, d.proctoring.enabled),
      detectors: Object.fromEntries(Object.entries(d.proctoring.detectors).map(([k, v]) => [k, b(r.proctoring?.detectors?.[k], v)])) as ExamSettings["proctoring"]["detectors"],
      tabSwitch: b(r.proctoring?.tabSwitch, d.proctoring.tabSwitch),
    },
    scoring: {
      marks: {
        enabled: b(m.enabled, d.scoring.marks.enabled),
        pass: Math.round(num(m.pass, 0, 100, d.scoring.marks.pass)),
        good: Math.round(num(m.good, 0, 100, d.scoring.marks.good)),
        excellent: Math.round(num(m.excellent, 0, 100, d.scoring.marks.excellent)),
      },
      band: b(r.scoring?.band, d.scoring.band),
      scale,
      parts: sanitizeParts(r.scoring?.parts),
      hideTotal: b(r.scoring?.hideTotal, false),
    },
    results: {
      showToStudent: ["never", "after_publish", "immediately"].includes(r.results?.showToStudent) ? r.results.showToStudent : d.results.showToStudent,
      requireReview: b(r.results?.requireReview, d.results.requireReview),
      certificate: b(r.results?.certificate, d.results.certificate),
      certificateTitle: s(r.results?.certificateTitle, 120) || d.results.certificateTitle,
      decisions: b(r.results?.decisions, d.results.decisions),
      groups: [...new Set<string>((Array.isArray(r.results?.groups) ? r.results.groups : []).map((x: unknown) => s(x, 30)).filter(Boolean))].slice(0, 60),
      emailTemplate: tplId(r.results?.emailTemplate),
      delivery: r.results?.delivery === "page" ? "page" : "email",
      pageId: tplId(r.results?.pageId),
      readyEmail: tplId(r.results?.readyEmail),
      sendOn: r.results?.sendOn === "manual" ? "manual" : "publish",
    },
    display: { layout: r.display?.layout === "list" ? "list" : d.display.layout },
    admission: {
      referralOnly: b(r.admission?.referralOnly, false),
      grades: [...new Set<number>((Array.isArray(r.admission?.grades) ? r.admission.grades : []).map(Number).filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 12))].sort((a, c) => a - c),
      stages: (Array.isArray(r.admission?.stages) ? r.admission.stages : []).slice(0, 6)
        .map((x: any) => ({ templateId: s(x?.templateId, 40), passOutcomes: [...new Set<string>((Array.isArray(x?.passOutcomes) ? x.passOutcomes : []).map((v: unknown) => s(v, 40)).filter(Boolean))].slice(0, 8) }))
        .filter((x: { templateId: string }) => /^[A-Za-z0-9_-]{1,40}$/.test(x.templateId)),
      levels: (() => {
        const mid = Math.round(num(r.admission?.levels?.mid, 0, 100, 50));
        return { mid, high: Math.max(mid, Math.round(num(r.admission?.levels?.high, 0, 100, 77))) };
      })(),
      candidateForm: b(r.admission?.candidateForm, false),
      referralEmail: tplId(r.admission?.referralEmail),
    },
    paper: b(r.paper, false),
    security: sanitizeSecurity(r.security),
  };
}

/** Уровень по предмету в анкете кандидата. */
export const LEVEL_LABELS = ["Низкий", "Средний", "Отличный"] as const;
export const levelOf = (percent: number, l: { mid: number; high: number } = { mid: 50, high: 77 }): 0 | 1 | 2 =>
  percent >= l.high ? 2 : percent >= l.mid ? 1 : 0;

/**
 * Результат теста на бумаге: по разделу — правильных из заданий. Так
 * бумажная работа считается и показывается как обычная (проценты, части,
 * отметка), только без вопросов и разбора по темам.
 */
export function paperResult(exam: Pick<Exam, "sections" | "settings">, correct: Record<string, number>): ExamResult {
  const sections: SectionResult[] = exam.sections.filter(x => (x.tasks || 0) > 0).map(x => {
    const total = x.tasks || 0;
    const c = Math.max(0, Math.min(total, Math.round(Number(correct[x.id]) || 0)));
    return { id: x.id, title: x.title, earned: c, max: total, percent: pct(c, total), correct: c, total };
  });
  const earned = sections.reduce((n, x) => n + x.earned, 0), max = sections.reduce((n, x) => n + x.max, 0);
  const percent = pct(earned, max);
  return {
    earned, max, percent, correct: earned, total: max, sections, topics: [], items: [],
    mark: markOf(percent, exam.settings.scoring.marks), band: exam.settings.scoring.band ? bandOf(percent) : null,
    scaleLabel: scaleOf(percent, exam.settings.scoring.scale),
  };
}

export const isWindowOpen = (e: Pick<Exam, "status" | "settings">, now = Date.now()) =>
  e.status === "open"
  && (!e.settings.access.opensAt || now >= e.settings.access.opensAt)
  && (!e.settings.access.closesAt || now <= e.settings.access.closesAt);

// ── Вариант ─────────────────────────────────────────────────────────────

const levelOk = (q: Pick<BankQuestion, "levels">, levels: string[]) =>
  !levels.length || !q.levels.length || q.levels.some(l => levels.includes(l));

/** Вопросы банка, подходящие разделу, — для конструктора и сборки варианта. */
export function sectionPool(section: ExamSection, bank: BankQuestion[]): BankQuestion[] {
  if (section.mode === "picked") {
    // Порядок — как отметили в экзамене; выключенные и удалённые выпадают.
    const byId = new Map(bank.map(q => [q.id, q]));
    return (section.questionIds || []).map(id => byId.get(id)).filter((q): q is BankQuestion => !!q && q.active);
  }
  return bank.filter(q => q.active && q.disciplineId === section.disciplineId && levelOk(q, section.levels)
    && (!section.setId || (q.sets || []).includes(section.setId)))
    .sort((a, c) => (a.order ?? 1e9) - (c.order ?? 1e9) || a.number - c.number);
}

export function sectionPlan(section: ExamSection, bank: BankQuestion[]) {
  const pool = sectionPool(section, bank);
  const have = { 1: 0, 2: 0, 3: 0 } as Record<Difficulty, number>;
  for (const q of pool) have[q.difficulty]++;
  // Сколько ученик получит на деле: заказано больше, чем есть, — дадим сколько есть.
  const want = section.mode !== "random" ? pool.length : ([1, 2, 3] as Difficulty[]).reduce((n, d) => n + Math.min(section.counts[d], have[d]), 0);
  // Отмечены, но выключены или удалены в банке — ученик их не получит.
  const missing = section.mode === "picked" ? (section.questionIds || []).length - pool.length : 0;
  const short = section.mode === "random"
    ? ([1, 2, 3] as Difficulty[]).filter(d => section.counts[d] > have[d]).map(d => ({ difficulty: d, need: section.counts[d], have: have[d] }))
    : [];
  return { pool: pool.length, have, want, short, missing };
}

function shuffle<T>(a: T[], rnd: () => number = Math.random): T[] {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; }
  return x;
}

/**
 * Вопросы раздела для одного ученика. В случайном режиме — по сложности,
 * стараясь не брать подряд одну тему: выбираем по кругу из тем.
 */
export function pickSectionQuestions(section: ExamSection, bank: BankQuestion[], rnd: () => number = Math.random): BankQuestion[] {
  const pool = sectionPool(section, bank);
  if (section.mode !== "random") return section.shuffle ? shuffle(pool, rnd) : pool;
  const out: BankQuestion[] = [];
  for (const d of [1, 2, 3] as Difficulty[]) {
    const need = section.counts[d];
    if (!need) continue;
    const byTopic = new Map<string, BankQuestion[]>();
    for (const q of shuffle(pool.filter(x => x.difficulty === d), rnd)) {
      const k = q.topic || "—"; byTopic.set(k, [...(byTopic.get(k) || []), q]);
    }
    const topics = shuffle([...byTopic.keys()], rnd);
    while (out.filter(q => q.difficulty === d).length < need && topics.some(t => byTopic.get(t)!.length)) {
      for (const t of topics) {
        const list = byTopic.get(t)!;
        if (list.length && out.filter(q => q.difficulty === d).length < need) out.push(list.shift()!);
      }
    }
  }
  return section.shuffle ? shuffle(out, rnd) : out;
}

// ── Подсчёт ─────────────────────────────────────────────────────────────

/** То, что попадает в работу ученика при старте: вопрос с ключом на тот момент. */
export type FrozenQuestion = Pick<BankQuestion, "id" | "disciplineId" | "type" | "points" | "answer" | "topic" | "difficulty"> & Record<string, any>;

export interface ResultItem {
  qid: string;
  sectionId: string;
  topic: string;
  type: QuestionType;
  difficulty: Difficulty;
  points: number;
  auto: number;
  earned: number;
  correct: boolean;
  answer: string;
  overridden: boolean;
}
export interface SectionResult { id: string; title: string; earned: number; max: number; percent: number; correct: number; total: number }
export interface ExamResult {
  earned: number;
  max: number;
  percent: number;
  correct: number;
  total: number;
  sections: SectionResult[];
  topics: { topic: string; earned: number; max: number; percent: number }[];
  items: ResultItem[];
  mark: number | null;
  band: number | null;
  scaleLabel: string | null;
}

const pct = (a: number, m: number) => (m ? Math.round((a / m) * 1000) / 10 : 0);
const answerText = (v: unknown) => (v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v));

export function markOf(percent: number, m: ExamSettings["scoring"]["marks"]): number | null {
  if (!m.enabled) return null;
  return percent >= m.excellent ? 5 : percent >= m.good ? 4 : percent >= m.pass ? 3 : 2;
}
export function bandOf(percent: number): number {
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  return Math.max(1, Math.min(5, Math.round((p / 100) * 4 * 2) / 2 + 1));
}
export function scaleOf(percent: number, scale: ScaleBand[]): string | null {
  return [...scale].sort((a, c) => c.minPercent - a.minPercent).find(x => percent >= x.minPercent)?.label || null;
}

const num1 = (n: number) => String(Math.round(n * 10) / 10).replace(".", ",");
/**
 * Итоги частей из баллов по дисциплинам. Считается при показе, а не
 * хранится: поменяли части в настройках — все работы, и сданные раньше,
 * сразу показываются по-новому.
 */
export function partResults(sections: SectionResult[], scoring: ExamSettings["scoring"]): PartResult[] {
  return (scoring.parts || []).map(p => {
    const own = sections.filter(x => p.sections.includes(x.id));
    const earned = own.reduce((n, x) => n + x.earned, 0), max = own.reduce((n, x) => n + x.max, 0);
    const percent = pct(earned, max);
    const value = !max ? "—"
      : p.kind === "points" ? `${num1(earned)} / ${num1(max)}`
      : p.kind === "mark5" ? String(markOf(percent, { enabled: true, pass: 50, good: 65, excellent: 85, ...p.marks }))
      : p.kind === "band" ? bandOf(percent).toFixed(1).replace(".", ",")
      : p.kind === "labels" ? scaleOf(percent, p.bands || []) || "—"
      : `${num1(percent)}%`;
    return { id: p.id, title: p.title, kind: p.kind, earned, max, percent, value };
  });
}

/** Готовые шкалы для «своих слов» — кнопками в настройках. */
export const BAND_PRESETS: { label: string; bands: ScaleBand[] }[] = [
  { label: "Слова", bands: [{ minPercent: 85, label: "Отлично" }, { minPercent: 65, label: "Молодец" }, { minPercent: 45, label: "Неплохо" }, { minPercent: 0, label: "Нужно подтянуть" }] },
  { label: "A–F", bands: [{ minPercent: 90, label: "A" }, { minPercent: 80, label: "B" }, { minPercent: 70, label: "C" }, { minPercent: 60, label: "D" }, { minPercent: 50, label: "E" }, { minPercent: 0, label: "F" }] },
  { label: "+ / −", bands: [{ minPercent: 50, label: "+" }, { minPercent: 0, label: "−" }] },
  { label: "1–9", bands: [9, 8, 7, 6, 5, 4, 3, 2].map((n, i) => ({ minPercent: 90 - i * 10, label: String(n) })).concat([{ minPercent: 0, label: "1" }]) },
  { label: "Зачёт", bands: [{ minPercent: 50, label: "Зачтено" }, { minPercent: 0, label: "Не зачтено" }] },
  // Уровень английского по тесту своего уровня: ниже 30% — на два шага ниже
  // уровня теста, 31–55% — на шаг ниже, 56–85% — уровень теста, выше 85% —
  // готов к следующему. Пороги — прежние, из вступительного теста.
  { label: "Англ.: тест Pre-Intermediate (8 кл.)", bands: [{ minPercent: 86, label: "Intermediate (B1)" }, { minPercent: 56, label: "Pre-Intermediate (A2+)" }, { minPercent: 31, label: "Elementary (A2)" }, { minPercent: 0, label: "Beginner (A1)" }] },
  { label: "Англ.: тест Intermediate (9 кл.)", bands: [{ minPercent: 86, label: "Upper-Intermediate (B2)" }, { minPercent: 56, label: "Intermediate (B1)" }, { minPercent: 31, label: "Pre-Intermediate (A2+)" }, { minPercent: 0, label: "Elementary (A2)" }] },
  { label: "Англ.: тест Upper-Intermediate (10–11 кл.)", bands: [{ minPercent: 86, label: "Advanced (C1)" }, { minPercent: 56, label: "Upper-Intermediate (B2)" }, { minPercent: 31, label: "Intermediate (B1)" }, { minPercent: 0, label: "Pre-Intermediate (A2+)" }] },
];

/**
 * Работа → результат. overrides — ручная оценка менеджера (баллы за вопрос);
 * она сильнее автоматической.
 */
export function gradeAttempt(
  sections: { id: string; title: string; questionIds: string[]; blocks?: { id: string; title: string; questionIds: string[] }[] }[],
  questions: Record<string, FrozenQuestion>,
  answers: Record<string, unknown>,
  settings: ExamSettings,
  overrides: Record<string, number> = {},
): ExamResult {
  const items: ResultItem[] = [];
  const secRes: SectionResult[] = [];
  const topics = new Map<string, { earned: number; max: number }>();
  // Часть с общим таймером состоит из блоков-дисциплин — считаем по блокам.
  const units = sections.flatMap(s => (s.blocks?.length ? s.blocks : [s]));
  for (const sec of units) {
    let e = 0, m = 0, c = 0;
    for (const qid of sec.questionIds) {
      const q = questions[qid]; if (!q) continue;
      const a = answerText(answers[qid]);
      const ok = a.trim() ? isAnswerCorrect(a, q.answer) : false;
      const auto = ok ? q.points : 0;
      const ov = overrides[qid];
      const earned = typeof ov === "number" && Number.isFinite(ov) ? Math.max(0, Math.min(q.points, ov)) : auto;
      items.push({ qid, sectionId: sec.id, topic: q.topic || "", type: q.type, difficulty: q.difficulty, points: q.points, auto, earned, correct: earned >= q.points, answer: a, overridden: typeof ov === "number" });
      e += earned; m += q.points; if (earned >= q.points) c++;
      const t = topics.get(q.topic || "—") || { earned: 0, max: 0 };
      t.earned += earned; t.max += q.points; topics.set(q.topic || "—", t);
    }
    secRes.push({ id: sec.id, title: sec.title, earned: e, max: m, percent: pct(e, m), correct: c, total: sec.questionIds.length });
  }
  const earned = secRes.reduce((x, r) => x + r.earned, 0);
  const max = secRes.reduce((x, r) => x + r.max, 0);
  const percent = pct(earned, max);
  return {
    earned, max, percent,
    correct: items.filter(i => i.correct).length, total: items.length,
    sections: secRes,
    topics: [...topics].map(([topic, t]) => ({ topic, ...t, percent: pct(t.earned, t.max) })).sort((a, c) => a.percent - c.percent),
    items,
    mark: markOf(percent, settings.scoring.marks),
    band: settings.scoring.band ? bandOf(percent) : null,
    scaleLabel: scaleOf(percent, settings.scoring.scale),
  };
}

// ── Работа ученика ─────────────────────────────────────────────────────

export interface AttemptSection {
  id: string; title: string; disciplineId: string; minutes: number; questionIds: string[];
  startedAt: number | null; deadline: number | null; finishedAt: number | null;
  /** Дисциплины части с общим таймером — для заголовков и баллов по предметам. */
  blocks?: { id: string; title: string; disciplineId: string; questionIds: string[] }[];
}
export type Decision = "accepted" | "reserve" | "rejected";
export const DECISION_LABEL: Record<Decision, string> = { accepted: "Принят", reserve: "Резерв", rejected: "Не принят" };

export interface ProctoringSummary {
  enabled: boolean;
  unavailable?: boolean;
  honestyIndex?: number | null;
  totalViolations?: number;
  bySeverity?: Record<string, number>;
  violations?: { type: string; severity: string; description: string; atMs: number }[];
  snapshotCount?: number;
  startedAt?: number | null;
  endedAt?: number | null;
}

export interface Attempt {
  id: string;
  tenantId: string;
  examId: string;
  examTitle: string;
  shortId: string;
  student: { name: string; phone: string; email: string; level: string; extra?: Record<string, string> };
  /** Ответы ученика перед вступительным тестом на вопросы анкеты кандидата: строки для показа. */
  intake?: { rows: { label: string; value: string }[] };
  status: "in_progress" | "finished" | "annulled";
  startedAt: number;
  finishedAt: number | null;
  current: number;
  sections: AttemptSection[];
  answers: Record<string, string>;
  result: ExamResult | null;
  review: { status: "none" | "done"; overrides: Record<string, number>; notes: Record<string, string>; by?: string; at?: number };
  proctoring: ProctoringSummary;
  published: boolean;
  publishedAt?: number | null;
  /** Запланированная публикация (мс); снимается, когда результаты опубликованы. */
  publishAt?: number | null;
  decision?: { value: Decision; comment: string; by: string; at: number } | null;
  group?: string | null;
  retakeAllowed?: boolean;
  superseded?: boolean;
  hasPhoto?: boolean;
  meta?: { ip: string; userAgent: string };
  /** Вошёл по направлению: карточка поступающего и её номер. */
  applicantId?: string;
  refNo?: number | null;
  /** Таймер стоит: обрыв связи, пауза проктора или экстренная остановка. */
  pause?: AttemptPause | null;
  /** Обрывы связи за работу: сколько раз и сколько всего, мс. */
  drops?: number;
  lostMs?: number;
}

/** Список работ без тяжёлых полей — для таблиц. */
export type AttemptRow = Omit<Attempt, "answers" | "result"> & {
  result: Omit<ExamResult, "items"> | null;
  answered: number; questionCount: number;
  /** Работа поступающего: решение и публикация — в его карточке (анкета кандидата). */
  card?: AttemptCard | null;
};
/** Что карточка поступающего говорит о работе: решение анкеты кандидата и публикация. */
export interface AttemptCard { decision: string | null; decisionLabel: string; decisionFinal: boolean; published: boolean; publishAt: number | null }

// ── Аналитика ───────────────────────────────────────────────────────────

export interface QuestionStat { qid: string; sectionId: string; topic: string; asked: number; correct: number; percent: number; wrong: { answer: string; count: number }[] }
export interface ExamAnalytics {
  finished: number;
  inProgress: number;
  avgPercent: number;
  medianPercent: number;
  passRate: number | null;
  qualityRate: number | null;
  histogram: { from: number; to: number; count: number }[];
  marks: { mark: number; count: number }[];
  sections: { id: string; title: string; avgPercent: number }[];
  levels: { level: string; count: number; avgPercent: number }[];
  topics: { topic: string; avgPercent: number; asked: number }[];
  questions: QuestionStat[];
  scale: { label: string; count: number }[];
  groups: { group: string; count: number }[];
  decisions: { decision: string; count: number }[];
  honesty: { avg: number | null; flagged: number; noCamera: number };
  top: { id: string; name: string; percent: number }[];
  risk: { id: string; name: string; percent: number; reason: string }[];
}

export function examAnalytics(attempts: Attempt[], settings: ExamSettings, sectionTitles: Record<string, string>): ExamAnalytics {
  const done = attempts.filter(a => a.status === "finished" && a.result && !a.superseded);
  const ps = done.map(a => a.result!.percent).sort((a, c) => a - c);
  const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((x, y) => x + y, 0) / xs.length) * 10) / 10 : 0);
  const marks = settings.scoring.marks;
  const hist = Array.from({ length: 10 }, (_, i) => ({ from: i * 10, to: i === 9 ? 100 : i * 10 + 9.9, count: 0 }));
  for (const p of ps) hist[Math.min(9, Math.floor(p / 10))].count++;
  const count = <K extends string>(xs: K[]) => { const m = new Map<K, number>(); for (const x of xs) m.set(x, (m.get(x) || 0) + 1); return m; };

  const secAgg = new Map<string, number[]>();
  const topicAgg = new Map<string, { e: number; m: number; n: number }>();
  const qAgg = new Map<string, QuestionStat & { wrongMap: Map<string, number> }>();
  for (const a of done) {
    for (const sr of a.result!.sections) secAgg.set(sr.id, [...(secAgg.get(sr.id) || []), sr.percent]);
    for (const it of a.result!.items) {
      const t = topicAgg.get(it.topic || "—") || { e: 0, m: 0, n: 0 };
      t.e += it.earned; t.m += it.points; t.n++; topicAgg.set(it.topic || "—", t);
      const q = qAgg.get(it.qid) || { qid: it.qid, sectionId: it.sectionId, topic: it.topic, asked: 0, correct: 0, percent: 0, wrong: [], wrongMap: new Map() };
      q.asked++; if (it.correct) q.correct++;
      else { const k = it.answer.trim() || "(нет ответа)"; q.wrongMap.set(k, (q.wrongMap.get(k) || 0) + 1); }
      qAgg.set(it.qid, q);
    }
  }
  const lv = new Map<string, number[]>();
  for (const a of done) { const l = a.student.level || "—"; lv.set(l, [...(lv.get(l) || []), a.result!.percent]); }
  const honest = done.map(a => a.proctoring?.honestyIndex).filter((x): x is number => typeof x === "number");

  return {
    finished: done.length,
    inProgress: attempts.filter(a => a.status === "in_progress").length,
    avgPercent: avg(ps),
    medianPercent: ps.length ? ps[Math.floor(ps.length / 2)] : 0,
    passRate: marks.enabled && done.length ? Math.round(done.filter(a => (a.result!.mark || 0) >= 3).length / done.length * 1000) / 10 : null,
    qualityRate: marks.enabled && done.length ? Math.round(done.filter(a => (a.result!.mark || 0) >= 4).length / done.length * 1000) / 10 : null,
    histogram: hist,
    marks: marks.enabled ? [5, 4, 3, 2].map(m => ({ mark: m, count: done.filter(a => a.result!.mark === m).length })) : [],
    sections: [...secAgg].map(([id, xs]) => ({ id, title: sectionTitles[id] || id, avgPercent: avg(xs) })),
    levels: [...lv].map(([level, xs]) => ({ level, count: xs.length, avgPercent: avg(xs) })).sort((a, c) => a.level.localeCompare(c.level, "ru", { numeric: true })),
    topics: [...topicAgg].map(([topic, t]) => ({ topic, avgPercent: pct(t.e, t.m), asked: t.n })).sort((a, c) => a.avgPercent - c.avgPercent),
    questions: [...qAgg.values()].map(({ wrongMap, ...q }) => ({ ...q, percent: pct(q.correct, q.asked), wrong: [...wrongMap].map(([answer, c]) => ({ answer, count: c })).sort((a, c) => c.count - a.count).slice(0, 3) }))
      .sort((a, c) => a.percent - c.percent),
    scale: [...count(done.map(a => a.result!.scaleLabel || "—"))].map(([label, c]) => ({ label, count: c })),
    groups: [...count(done.map(a => a.group || "не распределён"))].map(([group, c]) => ({ group, count: c })),
    decisions: [...count(done.map(a => (a.decision ? DECISION_LABEL[a.decision.value] : "без решения")))].map(([decision, c]) => ({ decision, count: c })),
    honesty: {
      avg: honest.length ? Math.round(avg(honest)) : null,
      flagged: done.filter(a => (a.proctoring?.bySeverity?.HIGH || 0) > 0 || (typeof a.proctoring?.honestyIndex === "number" && a.proctoring.honestyIndex < 60)).length,
      noCamera: done.filter(a => a.proctoring?.enabled && a.proctoring?.unavailable).length,
    },
    top: [...done].sort((a, c) => c.result!.percent - a.result!.percent).slice(0, 10).map(a => ({ id: a.id, name: a.student.name, percent: a.result!.percent })),
    risk: done.filter(a => a.result!.percent < (marks.enabled ? marks.pass : 40) || (a.proctoring?.bySeverity?.HIGH || 0) > 0)
      .sort((a, c) => a.result!.percent - c.result!.percent).slice(0, 20)
      .map(a => ({ id: a.id, name: a.student.name, percent: a.result!.percent, reason: (a.proctoring?.bySeverity?.HIGH || 0) > 0 ? "грубые нарушения прокторинга" : "низкий результат" })),
  };
}
