import admin from "firebase-admin";
import { sendMail } from "./mail.js";
import { appUrl, orgMail } from "./emailEvents.js";
import { cancelJob, registerJobHandler, scheduleJob } from "./scheduler.js";
import { checkTenantOpen, invalidateTenant } from "./tenantAccess.js";
import { linkToken, subscribersCol } from "./subscribers.js";
import { renderEmail, type EmailTemplate } from "../shared/emailTemplate.js";
import { PER_RUN, sanitizeBroadcast, type AudienceCity } from "../shared/broadcasts.js";

/**
 * Отправка рассылки: tenants/{t}/broadcasts/{id}, доставки — подколлекция
 * deliveries с id подписчика (без адреса: после отписки он должен исчезнуть).
 *
 * Планировщик раз в минуту берёт следующие PER_RUN подписчиков по порядку id.
 * Доставка создаётся через create() до отправки, поэтому одному человеку
 * письмо не уйдёт дважды, даже если заход повторится. Перед заходом ставится
 * страховочная задача: процесс оборвался — она продолжит с того же места.
 */
const db = () => admin.firestore();
export const broadcastsCol = (t: string) => db().collection("tenants").doc(t).collection("broadcasts");
const deliveries = (ref: FirebaseFirestore.DocumentReference) => ref.collection("deliveries");
const SYSTEM = { uid: "system", name: "Система" };
const jobKey = (id: string, n: number) => `broadcast:${id}:${n}`;
const enqueue = (t: string, id: string, n: number, runAt: number) =>
  scheduleJob({ tenantId: t, kind: "broadcast", key: jobKey(id, n), runAt, payload: { id, n }, by: SYSTEM });

/** Кому уйдёт: подтвердившие почту, при выборе — с ответом «из города» или «нет». */
export function audienceQuery(t: string, city: AudienceCity): FirebaseFirestore.Query {
  const q = subscribersCol(t).where("status", "==", "active").where("channel", "==", "email");
  return city === "all" ? q : q.where("city", "==", city);
}
export const audienceSize = async (t: string, city: AudienceCity) => (await audienceQuery(t, city).count().get()).data().count;

export class BroadcastError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Запустить сейчас или запланировать на время. */
export async function startBroadcast(t: string, id: string, at: number): Promise<void> {
  const ref = broadcastsCol(t).doc(id);
  const later = at > Date.now() + 30_000;
  const n = await db().runTransaction(async tx => {
    const b = (await tx.get(ref)).data();
    if (!b) throw new BroadcastError(404, "Рассылка не найдена");
    if (!["draft", "stopped"].includes(b.status)) throw new BroadcastError(409, "Рассылка уже запущена");
    const resume = b.status === "stopped";
    tx.update(ref, later && !resume
      ? { status: "scheduled", scheduledAt: at, error: "" }
      : { status: "sending", scheduledAt: 0, startedAt: b.startedAt || Date.now(), finishedAt: 0, error: "" });
    return Number(b.run) || 0;
  });
  await enqueue(t, id, n, later ? at : Date.now());
}

/** Остановить отправку или снять с расписания (тогда это снова черновик). */
export async function stopBroadcast(t: string, id: string): Promise<void> {
  const ref = broadcastsCol(t).doc(id);
  const n = await db().runTransaction(async tx => {
    const b = (await tx.get(ref)).data();
    if (!b) throw new BroadcastError(404, "Рассылка не найдена");
    if (!["sending", "scheduled"].includes(b.status)) throw new BroadcastError(409, "Рассылка не идёт");
    tx.update(ref, b.status === "scheduled" ? { status: "draft", scheduledAt: 0 } : { status: "stopped" });
    return Number(b.run) || 0;
  });
  await cancelJob(t, jobKey(id, n));
}

/** Повторить тем, кому не ушло: их доставки снимаются, и очередь проходит заново. */
export async function retryFailed(t: string, id: string): Promise<void> {
  const ref = broadcastsCol(t).doc(id);
  const b = (await ref.get()).data();
  if (!b) throw new BroadcastError(404, "Рассылка не найдена");
  if (!["done", "stopped"].includes(b.status)) throw new BroadcastError(409, "Дождитесь конца отправки");
  const failed = await deliveries(ref).where("status", "==", "failed").select().get();
  for (let i = 0; i < failed.docs.length; i += 400) {
    const batch = db().batch();
    failed.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
    await batch.commit();
  }
  await ref.update({ status: "stopped", cursor: "" });
  await startBroadcast(t, id, 0);
}

const countBy = async (ref: FirebaseFirestore.DocumentReference, status: string) =>
  (await deliveries(ref).where("status", "==", status).count().get()).data().count;

/** Письмо рассылки для одного адреса. */
export function broadcastMail(mail: EmailTemplate, m: Awaited<ReturnType<typeof orgMail>>, base: string, unsubscribeUrl: string) {
  return renderEmail(mail, {}, m.org, base, unsubscribeUrl);
}

