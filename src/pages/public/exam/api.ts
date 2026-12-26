import { BEAT_MS, type AttemptPause, type ExamSecurity } from "../../../shared/examSecurity";
import type { QTemplate } from "../../../shared/questionnaires";
import type { OfflineProof } from "./bridge";
import { syncClock } from "./clock";

export type Info = {
  org: { id?: string; name: string; logoUrl: string | null; markUrl: string | null; consentText?: string };
  exam: {
    title: string; description: string; open: boolean; status: string; opensAt: number | null; closesAt: number | null; needPin: boolean;
    /** Вступительный экзамен: вопросы из анкеты кандидата, которых ещё нет в карточке. */
    intake?: QTemplate | null;
    registration: { phone: boolean; email: boolean; level: boolean; levelLabel: string; photo: boolean; extra?: { id: string; label: string; kind: "text" | "date" | "phone"; required: boolean }[] };
    proctoring: { enabled: boolean; detectors: Record<string, boolean>; tabSwitch: boolean };
    sections: { title: string; minutes: number }[];
    resultsMode: "never" | "after_publish" | "immediately";
    /** paged — по одному вопросу на экран, list — лентой. */
    layout?: "paged" | "list";
    security: ExamSecurity;
  };
  inApp: boolean;
  serverNow: number;
};
export type SectionState = { id: string; title: string; deadline: number; questions: any[]; answers: Record<string, string>; blocks?: { title: string; first: string }[] };
export type State = {
  waitingStart?: boolean;
  shortId: string; status: "in_progress" | "finished" | "annulled"; student: { name: string }; current: number;
  sections: { id: string; title: string; minutes: number; count: number; finished: boolean }[];
  section: SectionState | null;
  result: any; pause: { reason: AttemptPause["reason"]; hold: boolean; leftMs: number } | null; serverNow: number;
};
export type Command = { id: string; kind: "message" | "restart"; text?: string; at: number; by: string };
export type StateReply = { state: State; taken: boolean; signal: string; offline: OfflineProof; cmd?: Command | null };
export type BeatReply = { status: State["status"]; taken?: boolean; sectionId?: string | null; deadline?: number | null; pause?: { reason: string; hold: boolean } | null; cmd?: Command | null; serverNow: number };

/** Отказ сервера: code — что делать странице (moved, annulled, taken, paused, app_required), offline — ответа не было вовсе. */
export class ExamError extends Error {
  constructor(message: string, readonly o: { code?: string; reset?: boolean; status?: number; offline?: boolean } = {}) { super(message); }
}
export const NO_LINK = "Нет связи с интернетом. Проверьте подключение и повторите.";

export async function call<T = any>(url: string, body?: object, timeoutMs = 20_000): Promise<T> {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let r: Response; let j: any;
  try {
    r = await fetch(url, { ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}), signal: ctl.signal, cache: "no-store" });
    j = await r.json().catch(() => null);
  } catch { throw new ExamError(NO_LINK, { offline: true }); }
  finally { clearTimeout(timer); }
  // Не JSON — ответил не наш сервер (страница входа в Wi-Fi, шлюз): это тоже «нет связи».
  if (!j) throw new ExamError(NO_LINK, { offline: true, status: r.status });
  if (!r.ok || j.success === false) throw new ExamError(j.error || `Ошибка ${r.status}`, { code: j.code, reset: j.reset, status: r.status, offline: r.status >= 502 });
  syncClock(j.serverNow ?? j.state?.serverNow);
  return j as T;
}
export const examUrl = (code: string, path = "") => `/api/exam-public/${code}${path}`;
export const beatTimeout = BEAT_MS - 1000;

// ── Память браузера ─────────────────────────────────────────────────────
export const readJson = <T,>(key: string, def: T): T => { try { return (JSON.parse(localStorage.getItem(key) || "null") as T) ?? def; } catch { return def; } };
export const writeJson = (key: string, v: unknown) => { try { if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(v)); } catch { /* хранилище недоступно */ } };
const randomId = (n = 12) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, "0")).join("");

/** Метка устройства — лимит неверных PIN считается по ней, а не по всему залу. */
export function deviceId(): string {
  try { let d = localStorage.getItem("exam_device"); if (!d) { d = randomId(); localStorage.setItem("exam_device", d); } return d; } catch { return ""; }
}
/**
 * Окно, в котором открыта работа. Перезагрузка сохраняет метку; копия
 * вкладки получает новую — иначе два окна выглядели бы как одно.
 */
export const instance = (() => {
  const KEY = "exam_instance"; let id = "";
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) || "null") as { id: string; closed: boolean } | null;
    id = s?.closed ? s.id : randomId();
    const put = (closed: boolean) => sessionStorage.setItem(KEY, JSON.stringify({ id, closed }));
    put(false);
    window.addEventListener("pagehide", () => put(true));
    window.addEventListener("pageshow", () => put(false));
  } catch { id ||= randomId(); }
  return id;
})();

/** Файл работы для проктора: подписан токеном работы, исправить ответы в нём нельзя. */
export async function workFile(o: { token: string; shortId: string; code: string; answers: Record<string, string> }): Promise<string> {
  const payload = JSON.stringify({ shortId: o.shortId, code: o.code, at: Date.now(), answers: o.answers });
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(o.token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload))), b => b.toString(16).padStart(2, "0")).join("");
  return JSON.stringify({ payload, sig });
}
export function download(name: string, text: string) {
  const a = document.createElement("a"); const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
