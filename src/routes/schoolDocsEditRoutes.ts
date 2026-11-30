import type { Router } from "express";
import admin from "firebase-admin";
import { randomBytes } from "crypto";
import { bucket, ensureBucketCors } from "../server/storage.js";
import { deliver } from "../server/notify.js";
import { addComment, commentSummary, deleteComment, getComment, listComments, replyComment, resolveComment, threadPeople } from "../server/docComments.js";
import { COMMENT_TYPES, type CommentAuthor, type DocComment } from "../shared/docComments.js";
import {
  FILE_TYPES, LEASE_MS, MAX_VERSIONS, editKind, extOf, fmtSize,
  type DocFile, type DocFolder, type FileRights, type FileVersion, type StaffLite,
} from "../shared/schoolDocs.js";

/**
 * Открыть, править и комментировать файлы «Документов школы».
 *
 * Правит один человек за раз: метка editing {uid, until, session}
 * продлевается каждые 30 с. Черновик редактора (JSON) лежит в хранилище
 * рядом с файлом — это источник правды после первой правки; сам файл
 * (.docx/.xlsx) пересобирается из него и сохраняется версией: в пределах
 * одного сеанса правки версия обновляется, новый сеанс — новая версия,
 * прежние хранятся (MAX_VERSIONS).
 */
export interface EditCtx {
  guard: any[];
  callerOf: (req: any, res: any) => Promise<{ t: string; c: { uid: string; name: string; manageAll: boolean; me: StaffLite }; staff: StaffLite[] } | null>;
  fileFor: (x: { t: string; c: any }, id: string) => Promise<{ f: DocFile; folder: DocFolder; byId: Map<string, DocFolder>; see: boolean; edit: boolean; rights: FileRights; manage: boolean } | null>;
  audit: (req: any, t: string, action: string, target: { kind: string; id: string; name: string }, detail?: string) => Promise<unknown>;
  roomLeft: (t: string, size: number) => Promise<string | null>;
}

const col = (t: string, n: string) => admin.firestore().collection("tenants").doc(t).collection(n);
const fail = (res: any, status: number, error: string, extra: object = {}) => res.status(status).json({ success: false, error, ...extra });
const oops = (res: any, e: any) => { console.error("[school-docs/edit]", e?.message || e); return fail(res, 500, "Не получилось — попробуйте ещё раз"); };
const SESSION = /^[A-Za-z0-9_-]{8,64}$/;
const READ_TTL = 3600_000;
const fileUrl = (t: string, f: Pick<DocFile, "id" | "folderId">, c?: string) => `/workspace/${t}/files?f=${encodeURIComponent(f.folderId)}&open=${encodeURIComponent(f.id)}${c ? `&c=${encodeURIComponent(c)}` : ""}`;
const who = (c: { uid: string; name: string }): CommentAuthor => ({ uid: c.uid, name: c.name });
const readUrl = async (path: string, name: string, type: string, download = false) => (await bucket().file(path).getSignedUrl({
  version: "v4", action: "read", expires: Date.now() + READ_TTL, responseType: type,
  responseDisposition: `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}`,
}))[0];
const dropObject = (path: string) => bucket().file(path).delete().catch(() => {});
/** Метка правки действует и принадлежит этому сеансу. */
const holds = (f: DocFile, uid: string, session: string) => !!f.editing && f.editing.uid === uid && f.editing.session === session && f.editing.until > Date.now();

