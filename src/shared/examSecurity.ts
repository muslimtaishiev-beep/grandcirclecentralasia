/**
 * Экзамены: ограничения на время теста, пауза при обрыве связи, события
 * сеанса и вывод «внимание». Один модуль для сервера, сайта и приложения.
 *
 * Внимание — подсказка проктору со списком причин. На балл оно не влияет,
 * работа сама не аннулируется.
 */

// ── Настройки экзамена ──────────────────────────────────────────────────

export type SecurityPreset = "normal" | "strict" | "custom";

export interface ExamSecurity {
  preset: SecurityPreset;
  /** any — браузер или приложение; app — только приложение (сервер проверяет подпись). */
  where: "any" | "app";
  /** Полный экран: выход записывается, вопросы скрыты до возврата. */
  fullscreen: boolean;
  /** Копирование, вставка, печать, поиск, правая кнопка. */
  clipboard: boolean;
  /** Приложение: закрывать посторонние программы. */
  closeApps: boolean;
  /** Программы, которые закрывать не нужно (часть названия). */
  allowApps: string[];
  /** Приложение: окно не попадает в снимки и записи экрана. */
  capture: boolean;
  /** Приложение: со вторым монитором тест не начинается. */
  singleDisplay: boolean;
  /** Приложение: удалённый доступ и виртуальная машина. */
  remote: boolean;
  /** Обрыв связи. */
  link: {
    /** Останавливать таймер. */
    pause: boolean;
    /** Сколько обрывов и минут тест продолжается сам; дальше — разрешение проктора. */
    maxDrops: number; maxMinutes: number;
    /** Сколько ждать возвращения, прежде чем сдать работу с сохранёнными ответами. */
    waitMinutes: number;
  };
}

const LINK = { pause: true, maxDrops: 3, maxMinutes: 15, waitMinutes: 120 };
export const NORMAL_SECURITY: ExamSecurity = {
  preset: "normal", where: "any", fullscreen: true, clipboard: true, closeApps: true, allowApps: [], capture: true, singleDisplay: false, remote: true, link: LINK,
};
export const STRICT_SECURITY: ExamSecurity = { ...NORMAL_SECURITY, preset: "strict", where: "app", singleDisplay: true };
/** Экзамены, сохранённые до появления настройки: ограничений нет, при обрыве связи таймер останавливается. */
export const LEGACY_SECURITY: ExamSecurity = {
  preset: "custom", where: "any", fullscreen: false, clipboard: false, closeApps: false, allowApps: [], capture: true, singleDisplay: false, remote: false, link: LINK,
};
export const SECURITY_PRESETS: { id: SecurityPreset; label: string; value: ExamSecurity }[] = [
  { id: "normal", label: "Обычный", value: NORMAL_SECURITY },
  { id: "strict", label: "Строгий", value: STRICT_SECURITY },
];

