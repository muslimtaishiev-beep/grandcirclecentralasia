import admin from "firebase-admin";
import { randomBytes } from "crypto";
import {
  MAX_REPLIES, anchorLabel, commentText, isCommentType, sanitizeAnchor,
  type CommentAuthor, type DocComment,
} from "../shared/docComments.js";

/**
 * Комментарии к документам — общее хранилище tenants/{t}/doc_comments.
 * Права (кто видит и решает) проверяет вызывающий маршрут: здесь только
 * чтение, запись и проверка ввода.
 */
const col = (t: string) => admin.firestore().collection("tenants").doc(t).collection("doc_comments");
const newId = (p: string) => `${p}_${randomBytes(9).toString("base64url")}`;
const ID = /^[A-Za-z0-9_-]{4,64}$/;

export type CommentTarget = DocComment["target"];

export async function listComments(t: string, target: CommentTarget): Promise<DocComment[]> {
  const s = await col(t).where("target.kind", "==", target.kind).where("target.id", "==", target.id).get();
  return s.docs.map(d => ({ ...(d.data() as DocComment), id: d.id })).sort((a, b) => a.at - b.at);
}

export async function getComment(t: string, id: string): Promise<DocComment | null> {
  if (!ID.test(id)) return null;
  const s = await col(t).doc(id).get();
  return s.exists ? ({ ...(s.data() as DocComment), id: s.id }) : null;
}

export async function addComment(t: string, target: CommentTarget, raw: any, author: CommentAuthor): Promise<{ error: string } | { comment: DocComment }> {
  const type = isCommentType(raw?.type) ? raw.type : "note";
  const text = commentText(type, raw?.text);
  if (text === null) return { error: "Напишите комментарий" };
  const c: DocComment = { id: newId("dcm"), target, anchor: sanitizeAnchor(raw?.anchor), type, text, author, at: Date.now(), replies: [], resolved: null };
  await col(t).doc(c.id).set(c);
  return { comment: c };
}

export async function replyComment(t: string, c: DocComment, rawText: unknown, author: CommentAuthor): Promise<{ error: string } | { comment: DocComment }> {
  const text = commentText("note", rawText);
  if (!text) return { error: "Напишите ответ" };
  if (c.replies.length >= MAX_REPLIES) return { error: "Слишком длинное обсуждение — начните новый комментарий" };
  const replies = [...c.replies, { id: newId("rp"), author, text, at: Date.now() }];
  // Ответ снова открывает решённое обсуждение.
  await col(t).doc(c.id).update({ replies, resolved: null });
  return { comment: { ...c, replies, resolved: null } };
}

export async function resolveComment(t: string, c: DocComment, resolved: boolean, by: CommentAuthor): Promise<DocComment> {
  const r = resolved ? { by, at: Date.now() } : null;
  await col(t).doc(c.id).update({ resolved: r });
  return { ...c, resolved: r };
}

export async function deleteComment(t: string, c: DocComment): Promise<void> { await col(t).doc(c.id).delete(); }

/** Все комментарии документа — при удалении документа насовсем. */
export async function dropComments(t: string, target: CommentTarget): Promise<void> {
  const s = await col(t).where("target.kind", "==", target.kind).where("target.id", "==", target.id).get();
  for (let i = 0; i < s.docs.length; i += 400) {
    const b = admin.firestore().batch();
    s.docs.slice(i, i + 400).forEach(d => b.delete(d.ref));
    await b.commit();
  }
}

/** Текст уведомления: «Исправить: «фрагмент» — текст». */
export function commentSummary(c: Pick<DocComment, "type" | "text" | "anchor">): string {
  const lead = { fix: "Исправить", great: "Отлично", note: "Комментарий" }[c.type];
  const where = anchorLabel(c.anchor);
  const body = c.text ? ` — ${c.text.length > 140 ? `${c.text.slice(0, 138)}…` : c.text}` : "";
  return `${lead}${where ? `: «${where}»` : ""}${body}`;
}

/** Кому сообщить об ответе: автору и участникам, кроме ответившего. */
export function threadPeople(c: DocComment, except: string): string[] {
  return [...new Set([c.author.uid, ...c.replies.map(r => r.author.uid)])].filter(u => u && u !== except);
}
