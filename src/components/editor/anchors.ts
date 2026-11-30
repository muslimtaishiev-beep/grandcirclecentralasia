import type { Node as PMNode } from "@tiptap/pm/model";
import { locateQuote, type CommentAnchor } from "../../shared/docComments";

/**
 * Текст документа одной строкой и соответствие «место в тексте ↔ позиция
 * в документе». По нему комментарий держится за цитату, а не за позицию,
 * которая сдвигается при каждой правке.
 */
export interface TextIndex { text: string; segs: { off: number; pos: number; len: number }[] }

export function textIndex(doc: PMNode): TextIndex {
  let text = "";
  const segs: TextIndex["segs"] = [];
  doc.descendants((node, pos) => {
    if (node.isText) { segs.push({ off: text.length, pos, len: node.text!.length }); text += node.text; return false; }
    if (node.type.name === "hardBreak") { text += "\n"; return false; }
    if (node.isBlock && text.length && !text.endsWith("\n")) text += "\n";
    return true;
  });
  return { text, segs };
}

/** Позиция документа → место в тексте. */
export function posToOff(ix: TextIndex, pos: number): number {
  for (const s of ix.segs) {
    if (pos < s.pos) return s.off;
    if (pos <= s.pos + s.len) return s.off + (pos - s.pos);
  }
  return ix.text.length;
}

/** Место в тексте → позиция документа (end — конец диапазона). */
export function offToPos(ix: TextIndex, off: number, end = false): number | null {
  for (const s of ix.segs) {
    if (end ? off > s.off && off <= s.off + s.len : off >= s.off && off < s.off + s.len) return s.pos + (off - s.off);
  }
  return null;
}

const CTX = 32;

/** Якорь для выделения from..to (позиции документа). */
export function anchorFromRange(doc: PMNode, from: number, to: number): Extract<CommentAnchor, { kind: "text" }> | null {
  const ix = textIndex(doc);
  const a = posToOff(ix, Math.min(from, to)); const b = posToOff(ix, Math.max(from, to));
  const quote = ix.text.slice(a, b);
  if (!quote.trim()) return null;
  return { kind: "text", quote: quote.slice(0, 600), prefix: ix.text.slice(Math.max(0, a - CTX), a), suffix: ix.text.slice(b, b + CTX), from: a, to: a + Math.min(quote.length, 600) };
}

/** Где сейчас цитата якоря; null — фрагмент изменён и не найден. */
export function resolveAnchor(ix: TextIndex, a: Extract<CommentAnchor, { kind: "text" }>): { from: number; to: number } | null {
  const off = locateQuote(ix.text, a, a.from);
  if (off < 0) return null;
  const from = offToPos(ix, off); const to = offToPos(ix, off + a.quote.length, true);
  return from === null || to === null || to <= from ? null : { from, to };
}