export function mountFileEditing(router: Router, x0: EditCtx) {
  const { guard, callerOf, fileFor, audit, roomLeft } = x0;

  /** Всё для просмотрщика: файл, права, ссылки, черновик, комментарии, версии. */
  router.get("/:t/files/:id/open", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      const f = o.f;
      const names = new Map(x.staff.map(s => [s.uid, s.name]));
      return res.json({
        success: true,
        file: {
          id: f.id, folderId: f.folderId, name: f.name, size: f.size, type: f.type, uploadedBy: f.uploadedBy, at: f.at,
          editedAt: f.editedAt || null, editedBy: f.editedBy || null, requestId: f.requestId || null,
        },
        folderName: o.folder.name,
        kind: editKind(f.name),
        rights: o.rights,
        me: { uid: x.c.uid, name: x.c.name },
        url: await readUrl(f.path, f.name, f.type),
        body: f.content ? { kind: f.content.kind, rev: f.content.rev, at: f.content.at, by: f.content.by, url: await readUrl(f.content.path, "body.json", "application/json") } : null,
        editing: f.editing && f.editing.until > Date.now() ? { uid: f.editing.uid, name: f.editing.name, until: f.editing.until } : null,
        versions: (f.versions || []).map((v, i) => ({ i, size: v.size, at: v.at, by: v.by })),
        editors: (f.editors || []).map(u => ({ uid: u, name: names.get(u) || "Сотрудник" })),
        comments: await listComments(x.t, { kind: "file", id: f.id }),
        // Кому можно дать править — только тому, кто раздаёт.
        ...(o.rights.share ? { staff: x.staff.filter(s => s.uid !== f.uploadedBy.uid).map(s => ({ uid: s.uid, name: s.name, positionName: s.positionName })) } : {}),
      });
    } catch (e) { return oops(res, e); }
  });

  /** Взять, продлить или отдать правку. */
  router.post("/:t/files/:id/lease", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      if (!o.rights.edit) return fail(res, 403, "Этот файл вам можно только читать и комментировать");
      if (!editKind(o.f.name)) return fail(res, 400, "Такой файл на сайте не редактируется — скачайте его");
      const session = String(req.body?.session || "");
      if (!SESSION.test(session)) return fail(res, 400, "Неверный сеанс");
      const ref = col(x.t, "doc_files").doc(o.f.id);
      const out = await admin.firestore().runTransaction(async tx => {
        const s = await tx.get(ref); const f = s.data() as DocFile;
        const now = Date.now();
        const busy = f.editing && f.editing.until > now && !(f.editing.uid === x.c.uid && f.editing.session === session);
        if (req.body?.release) {
          if (f.editing && f.editing.uid === x.c.uid && f.editing.session === session) tx.update(ref, { editing: null });
          return { ok: true as const, until: 0 };
        }
        // Свой же другой сеанс (вторая вкладка) — забираем; чужой — нельзя, пока метка жива.
        if (busy && f.editing!.uid !== x.c.uid) return { ok: false as const, holder: f.editing!.name, until: f.editing!.until };
        const until = now + LEASE_MS;
        tx.update(ref, { editing: { uid: x.c.uid, name: x.c.name, until, session } });
        return { ok: true as const, until };
      });
      if (!out.ok) return fail(res, 409, `Сейчас редактирует ${out.holder}`, { holder: out.holder, until: out.until });
      return res.json({ success: true, until: out.until });
    } catch (e) { return oops(res, e); }
  });

  /** Подписанная ссылка для черновика редактора. */
  router.post("/:t/files/:id/body-url", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      if (!o.rights.edit) return fail(res, 403, "Править нельзя");
      const session = String(req.body?.session || "");
      if (!holds(o.f, x.c.uid, session)) return fail(res, 409, "Правка перехвачена или истекла — откройте файл заново", { lost: true });
      const base = o.f.content?.rev || 0;
      if (Number(req.body?.rev) !== base) return fail(res, 409, "Файл успели изменить — откройте заново", { lost: true });
      await ensureBucketCors();
      const rev = base + 1;
      const path = `school_docs/${x.t}/${o.f.id}/body-${rev}-${randomBytes(4).toString("hex")}.json`;
      const [url] = await bucket().file(path).getSignedUrl({ version: "v4", action: "write", expires: Date.now() + 10 * 60_000, contentType: "application/json" });
      return res.json({ success: true, url, rev, path });
    } catch (e) { return oops(res, e); }
  });

  /** Черновик дошёл — он становится текущим. */
  router.post("/:t/files/:id/body-commit", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      const session = String(req.body?.session || "");
      const path = String(req.body?.path || "");
      const kind = editKind(o.f.name);
      if (!kind || !path.startsWith(`school_docs/${x.t}/${o.f.id}/body-`)) return fail(res, 400, "Неверный черновик");
      const [ok] = await bucket().file(path).exists();
      if (!ok) return fail(res, 409, "Черновик не дошёл — повторяю");
      const ref = col(x.t, "doc_files").doc(o.f.id);
      const prev = await admin.firestore().runTransaction(async tx => {
        const f = (await tx.get(ref)).data() as DocFile;
        if (!holds(f, x.c.uid, session)) return { error: "lost" };
        if ((f.content?.rev || 0) + 1 !== Number(req.body?.rev)) return { error: "rev" };
        tx.update(ref, { content: { kind, rev: Number(req.body.rev), path, at: Date.now(), by: who(x.c) }, editing: { ...f.editing!, until: Date.now() + LEASE_MS } });
        return { old: f.content?.path || "" };
      });
      if ("error" in prev) { void dropObject(path); return fail(res, 409, "Правка перехвачена или файл изменили — откройте заново", { lost: true }); }
      if (prev.old) void dropObject(prev.old);
      return res.json({ success: true, rev: Number(req.body.rev) });
    } catch (e) { return oops(res, e); }
  });

  /** Ссылка для новой версии самого файла (.docx/.xlsx…), собранной в браузере. */
  router.post("/:t/files/:id/version-url", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      if (!holds(o.f, x.c.uid, String(req.body?.session || ""))) return fail(res, 409, "Правка перехвачена или истекла — откройте файл заново", { lost: true });
      const size = Number(req.body?.size);
      if (!Number.isFinite(size) || size <= 0 || size > 50 * 1024 * 1024) return fail(res, 400, "Файл больше 50 МБ");
      const room = await roomLeft(x.t, size); if (room) return fail(res, 400, room);
      await ensureBucketCors();
      const ext = extOf(o.f.name);
      const path = `school_docs/${x.t}/${o.f.id}/v-${Date.now()}-${randomBytes(4).toString("hex")}.${ext}`;
      const type = FILE_TYPES[ext] || o.f.type;
      const [url] = await bucket().file(path).getSignedUrl({ version: "v4", action: "write", expires: Date.now() + 10 * 60_000, contentType: type });
      return res.json({ success: true, url, path, contentType: type });
    } catch (e) { return oops(res, e); }
  });

  router.post("/:t/files/:id/version-commit", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      const session = String(req.body?.session || "");
      const path = String(req.body?.path || "");
      if (!path.startsWith(`school_docs/${x.t}/${o.f.id}/v-`)) return fail(res, 400, "Неверная версия");
      const obj = bucket().file(path);
      const [ok] = await obj.exists();
      if (!ok) return fail(res, 409, "Версия не дошла — повторяю");
      const size = Number((await obj.getMetadata())[0].size) || 0;
      const ref = col(x.t, "doc_files").doc(o.f.id);
      const r = await admin.firestore().runTransaction(async tx => {
        const f = (await tx.get(ref)).data() as DocFile;
        if (!holds(f, x.c.uid, session)) return { error: true as const };
        const now = Date.now();
        const patch: Record<string, unknown> = { path, size, editedAt: now, editedBy: who(x.c) };
        let drop: string[] = []; let fresh = false;
        if (f.versionSession === session) drop = [f.path];
        else {
          // Новый сеанс — прежний файл уходит в историю.
          const versions: FileVersion[] = [{ path: f.path, size: f.size, at: f.editedAt || f.at, by: f.editedBy || f.uploadedBy }, ...(f.versions || [])];
          drop = versions.slice(MAX_VERSIONS).map(v => v.path);
          patch.versions = versions.slice(0, MAX_VERSIONS);
          patch.versionSession = session;
          fresh = true;
        }
        tx.update(ref, patch);
        return { drop, fresh };
      });
      if ("error" in r) { void dropObject(path); return fail(res, 409, "Правка перехвачена — откройте файл заново", { lost: true }); }
      r.drop.forEach(p => void dropObject(p));
      if (r.fresh) await audit(req, x.t, "docs.edit", { kind: "file", id: o.f.id, name: o.f.name }, fmtSize(size));
      return res.json({ success: true, size });
    } catch (e) { return oops(res, e); }
  });

  /** Скачать прежнюю версию. */
  router.get("/:t/files/:id/versions/:i", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      const v = (o.f.versions || [])[Number(req.params.i)];
      if (!v) return fail(res, 404, "Версия не найдена");
      const stamp = new Date(v.at).toISOString().slice(0, 16).replace("T", " ").replace(":", "-");
      const name = o.f.name.replace(/(\.[^.]+)?$/, m => ` (${stamp})${m}`);
      return res.json({ success: true, url: await readUrl(v.path, name, o.f.type, req.query.download === "1") });
    } catch (e) { return oops(res, e); }
  });

  /** Вернуть прежнюю версию: текущая уходит в историю, черновик сбрасывается. */
  router.post("/:t/files/:id/restore", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      if (!o.rights.edit) return fail(res, 403, "Вернуть версию может тот, кто правит файл");
      const i = Number(req.body?.i);
      const ref = col(x.t, "doc_files").doc(o.f.id);
      const r = await admin.firestore().runTransaction(async tx => {
        const f = (await tx.get(ref)).data() as DocFile;
        if (f.editing && f.editing.until > Date.now() && f.editing.uid !== x.c.uid) return { error: `Сейчас редактирует ${f.editing.name}` };
        const list = [...(f.versions || [])];
        const v = list[i];
        if (!v) return { error: "Версия не найдена" };
        list.splice(i, 1);
        const versions = [{ path: f.path, size: f.size, at: f.editedAt || f.at, by: f.editedBy || f.uploadedBy }, ...list].slice(0, MAX_VERSIONS);
        tx.update(ref, { path: v.path, size: v.size, versions, content: null, versionSession: null, editedAt: Date.now(), editedBy: who(x.c), editing: null });
        return { body: f.content?.path || "", at: v.at };
      });
      if ("error" in r) return fail(res, 409, r.error!);
      if (r.body) void dropObject(r.body);
      await audit(req, x.t, "docs.version", { kind: "file", id: o.f.id, name: o.f.name }, `возвращена версия от ${new Date(r.at).toISOString().slice(0, 10)}`);
      return res.json({ success: true });
    } catch (e) { return oops(res, e); }
  });

  /** Кому дать править файл (автор и управляющие). */
  router.put("/:t/files/:id/editors", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      if (!o.rights.share) return fail(res, 403, "Давать право править может автор файла или управляющий папкой");
      const staff = new Map(x.staff.map(s => [s.uid, s]));
      const raw: unknown[] = Array.isArray(req.body?.uids) ? req.body.uids : [];
      const wanted: string[] = [...new Set(raw.map(v => String(v)))].filter(u => staff.has(u) && u !== o.f.uploadedBy.uid).slice(0, 200);
      const before = new Set(o.f.editors || []);
      await col(x.t, "doc_files").doc(o.f.id).update({ editors: wanted });
      const added = wanted.filter(u => !before.has(u));
      await audit(req, x.t, "docs.share", { kind: "file", id: o.f.id, name: o.f.name }, `править: ${wanted.map(u => staff.get(u)!.name).join(", ") || "никто, кроме автора"}`);
      if (added.length) await deliver({
        tenantId: x.t, event: "docs.edit-granted", uids: added, type: "docs",
        title: `${x.c.name} дал(а) вам править «${o.f.name}»`, body: o.folder.name, url: fileUrl(x.t, o.f),
        docId: u => `dedit_${o.f.id}_${u}_${Date.now()}`,
      }).catch(() => {});
      return res.json({ success: true, editors: wanted.map(u => ({ uid: u, name: staff.get(u)!.name })) });
    } catch (e) { return oops(res, e); }
  });

  // ── Комментарии ──────────────────────────────────────────────────────

  router.get("/:t/files/:id/comments", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      return res.json({ success: true, comments: await listComments(x.t, { kind: "file", id: o.f.id }) });
    } catch (e) { return oops(res, e); }
  });

  router.post("/:t/files/:id/comments", ...guard, async (req: any, res: any) => {
    try {
      const x = await callerOf(req, res); if (!x) return;
      const o = await fileFor(x, String(req.params.id));
      if (!o || !o.see || o.f.deletedAt) return fail(res, 404, "Файл не найден");
      if (!o.rights.comment) return fail(res, 403, "Комментировать нельзя");
      const r = await addComment(x.t, { kind: "file", id: o.f.id }, req.body, who(x.c));
      if ("error" in r) return fail(res, 400, r.error);
      const c = r.comment;
      await audit(req, x.t, "docs.comment", { kind: "file", id: o.f.id, name: o.f.name }, COMMENT_TYPES[c.type].label);
      if (o.f.uploadedBy.uid !== x.c.uid) await deliver({
        tenantId: x.t, event: "docs.comment", uids: [o.f.uploadedBy.uid], type: "docs",
        title: `${x.c.name} · ${COMMENT_TYPES[c.type].label} в «${o.f.name}»`, body: commentSummary(c), url: fileUrl(x.t, o.f, c.id),
        docId: u => `dcm_${c.id}_${u}`,
      }).catch(() => {});
      return res.json({ success: true, comment: c });
    } catch (e) { return oops(res, e); }
  });

  /** Комментарий и файл, к которому он относится, — с правами вызывающего. */
  async function commentFor(req: any, res: any) {
    const x = await callerOf(req, res); if (!x) return null;
    const c = await getComment(x.t, String(req.params.cid));
    if (!c || c.target.kind !== "file") { fail(res, 404, "Комментарий не найден"); return null; }
    const o = await fileFor(x, c.target.id);
    if (!o || !o.see || o.f.deletedAt) { fail(res, 404, "Комментарий не найден"); return null; }
    return { x, c, o };
  }

  router.post("/:t/comments/:cid/reply", ...guard, async (req: any, res: any) => {
    try {
      const k = await commentFor(req, res); if (!k) return;
      const { x, c, o } = k;
      const r = await replyComment(x.t, c, req.body?.text, who(x.c));
      if ("error" in r) return fail(res, 400, r.error);
      const reply = r.comment.replies[r.comment.replies.length - 1];
      const to = [...new Set([...threadPeople(r.comment, x.c.uid), o.f.uploadedBy.uid])].filter(u => u !== x.c.uid);
      if (to.length) await deliver({
        tenantId: x.t, event: "docs.reply", uids: to, type: "docs",
        title: `${x.c.name} ответил(а) в «${o.f.name}»`, body: reply.text.length > 160 ? `${reply.text.slice(0, 158)}…` : reply.text, url: fileUrl(x.t, o.f, c.id),
        docId: u => `dcr_${reply.id}_${u}`,
      }).catch(() => {});
      return res.json({ success: true, comment: r.comment });
    } catch (e) { return oops(res, e); }
  });

  router.post("/:t/comments/:cid/resolve", ...guard, async (req: any, res: any) => {
    try {
      const k = await commentFor(req, res); if (!k) return;
      const { x, c, o } = k;
      if (c.author.uid !== x.c.uid && !o.rights.share) return fail(res, 403, "Отметить решённым может автор комментария, автор файла или управляющий");
      const on = req.body?.resolved !== false;
      const out: DocComment = await resolveComment(x.t, c, on, who(x.c));
      if (on && c.author.uid !== x.c.uid) await deliver({
        tenantId: x.t, event: "docs.reply", uids: [c.author.uid], type: "docs",
        title: `${x.c.name}: решено в «${o.f.name}»`, body: commentSummary(c), url: fileUrl(x.t, o.f, c.id),
        docId: u => `dcres_${c.id}_${u}_${out.resolved!.at}`,
      }).catch(() => {});
      return res.json({ success: true, comment: out });
    } catch (e) { return oops(res, e); }
  });

  router.delete("/:t/comments/:cid", ...guard, async (req: any, res: any) => {
    try {
      const k = await commentFor(req, res); if (!k) return;
      if (k.c.author.uid !== k.x.c.uid && !k.o.rights.share) return fail(res, 403, "Удалить может автор комментария, автор файла или управляющий");
      await deleteComment(k.x.t, k.c);
      return res.json({ success: true });
    } catch (e) { return oops(res, e); }
  });
}