const int = (v: unknown, min: number, max: number, def: number) => {
  const n = Math.round(Number(v)); return v !== null && v !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const bool = (v: unknown, def: boolean) => (typeof v === "boolean" ? v : def);

export function sanitizeSecurity(raw: any): ExamSecurity {
  if (!raw || typeof raw !== "object") return { ...LEGACY_SECURITY, link: { ...LINK } };
  const d = NORMAL_SECURITY;
  const s: ExamSecurity = {
    preset: ["normal", "strict", "custom"].includes(raw.preset) ? raw.preset : "custom",
    where: raw.where === "app" ? "app" : "any",
    fullscreen: bool(raw.fullscreen, d.fullscreen), clipboard: bool(raw.clipboard, d.clipboard),
    closeApps: bool(raw.closeApps, d.closeApps),
    allowApps: [...new Set<string>((Array.isArray(raw.allowApps) ? raw.allowApps : []).map((x: unknown) => String(x ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60)).filter((x: string) => x.length >= 2))].slice(0, 30),
    capture: bool(raw.capture, d.capture), singleDisplay: bool(raw.singleDisplay, d.singleDisplay), remote: bool(raw.remote, d.remote),
    link: {
      pause: bool(raw.link?.pause, true),
      maxDrops: int(raw.link?.maxDrops, 0, 50, LINK.maxDrops), maxMinutes: int(raw.link?.maxMinutes, 0, 240, LINK.maxMinutes),
      waitMinutes: int(raw.link?.waitMinutes, 5, 1440, LINK.waitMinutes),
    },
  };
  // Уровень назван готовым, но что-то поменяли — это уже «Свой».
  const base = SECURITY_PRESETS.find(p => p.id === s.preset)?.value;
  if (base && JSON.stringify(strip(s)) !== JSON.stringify(strip(base))) s.preset = "custom";
  return s;
}
/** Список разрешённых программ и сроки ожидания не делают уровень «своим». */
const strip = ({ preset: _p, allowApps: _a, link: _l, ...rest }: ExamSecurity) => rest;

export const securityOf = (settings: { security?: unknown } | null | undefined): ExamSecurity => sanitizeSecurity(settings?.security);

// ── Связь и пауза ───────────────────────────────────────────────────────

/** Как часто программа ученика подаёт сигнал. */
export const BEAT_MS = 10_000;
/** Нет сигнала дольше — связи нет, таймер останавливается с последнего сигнала. */
export const LOST_MS = 25_000;
/** Пауза, которую поставил проктор, не держит работу вечно. */
export const PROCTOR_WAIT_MS = 24 * 3600_000;

export type PauseReason = "link" | "proctor" | "emergency";
export interface AttemptPause { at: number; reason: PauseReason; by?: string; /** Продолжить может только проктор. */ hold?: boolean }

/**
 * Что делать с перерывом в сигнале: сколько времени вернуть и нужен ли
 * проктор. drops / lostMs — накопленные за работу обрывы.
 */
export function linkGap(o: { lastSeen: number; now: number; deadline: number; drops: number; lostMs: number; link: ExamSecurity["link"] }):
  { lost: false } | { lost: true; gap: number; hold: boolean; drops: number; lostMs: number } {
  const gap = o.now - o.lastSeen;
  // Сигнал пропал уже после конца времени — возвращать нечего.
  if (!o.link.pause || gap <= LOST_MS || o.lastSeen >= o.deadline) return { lost: false };
  const drops = o.drops + 1, lostMs = o.lostMs + gap;
  return { lost: true, gap, drops, lostMs, hold: drops > o.link.maxDrops || lostMs > o.link.maxMinutes * 60_000 };
}

// ── События сеанса ──────────────────────────────────────────────────────

export type Severity = "INFO" | "LOW" | "MEDIUM" | "HIGH";
export interface SessionEvent {
  /** Тип из EVENT_LABEL. */
  t: string;
  s: Severity;
  at: number;
  /** Подробность: название программы, клавиша. */
  d?: string;
  /** Сколько длилось, мс. */
  ms?: number;
  /** Вопрос, который был на экране. */
  q?: string;
}

export const EVENT_LABEL: Record<string, string> = {
  BLUR: "Ушёл из окна теста", HIDDEN: "Скрыл страницу теста", FULLSCREEN_EXIT: "Вышел из полного экрана",
  KEY_BLOCKED: "Запрещённое сочетание клавиш", CLIPBOARD: "Попытка копировать или вставить", BURST: "Текст появился разом, без набора",
  APPS_CLOSED: "Перед тестом закрыты программы", APP_OPENED: "Открылась посторонняя программа", APP_STUCK: "Программа не закрылась",
  DISPLAY: "Подключён второй монитор", REMOTE: "Признаки удалённого доступа", VM: "Виртуальная машина", SECURE_SCREEN: "Системный экран Windows",
  SLEEP: "Компьютер засыпал", LINK_LOST: "Не было связи", RELOAD: "Экран перезапущен", CRASH: "Программа зависла и перезапустилась",
  OTHER_WINDOW: "Работа открыта в другом окне", TAKEOVER: "Продолжил в другом окне", LATE_ANSWER: "Ответ пришёл во время паузы", FILE: "Ответы загружены из файла",
  CALL: "Зовёт проктора", PAUSE: "Пауза", RESUME: "Продолжено", MESSAGE: "Сообщение проктора", RESTART: "Перезапуск по команде проктора",
  TRANSFER: "Перенос на другой компьютер", EMERGENCY: "Экстренная остановка", BAD_PIN: "Неверный экстренный код", UNLOCK: "Блокировка снята", BEGIN: "Начал тест", SECTION: "Сдал раздел",
  GAZE_LEFT: "Взгляд в сторону", GAZE_RIGHT: "Взгляд в сторону", EXTRA_FACE: "Второй человек в кадре", FACE_LOST: "Лица нет в кадре", HAND_BELOW: "Руки вне кадра",
  SWIPE: "Жесты руками", PHONE_DETECTED: "Телефон в кадре", BOOK_DETECTED: "Книга или конспект в кадре", SPEECH_CHEAT_DETECTED: "Посторонний разговор",
  GESTURE_SIGNAL_DETECTED: "Сигнал пальцами", CAMERA_OFF: "Камера отключена", PASTE_DETECTED: "Вставка текста", TAB_SWITCH: "Ушёл со страницы",
};
const SEVERITIES: Severity[] = ["INFO", "LOW", "MEDIUM", "HIGH"];
/** Важность задаёт сервер: ученик не может прислать «второй монитор» как мелочь. */
const FIXED: Record<string, Severity> = {
  FULLSCREEN_EXIT: "MEDIUM", KEY_BLOCKED: "LOW", CLIPBOARD: "LOW", BURST: "MEDIUM", APPS_CLOSED: "INFO", APP_OPENED: "MEDIUM", APP_STUCK: "MEDIUM",
  DISPLAY: "HIGH", REMOTE: "HIGH", VM: "HIGH", SECURE_SCREEN: "MEDIUM", SLEEP: "LOW", LINK_LOST: "LOW", RELOAD: "INFO", CRASH: "INFO", OTHER_WINDOW: "MEDIUM", TAKEOVER: "LOW",
  CALL: "INFO", BEGIN: "INFO", SECTION: "INFO",
};
/** Уход из окна: коротко — среднее, дольше 10 секунд — серьёзное. */
export function severityOf(t: string, claimed: unknown, ms = 0): Severity {
  if (t === "BLUR" || t === "HIDDEN") return ms >= 10_000 ? "HIGH" : ms >= 2_000 ? "MEDIUM" : "LOW";
  return FIXED[t] || (SEVERITIES.includes(claimed as Severity) ? (claimed as Severity) : "LOW");
}
/** Что вправе прислать программа ученика; остальное пишет сервер. */
const CLIENT_EVENTS = new Set([
  "BLUR", "HIDDEN", "FULLSCREEN_EXIT", "KEY_BLOCKED", "CLIPBOARD", "BURST", "APPS_CLOSED", "APP_OPENED", "APP_STUCK", "DISPLAY", "REMOTE", "VM", "SECURE_SCREEN", "SLEEP", "RELOAD", "CRASH", "CALL",
  "GAZE_LEFT", "GAZE_RIGHT", "EXTRA_FACE", "FACE_LOST", "HAND_BELOW", "SWIPE", "PHONE_DETECTED", "BOOK_DETECTED", "SPEECH_CHEAT_DETECTED", "GESTURE_SIGNAL_DETECTED", "CAMERA_OFF", "PASTE_DETECTED",
]);
const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

/** События от ученика → проверенные. Время — по часам сервера: присылается «сколько назад». */
export function sanitizeEvents(raw: unknown, now: number, max = 40): SessionEvent[] {
  return (Array.isArray(raw) ? raw : []).slice(-max).flatMap((e: any) => {
    const t = clean(e?.t, 40);
    if (!CLIENT_EVENTS.has(t)) return [];
    const ago = Math.min(12 * 3600_000, Math.max(0, Number(e?.ago) || 0));
    const ms = Math.min(12 * 3600_000, Math.max(0, Math.round(Number(e?.ms) || 0)));
    const d = clean(e?.d, 160), q = clean(e?.q, 20);
    return [{ t, s: severityOf(t, e?.s, ms), at: Math.round(now - ago), ...(d ? { d } : {}), ...(ms ? { ms } : {}), ...(q ? { q } : {}) }];
  });
}

export type Counts = { HIGH: number; MEDIUM: number; LOW: number };
export const zeroCounts = (): Counts => ({ HIGH: 0, MEDIUM: 0, LOW: 0 });
export function countEvents(events: Pick<SessionEvent, "s">[], base?: Partial<Counts>): Counts {
  const c = { ...zeroCounts(), ...(base || {}) };
  for (const e of events) if (e.s !== "INFO") c[e.s]++;
  return c;
}

// ── Уведомления проктору ────────────────────────────────────────────────

/** От какой важности уведомлять: только серьёзные, средние и выше, все, выключено. */
export type AlertLevel = "HIGH" | "MEDIUM" | "LOW" | "OFF";
export const ALERT_LEVELS: { id: AlertLevel; label: string }[] = [
  { id: "HIGH", label: "Только серьёзные" }, { id: "MEDIUM", label: "Средние и серьёзные" }, { id: "LOW", label: "Все" }, { id: "OFF", label: "Выключены" },
];
const RANK: Record<Severity, number> = { INFO: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };
export const alertWanted = (level: AlertLevel, s: Severity) => level !== "OFF" && RANK[s] >= RANK[level];
export const topSeverity = (events: Pick<SessionEvent, "s">[]): Severity => events.reduce<Severity>((m, e) => (RANK[e.s] > RANK[m] ? e.s : m), "INFO");
export const sanitizeAlertLevel = (v: unknown): AlertLevel => (ALERT_LEVELS.some(x => x.id === v) ? (v as AlertLevel) : "HIGH");

// ── Внимание ────────────────────────────────────────────────────────────

export type AttentionLevel = "low" | "medium" | "high";
export const ATTENTION_LABEL: Record<AttentionLevel, string> = { low: "Низкое", medium: "Среднее", high: "Высокое" };
export interface AttentionReason { text: string; weight: number; /** Момент в ленте. */ at?: number; q?: string }
export interface Attention { level: AttentionLevel; reasons: AttentionReason[] }

export const attentionLevel = (weight: number): AttentionLevel => (weight >= 6 ? "high" : weight >= 3 ? "medium" : "low");
/** Пока тест идёт — по одним счётчикам. */
export const attentionByCounts = (c: Counts): AttentionLevel => attentionLevel(c.HIGH * 3 + Math.min(5, c.MEDIUM));

const times = (n: number) => { const a = n % 10, b = n % 100; return a >= 2 && a <= 4 && (b < 12 || b > 14) ? "раза" : "раз"; };
/** Причины из ленты событий: одинаковые события — одной строкой. */
export function eventReasons(events: SessionEvent[]): AttentionReason[] {
  const by = new Map<string, SessionEvent[]>();
  for (const e of events) if (e.s === "HIGH" || e.s === "MEDIUM") { const k = EVENT_LABEL[e.t] || e.t; by.set(k, [...(by.get(k) || []), e]); }
  return [...by].map(([label, list]) => {
    const high = list.filter(e => e.s === "HIGH").length, medium = list.length - high;
    const ms = list.reduce((n, e) => n + (e.ms || 0), 0);
    return {
      text: `${label}: ${list.length} ${times(list.length)}${ms >= 1000 ? `, всего ${durationText(ms)}` : ""}`,
      weight: Math.min(6, high * 3) + Math.min(3, medium), at: list[0].at, q: list[0].q,
    };
  }).sort((a, b) => b.weight - a.weight);
}
export function attentionOf(reasons: AttentionReason[]): Attention {
  const sorted = [...reasons].sort((a, b) => b.weight - a.weight);
  return { level: attentionLevel(sorted.reduce((n, r) => n + r.weight, 0)), reasons: sorted };
}

export function durationText(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} мин${s % 60 ? ` ${s % 60} с` : ""}` : `${Math.floor(m / 60)} ч ${m % 60} мин`;
}

// ── Коды ────────────────────────────────────────────────────────────────

export const CODE_ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** «abc-defg» → «ABCDEFG»; похожие по виду русские буквы понимаем как латинские. */
export function normalizeCode(v: unknown): string {
  const RU: Record<string, string> = { А: "A", В: "B", С: "C", Е: "E", Н: "H", К: "K", М: "M", Р: "P", Т: "T", Х: "X", У: "Y" };
  return String(v ?? "").toUpperCase().replace(/[АВСЕНКМРТХУ]/g, c => RU[c]).replace(/[^A-Z0-9]/g, "").slice(0, 12);
}
/** Код теста — 7 знаков (ABC-DEFG), код переноса — 8 (ABCD-EFGH). */
export const formatCode = (c: string) => (c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c.length > 3 ? `${c.slice(0, 3)}-${c.slice(3)}` : c);
export const TRANSFER_LEN = 8;
