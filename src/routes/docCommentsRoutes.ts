import { Router } from "express";
import admin from "firebase-admin";
import { requireFirebaseAuth } from "./authRoutes.js";
import { hasPerm, staffCaller, type StaffCaller } from "../server/access.js";
import { deliver } from "../server/notify.js";
import { actorOf, writeAudit } from "../server/audit.js";
import { addComment, commentSummary, deleteComment, dropComments, getComment, listComments, replyComment, resolveComment, threadPeople } from "../server/docComments.js";
import { COMMENT_TYPES, type CommentAuthor } from "../shared/docComments.js";

/**
 * /api/doc-comments/:t — комментарии к документам раздела «Документы»
 * (workspace_documents). Хранилище и вид — те же, что у файлов «Документов
 * школы»; доступ — как в правилах базы: видит документ — может
 * комментировать; решает и удаляет чужое — автор документа или тот, у кого
 * «Управление сотрудниками».
 */
const router = Router();
const TENANT = /^[A-Za-z0-9_-]{2,80}$/;
const ID = /^[A-Za-z0-9_-]{4,64}$/;
const fail = (res: any, status: number, error: string) => res.status(status).json({ success: false, error });
const oops = (res: any, e: any) => { console.error("[doc-comments]", e?.message || e); return fail(res, 500, "Не получилось — попробуйте ещё раз"); };
const who = (c: StaffCaller): CommentAuthor => ({ uid: c.uid, name: c.name });

interface DocAccess { c: StaffCaller; t: string; doc: { id: string; title: string; authorStaffId: string }; see: boolean; moderate: boolean }

/** Доступ к документу — повтор docCanRead / docAdmin из firestore.rules. */
export function docRights(d: any, c: StaffCaller): { see: boolean; edit: boolean; moderate: boolean } {
  const adminish = hasPerm(c, "team:manage");
  const author = String(d?.authorStaffId || "") === c.uid;
  const level = String(d?.accessLevel || "private");
  const role = String(d?.permissionsMap?.[c.uid] || "");
  const see = adminish || author || level === "company_view" || level === "company_edit" || (level === "specific_users" && ["editor", "commenter", "viewer"].includes(role));
  const edit = adminish || author || level === "company_edit" || (level === "specific_users" && role === "editor");
  return { see, edit, moderate: adminish || author };
}

async function access(req: any, res: any, docId: string): Promise<DocAccess | null> {
  const t = String(req.params.t || "");
  if (!TENANT.test(t) || !ID.test(docId)) { fail(res, 400, "Неверный запрос"); return null; }
  const c = await staffCaller(admin.firestore(), t, req.user);
  if (!c?.member || !hasPerm(c, "docs:use")) { fail(res, 403, "Нет доступа к документам"); return null; }
  const s = await admin.firestore().collection("tenants").doc(t).collection("workspace_documents").doc(docId).get();
  if (!s.exists) { fail(res, 404, "Документ не найден"); return null; }
  const d = s.data() || {};
  const r = docRights(d, c);
  if (!r.see) { fail(res, 404, "Документ не найден"); return null; }
  return { c, t, doc: { id: s.id, title: String(d.title || "Документ"), authorStaffId: String(d.authorStaffId || "") }, see: true, moderate: r.moderate };
}

const docUrl = (t: string, id: string, c?: string) => `/workspace/${t}/docs/${encodeURIComponent(id)}${c ? `?c=${encodeURIComponent(c)}` : ""}`;

router.get("/:t/doc/:id", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const a = await access(req, res, String(req.params.id)); if (!a) return;
    return res.json({ success: true, comments: await listComments(a.t, { kind: "doc", id: a.doc.id }), moderate: a.moderate });
  } catch (e) { return oops(res, e); }
});

