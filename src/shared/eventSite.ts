/**
 * Сайт мероприятия: что организация правит в кабинете и что видит гость.
 *
 * Хранится в tenants/{t}/site/main (пишет только сервер). Страница сайта —
 * public/index.html: в ней лежат те же значения, что были на момент сборки,
 * а поверх них подставляется ответ /api/event-site/public.
 */
export interface SiteProgramItem { title: string; text: string }
export interface SiteSpeaker { id: string; name: string; role: string; photo: string; /** О спикере — на его странице; пустая строка — новый абзац. */ about: string }
export interface SitePartner { id: string; name: string; logo: string; url: string }
export interface SiteFaq { q: string; a: string }
export interface SiteSignup {
  /** Форма «Будем на связи» принимает контакты. */
  on: boolean;
  /** Кто отвечает за данные — в политике. */
  operator: string;
  email: string;
  /** Где хранятся контакты: «сервис, страна». Пусто — форма не принимает контакты. */
  place: string;
}
export interface EventSite {
  /** ГГГГ-ММ-ДД */
  date: string;
  /** ЧЧ:ММ */
  time: string;
  venue: string;
  address: string;
  tagline: string;
  price: number;
  ticketUrl: string;
  ticketNote: string;
  /** Имя в Instagram без @. */
  instagram: string;
  program: SiteProgramItem[];
  speakersNote: string;
  speakers: SiteSpeaker[];
  trustTitle: string;
  trustText: string;
  partnersNote: string;
  partners: SitePartner[];
  faq: SiteFaq[];
  signup: SiteSignup;
}

export const EMPTY_EVENT_SITE: EventSite = {
  date: "", time: "", venue: "", address: "", tagline: "", price: 0, ticketUrl: "", ticketNote: "", instagram: "",
  program: [], speakersNote: "", speakers: [], trustTitle: "", trustText: "", partnersNote: "", partners: [], faq: [],
  signup: { on: false, operator: "", email: "", place: "" },
};

/** Подстановки в текстах сайта: дата меняется в одном месте. */
export const SITE_VARS = ["дата", "дата_полностью", "день_недели", "время", "место", "адрес", "цена"] as const;

const line = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/ {2,}/g, " ").trim().slice(0, max);
/** Текст с абзацами: переносы строк остаются. */
const para = (v: unknown, max: number) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
const https = (v: unknown) => { const s = line(v, 500); return /^https:\/\/[^\s"'<>\\]+$/.test(s) ? s : ""; };
/** Картинка: https, файл из хранилища писем или файл самого сайта. */
const img = (v: unknown) => {
  const s = line(v, 500);
  return /^\/(api\/email-templates\/img|forum)\/[A-Za-z0-9_\/.-]+$/.test(s) && !s.includes("..") ? s : https(s);
};
const list = <T>(v: unknown, max: number, fn: (x: Record<string, unknown>, i: number) => T | null): T[] =>
  (Array.isArray(v) ? v : []).slice(0, max).map((x, i) => fn((x && typeof x === "object" ? x : {}) as Record<string, unknown>, i)).filter(x => x !== null) as T[];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const id = (v: unknown, i: number) => (/^[A-Za-z0-9_-]{1,40}$/.test(String(v ?? "")) ? String(v) : `n${i}`);

export function sanitizeEventSite(raw: unknown): EventSite {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (r.signup && typeof r.signup === "object" ? r.signup : {}) as Record<string, unknown>;
  const date = String(r.date ?? "");
  const email = line(s.email, 120);
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) ? date : "",
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(r.time ?? "")) ? String(r.time) : "",
    venue: line(r.venue, 120), address: line(r.address, 160), tagline: line(r.tagline, 160),
    price: Math.max(0, Math.min(1_000_000, Math.round(Number(r.price) || 0))),
    ticketUrl: https(r.ticketUrl), ticketNote: line(r.ticketNote, 200),
    instagram: line(r.instagram, 60).replace(/^@/, "").replace(/[^A-Za-z0-9._]/g, ""),
    program: list(r.program, 12, x => { const title = line(x.title, 80); return title ? { title, text: line(x.text, 400) } : null; }),
    speakersNote: line(r.speakersNote, 240),
    speakers: list(r.speakers, 40, (x, i) => { const name = line(x.name, 80); return name ? { id: id(x.id, i), name, role: line(x.role, 160), photo: img(x.photo), about: para(x.about, 1500) } : null; }),
    trustTitle: line(r.trustTitle, 80), trustText: line(r.trustText, 400), partnersNote: line(r.partnersNote, 240),
    partners: list(r.partners, 40, (x, i) => { const name = line(x.name, 80); const logo = img(x.logo); return name && logo ? { id: id(x.id, i), name, logo, url: https(x.url) } : null; }),
    faq: list(r.faq, 30, x => { const q = line(x.q, 160); return q ? { q, a: line(x.a, 800) } : null; }),
    signup: { on: s.on === true, operator: line(s.operator, 200), email: EMAIL.test(email) ? email : "", place: line(s.place, 160) },
  };
}

const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const DAYS = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];

/** «16 января», «16 января 2027 года», «суббота» — из даты ГГГГ-ММ-ДД. */
export function dateWords(date: string): { day: string; full: string; weekday: string } {
  const m = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { day: "", full: "", weekday: "" };
  const day = `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] || ""}`;
  return { day, full: `${day} ${m[1]} года`, weekday: DAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()] };
}

export const siteVars = (s: EventSite): Record<string, string> => {
  const d = dateWords(s.date);
  return { дата: d.day, дата_полностью: d.full, день_недели: d.weekday, время: s.time, место: s.venue, адрес: s.address, цена: String(s.price) };
};

export interface PublicEventSite extends Omit<EventSite, "signup"> {
  day: string; full: string; weekday: string;
  signup: SiteSignup;
}

/** Готов ли приём контактов: без адреса для обращений и места хранения согласие не взять. */
export const signupReady = (s: SiteSignup): boolean => s.on && !!s.operator && !!s.email && !!s.place;

/** То, что уходит на сайт: подстановки уже раскрыты. */
export function publicEventSite(s: EventSite): PublicEventSite {
  const vars = siteVars(s);
  const f = (t: string) => t.replace(/\{\{\s*([^{}]{1,30}?)\s*\}\}/g, (_, k: string) => vars[k] ?? "");
  const d = dateWords(s.date);
  return {
    ...s, ...d,
    tagline: f(s.tagline), ticketNote: f(s.ticketNote), speakersNote: f(s.speakersNote), trustTitle: f(s.trustTitle), trustText: f(s.trustText), partnersNote: f(s.partnersNote),
    program: s.program.map(p => ({ title: f(p.title), text: f(p.text) })),
    faq: s.faq.map(x => ({ q: f(x.q), a: f(x.a) })),
    signup: { ...s.signup, on: signupReady(s.signup) },
  };
}

// ── Обращения с сайта: «помогите с билетом» ─────────────────────────────

export const HELP_REASONS: Record<string, string> = { price: "Дорого", alone: "Не с кем идти", think: "Ещё думает", pay: "Не прошла оплата" };
export type HelpStatus = "new" | "work" | "done";
export const HELP_STATUSES: { id: HelpStatus; label: string }[] = [{ id: "new", label: "Новые" }, { id: "work", label: "В работе" }, { id: "done", label: "Готово" }];
/** Сколько дней хранится обращение после мероприятия и контакт после отписки — так обещано в политике сайта. */
export const KEEP_DAYS = 30;