const BUSY = /thrott|too many|\b429\b|server ?busy|concurren|\b50[234]\b/i;

registerJobHandler("broadcast", async job => {
  const t = job.tenantId, { id, n } = job.payload as { id: string; n: number };
  const ref = broadcastsCol(t).doc(id);
  const b = await db().runTransaction(async tx => {
    const x = (await tx.get(ref)).data();
    if (!x || !["scheduled", "sending"].includes(x.status) || (Number(x.run) || 0) !== n) return null;
    const next = { status: "sending", startedAt: x.startedAt || Date.now(), run: n + 1 };
    tx.update(ref, next);
    return { ...x, ...next } as FirebaseFirestore.DocumentData;
  });
  if (!b) return "не требуется";
  // Пока рассылка ждала, платформа могла приостановить организацию или закрыть раздел.
  invalidateTenant(t);
  const gate = await checkTenantOpen(t, "broadcasts");
  if (!gate.ok) { await ref.update({ status: "stopped", error: gate.error || "Раздел закрыт" }); return `остановлено: ${gate.error}`; }
  if (!b.counts?.total) await ref.update({ "counts.total": await audienceSize(t, sanitizeBroadcast(b).city) });
  await enqueue(t, id, n + 1, Date.now() + 3 * 60_000); // страховка на случай обрыва

  const { mail, city } = sanitizeBroadcast(b);
  const [m, base] = await Promise.all([orgMail(t), appUrl()]);
  const until = Date.now() + 35_000;
  let cursor = String(b.cursor || ""), sent = 0, inRow = 0, end = false, stopped = false, busy = false, error = "";

  outer: while (sent < PER_RUN && Date.now() < until) {
    let q = audienceQuery(t, city).orderBy(admin.firestore.FieldPath.documentId()).limit(PER_RUN);
    if (cursor) q = q.startAfter(cursor);
    const page = await q.get();
    if (page.empty) { end = true; break; }
    const prev = await db().getAll(...page.docs.map(d => deliveries(ref).doc(d.id)));
    for (let i = 0; i < page.docs.length; i++) {
      if (sent >= PER_RUN || Date.now() >= until) break outer;
      const d = page.docs[i], s = d.data(), dref = prev[i].ref;
      // Доставка начата, а результата нет — прошлый заход оборвался. Второй раз не шлём.
      if (prev[i].exists) { if (prev[i].data()?.status === "sending") await dref.update({ status: "failed", reason: "Отправка оборвалась, письмо могло дойти" }); cursor = d.id; continue; }
      if ((s.confirmedAt || 0) > b.startedAt) { cursor = d.id; continue; }
      const live = await db().getAll(ref, d.ref);
      if (live[0].data()?.status !== "sending") { stopped = true; break outer; }
      if (live[1].data()?.status !== "active") { cursor = d.id; continue; } // отписался, пока шла отправка
      // Уже создана — письмо отправляет параллельный заход (остановили и сразу продолжили).
      const mine = await dref.create({ status: "sending", at: Date.now() }).then(() => true, (e: any) => { if (e?.code === 6) return false; throw e; });
      if (!mine) { cursor = d.id; continue; }
      const { subject, html } = broadcastMail(mail, m, base, `${base}/api/broadcasts/u/${linkToken(t, d.id, String(s.secret))}`);
      const r = await sendMail({ to: String(s.contact), subject, html, fromName: m.fromName, replyTo: m.replyTo, tenantId: t });
      if (!r.sent && BUSY.test(r.reason || "")) { await dref.delete(); busy = true; break outer; }
      await dref.update({ status: r.sent ? "sent" : "failed", at: Date.now(), reason: r.reason || "" });
      cursor = d.id; sent++;
      inRow = r.sent ? 0 : inRow + 1;
      // Подряд не уходит никому — дело в ящике, а не в адресах.
      if (inRow >= 3) { error = r.reason || "Письма не уходят"; break outer; }
    }
  }

  const [ok, bad] = await Promise.all([countBy(ref, "sent"), countBy(ref, "failed")]);
  await db().runTransaction(async tx => {
    const cur = (await tx.get(ref)).data();
    if (!cur) return;
    tx.update(ref, {
      cursor, "counts.sent": ok, "counts.failed": bad,
      ...(cur.status !== "sending" ? {} : error ? { status: "stopped", error } : end ? { status: "done", finishedAt: Date.now() } : {}),
    });
    if (cur.status !== "sending") stopped = true;
  });
  if (stopped || error || end) await cancelJob(t, jobKey(id, n + 1));
  else await enqueue(t, id, n + 1, Date.now() + (busy ? 120_000 : 55_000));
  return `отправлено ${sent}${end ? ", конец" : ""}${error ? `, остановлено: ${error}` : ""}`;
});