router.post("/:t/doc/:id", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const a = await access(req, res, String(req.params.id)); if (!a) return;
    const r = await addComment(a.t, { kind: "doc", id: a.doc.id }, req.body, who(a.c));
    if ("error" in r) return fail(res, 400, r.error);
    const cm = r.comment;
    await writeAudit(admin.firestore(), a.t, { actor: actorOf(req.user), action: "docs.comment", section: "data", target: { kind: "document", id: a.doc.id, name: a.doc.title }, detail: COMMENT_TYPES[cm.type].label }).catch(() => {});
    if (a.doc.authorStaffId && a.doc.authorStaffId !== a.c.uid) await deliver({
      tenantId: a.t, event: "docs.comment", uids: [a.doc.authorStaffId], type: "docs",
      title: `${a.c.name} · ${COMMENT_TYPES[cm.type].label} в «${a.doc.title}»`, body: commentSummary(cm), url: docUrl(a.t, a.doc.id, cm.id),
      docId: u => `dcm_${cm.id}_${u}`,
    }).catch(() => {});
    return res.json({ success: true, comment: cm });
  } catch (e) { return oops(res, e); }
});

/** Комментарий к документу и доступ вызывающего. */
async function forComment(req: any, res: any) {
  const t = String(req.params.t || "");
  if (!TENANT.test(t)) { fail(res, 400, "Неверная организация"); return null; }
  const cm = await getComment(t, String(req.params.cid));
  if (!cm || cm.target.kind !== "doc") { fail(res, 404, "Комментарий не найден"); return null; }
  const a = await access(req, res, cm.target.id); if (!a) return null;
  return { a, cm };
}

router.post("/:t/c/:cid/reply", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const k = await forComment(req, res); if (!k) return;
    const r = await replyComment(k.a.t, k.cm, req.body?.text, who(k.a.c));
    if ("error" in r) return fail(res, 400, r.error);
    const reply = r.comment.replies[r.comment.replies.length - 1];
    const to = [...new Set([...threadPeople(r.comment, k.a.c.uid), k.a.doc.authorStaffId])].filter(u => u && u !== k.a.c.uid);
    if (to.length) await deliver({
      tenantId: k.a.t, event: "docs.reply", uids: to, type: "docs",
      title: `${k.a.c.name} ответил(а) в «${k.a.doc.title}»`, body: reply.text.length > 160 ? `${reply.text.slice(0, 158)}…` : reply.text,
      url: docUrl(k.a.t, k.a.doc.id, k.cm.id), docId: u => `dcr_${reply.id}_${u}`,
    }).catch(() => {});
    return res.json({ success: true, comment: r.comment });
  } catch (e) { return oops(res, e); }
});

router.post("/:t/c/:cid/resolve", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const k = await forComment(req, res); if (!k) return;
    if (k.cm.author.uid !== k.a.c.uid && !k.a.moderate) return fail(res, 403, "Отметить решённым может автор комментария или автор документа");
    const on = req.body?.resolved !== false;
    const out = await resolveComment(k.a.t, k.cm, on, who(k.a.c));
    if (on && k.cm.author.uid !== k.a.c.uid) await deliver({
      tenantId: k.a.t, event: "docs.reply", uids: [k.cm.author.uid], type: "docs",
      title: `${k.a.c.name}: решено в «${k.a.doc.title}»`, body: commentSummary(k.cm), url: docUrl(k.a.t, k.a.doc.id, k.cm.id),
      docId: u => `dcres_${k.cm.id}_${u}_${out.resolved!.at}`,
    }).catch(() => {});
    return res.json({ success: true, comment: out });
  } catch (e) { return oops(res, e); }
});

router.delete("/:t/c/:cid", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const k = await forComment(req, res); if (!k) return;
    if (k.cm.author.uid !== k.a.c.uid && !k.a.moderate) return fail(res, 403, "Удалить может автор комментария или автор документа");
    await deleteComment(k.a.t, k.cm);
    return res.json({ success: true });
  } catch (e) { return oops(res, e); }
});

/** Перед удалением документа — его комментарии (вправе тот, кто может удалить документ). */
router.delete("/:t/doc/:id", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const a = await access(req, res, String(req.params.id)); if (!a) return;
    if (!a.moderate) return fail(res, 403, "Удалить может автор документа или администратор");
    await dropComments(a.t, { kind: "doc", id: a.doc.id });
    return res.json({ success: true });
  } catch (e) { return oops(res, e); }
});

export default router;
