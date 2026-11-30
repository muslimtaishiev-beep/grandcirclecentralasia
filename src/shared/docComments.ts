/**
 * Комментарии к документам — одни на всё: файлы «Документов школы»
 * (Word, Excel, PDF…) и документы раздела «Документы».
 *
 * Комментарий не меняет текст документа: он держится за цитату
 * (с кусочками текста до и после) или за ячейку таблицы. Поэтому оставить
 * его может и тот, кто только читает, и одновременно с чужой правкой.
 */

export type CommentType = "fix" | "great" | "note";

export const COMMENT_TYPES: Record<CommentType, { label: string; tone: string; mark: string }> = {
  fix: { label: "Исправить", tone: "#d97706", mark: "rgba(245, 158, 11, 0.28)" },
  great: { label: "Отлично", tone: "#059669", mark: "rgba(16, 185, 129, 0.24)" },
  note: { label: "Комментарий", tone: "#4f46e5", mark: "rgba(99, 102, 241, 0.2)" },
};

/** Якорь: фрагмент текста, ячейка таблицы или весь файл (null). */
export type CommentAnchor =
  | { kind: "text"; quote: string; prefix: string; suffix: string; from: number; to: number }
  | { kind: "cell"; sheet: string; r: number; c: number; label: string };

export interface CommentAuthor { uid: string; name: string }
export interface CommentReply { id: string; author: CommentAuthor; text: string; at: number }

export interface DocComment {
  id: string;
  target: { kind: "file" | "doc"; id: string };
  anchor: CommentAnchor | null;
  type: CommentType;
  text: string;
  author: CommentAuthor;
  at: number;
  replies: CommentReply[];
  resolved: { by: CommentAuthor; at: number } | null;
}

export const MAX_COMMENT = 4000;
export const MAX_QUOTE = 600;
export const MAX_REPLIES = 100;

const str = (v: unknown, max: number) => String(v ?? "").replace(/\u0000/g, "").slice(0, max);

export function isCommentType(v: unknown): v is CommentType { return v === "fix" || v === "great" || v === "note"; }

/** Текст комментария: «Отлично» можно без текста, остальное — с текстом. */
export function commentText(type: CommentType, raw: unknown): string | null {
  const t = str(raw, MAX_COMMENT).trim();
  if (!t && type === "note") return null;
  return t;
}

export function sanitizeAnchor(raw: unknown): CommentAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const int = (v: unknown, max = 10_000_000) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n >= 0 && n <= max ? n : 0; };
  if (r.kind === "text") {
    const quote = str(r.quote, MAX_QUOTE);
    if (!quote.trim()) return null;
    return { kind: "text", quote, prefix: str(r.prefix, 64), suffix: str(r.suffix, 64), from: int(r.from), to: int(r.to) };
  }
  if (r.kind === "cell") {
    return { kind: "cell", sheet: str(r.sheet, 120), r: int(r.r, 1_000_000), c: int(r.c, 20_000), label: str(r.label, 40) };
  }
  return null;
}

/** Буквенное имя столбца: 0 → A, 26 → AA. */
export function colName(c: number): string {
  let s = ""; let n = c + 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** Короткая подпись якоря для карточки и уведомления. */
export function anchorLabel(a: CommentAnchor | null): string {
  if (!a) return "";
  if (a.kind === "cell") return `${a.sheet ? `${a.sheet} · ` : ""}${a.label || `${colName(a.c)}${a.r + 1}`}`;
  const q = a.quote.replace(/\s+/g, " ").trim();
  return q.length > 80 ? `${q.slice(0, 78)}…` : q;
}

/**
 * Найти цитату в тексте: все вхождения, лучшее — с совпадающими кусками до
 * и после и ближе к прежнему месту. Возвращает смещение в тексте или -1.
 */
export function locateQuote(text: string, a: { quote: string; prefix: string; suffix: string }, near: number): number {
  if (!a.quote) return -1;
  let best = -1; let bestScore = -Infinity;
  for (let i = text.indexOf(a.quote); i !== -1; i = text.indexOf(a.quote, i + 1)) {
    const before = text.slice(Math.max(0, i - a.prefix.length), i);
    const after = text.slice(i + a.quote.length, i + a.quote.length + a.suffix.length);
    const score = common(before, a.prefix, true) + common(after, a.suffix, false) - Math.abs(i - near) / 1e6;
    if (score > bestScore) { best = i; bestScore = score; }
  }
  return best;
}

/** Сколько символов совпадает с конца (до цитаты) или с начала (после неё). */
function common(a: string, b: string, fromEnd: boolean): number {
  let n = 0;
  const la = a.length, lb = b.length;
  while (n < la && n < lb && (fromEnd ? a[la - 1 - n] === b[lb - 1 - n] : a[n] === b[n])) n++;
  return n;
}
