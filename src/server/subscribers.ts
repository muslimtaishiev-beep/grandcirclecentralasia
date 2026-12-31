import admin from "firebase-admin";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { sendMail } from "./mail.js";
import { appUrl, orgMail } from "./emailEvents.js";
import { registerJobHandler, scheduleJob } from "./scheduler.js";
import { loadSite } from "./eventSite.js";
import { EMPTY_EMAIL_TEMPLATE, renderEmail } from "../shared/emailTemplate.js";
import { KEEP_DAYS } from "../shared/eventSite.js";

/**
 * Подписчики организации: tenants/{t}/subscribers. Почта начинает получать
 * рассылки только после подтверждения по ссылке из письма. Вместе с контактом
 * хранится текст согласия — это его доказательство. После отписки контакт
 * удаляется через KEEP_DAYS дней, неподтверждённый — тоже.
 */
const db = () => admin.firestore();
const DAY = 86_400_000;
export const subscribersCol = (t: string) => db().collection("tenants").doc(t).collection("subscribers");
export const requestsCol = (t: string) => db().collection("tenants").doc(t).collection("site_requests");
const SYSTEM = { uid: "system", name: "Система" };

export type Contact = { channel: "email" | "phone"; contact: string };
export const contactId = (c: Contact) => createHash("sha256").update(`${c.channel}|${c.contact}`).digest("hex").slice(0, 40);

/** Проверенный контакт или null. */
export function parseContact(email: unknown, phone: unknown): Contact | null {
  const p = String(phone ?? "").replace(/[\s()-]/g, "");
  if (p) return /^\+\d{10,15}$/.test(p) && (!p.startsWith("+996") || p.length === 13) ? { channel: "phone", contact: p } : null;
  const e = String(email ?? "").trim().toLowerCase();
  return e.length <= 200 && /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']{2,}$/.test(e) ? { channel: "email", contact: e } : null;
}

// ── Ссылки подтверждения и отписки ──────────────────────────────────────

/** Организация, контакт и секрет в одной ссылке: искать по всей базе не нужно. */
export const linkToken = (t: string, id: string, secret: string) => `${t}.${id}.${secret}`;
const TOKEN = /^([A-Za-z0-9_-]{2,80})\.([a-f0-9]{40})\.([A-Za-z0-9_-]{24})$/;

export async function byToken(token: unknown): Promise<{ t: string; id: string; ref: FirebaseFirestore.DocumentReference; data: FirebaseFirestore.DocumentData } | null> {
  const m = String(token ?? "").match(TOKEN);
  if (!m) return null;
  const ref = subscribersCol(m[1]).doc(m[2]);
  const data = (await ref.get()).data();
  const have = Buffer.from(String(data?.secret || "")), got = Buffer.from(m[3]);
  return data && have.length === got.length && timingSafeEqual(have, got) ? { t: m[1], id: m[2], ref, data } : null;
}

async function sendConfirm(t: string, id: string, email: string, secret: string): Promise<{ sent: boolean; reason?: string }> {
  const [m, base] = await Promise.all([orgMail(t), appUrl()]);
  const { subject, html } = renderEmail({
    ...EMPTY_EMAIL_TEMPLATE, name: "confirm",
    subject: "Подтвердите подписку: {{организация}}", title: "Подтвердите подписку",
    body: "Этот адрес указали, чтобы получать новости **{{организация}}**. Нажмите кнопку, и мы начнём присылать письма.\n\nЕсли это были не вы, ничего не делайте.",
    buttonText: "Подтвердить", buttonUrl: "{{ссылка}}",
  }, { ссылка: `${base}/api/broadcasts/c/${linkToken(t, id, secret)}` }, m.org, base);
  return sendMail({ to: email, subject, html, fromName: m.fromName, replyTo: m.replyTo, tenantId: t });
}

export interface NewSubscriber extends Contact {
  city: "yes" | "no" | null;
  source: "site" | "staff";
  /** Текст согласия, который видел человек, редакция политики, адрес и браузер. */
  consent: Record<string, string>;
}
export type SubscribeResult = { ok: true; status: "active" | "pending" } | { ok: false; reason: string };

const MAIL_GAP = 10 * 60_000, MAILS_PER_DAY = 5;

/**
 * Подписать. Телефон — сразу; почта — после подтверждения. Письмо с
 * подтверждением на один адрес уходит не чаще раза в 10 минут и 5 раз в
 * сутки: иначе формой можно завалить чужой ящик.
 */
export async function subscribe(t: string, s: NewSubscriber): Promise<SubscribeResult> {
  const id = contactId(s), ref = subscribersCol(t).doc(id), now = Date.now();
  const plan = await db().runTransaction(async tx => {
    const cur = (await tx.get(ref)).data();
    if (cur?.status === "active") {
      if (s.city) tx.update(ref, { city: s.city });
      return { status: "active" as const, mail: false, secret: "" };
    }
    const secret = String(cur?.secret || randomBytes(18).toString("base64url"));
    const mails: number[] = (cur?.mails || []).filter((x: number) => now - x < DAY);
    const mail = s.channel === "email" && mails.length < MAILS_PER_DAY && now - (mails[mails.length - 1] || 0) >= MAIL_GAP;
    const status = s.channel === "phone" ? "active" as const : "pending" as const;
    tx.set(ref, {
      channel: s.channel, contact: s.contact, city: s.city, source: s.source, consent: { ...s.consent, at: now }, status, secret,
      mails: mail ? [...mails, now] : mails, mailError: cur?.mailError || "",
      createdAt: cur?.createdAt || now, confirmedAt: status === "active" ? now : 0, unsubscribedAt: 0,
    });
    return { status, mail, secret };
  });
  if (plan.status === "pending") await schedulePurge(t, "subscriber", id, now + KEEP_DAYS * DAY);
  if (!plan.mail) return { ok: true, status: plan.status };
  const r = await sendConfirm(t, id, s.contact, plan.secret);
  // Не ушло — отметка времени снимается, чтобы можно было сразу попробовать ещё раз.
  await ref.update(r.sent ? { mailError: "" } : { mailError: r.reason || "Не отправилось", mails: admin.firestore.FieldValue.arrayRemove(now) });
  return r.sent ? { ok: true, status: "pending" } : { ok: false, reason: r.reason || "Письмо не ушло" };
}

/** Новое письмо с подтверждением — по кнопке сотрудника. */
export async function resendConfirm(t: string, id: string): Promise<SubscribeResult> {
  const d = (await subscribersCol(t).doc(id).get()).data();
  if (!d || d.status !== "pending" || d.channel !== "email") return { ok: false, reason: "Подтверждать нечего" };
  const last = (d.mails || []).slice(-1)[0] || 0;
  if (Date.now() - last < MAIL_GAP) return { ok: false, reason: "Письмо уже отправлено, подождите 10 минут" };
  return subscribe(t, { channel: "email", contact: d.contact, city: d.city ?? null, source: d.source, consent: d.consent || {} });
}

export async function confirmSubscriber(token: string, meta: Record<string, string>): Promise<boolean> {
  const s = await byToken(token);
  if (!s || s.data.status === "unsubscribed") return false;
  if (s.data.status !== "active") await s.ref.update({ status: "active", confirmedAt: Date.now(), confirm: { ...meta, at: Date.now() }, mailError: "" });
  return true;
}

export async function unsubscribe(token: string): Promise<boolean> {
  const s = await byToken(token);
  if (!s) return false;
  if (s.data.status !== "unsubscribed") {
    const now = Date.now();
    await s.ref.update({ status: "unsubscribed", unsubscribedAt: now });
    await schedulePurge(s.t, "subscriber", s.id, now + KEEP_DAYS * DAY);
  }
  return true;
}

// ── Удаление по сроку ───────────────────────────────────────────────────

type PurgeKind = "subscriber" | "request";
export const schedulePurge = (t: string, kind: PurgeKind, id: string, runAt: number) =>
  scheduleJob({ tenantId: t, kind: "contact_purge", key: `purge:${kind}:${id}:${Math.floor(runAt / DAY)}`, runAt, payload: { kind, id }, by: SYSTEM });

/** Когда удалять обращение: через KEEP_DAYS после мероприятия (или после самого обращения, если оно позже). */
export async function requestPurgeAt(t: string, createdAt: number): Promise<number> {
  const date = (await loadSite(t))?.date;
  return Math.max(date ? Date.parse(`${date}T23:59:59Z`) : 0, createdAt) + KEEP_DAYS * DAY;
}

registerJobHandler("contact_purge", async job => {
  const { kind, id } = job.payload as { kind: PurgeKind; id: string };
  const now = Date.now();
  if (kind === "request") {
    const ref = requestsCol(job.tenantId).doc(id), d = (await ref.get()).data();
    if (!d) return "уже удалено";
    const due = await requestPurgeAt(job.tenantId, d.createdAt || 0); // дату мероприятия могли перенести
    if (due > now) { await schedulePurge(job.tenantId, kind, id, due); return "перенесено"; }
    await ref.delete();
    return "удалено";
  }
  const ref = subscribersCol(job.tenantId).doc(id);
  return db().runTransaction(async tx => {
    const d = (await tx.get(ref)).data();
    if (!d || d.status === "active") return "оставлено";
    const since = d.status === "unsubscribed" ? d.unsubscribedAt : d.consent?.at || d.createdAt;
    if (since + KEEP_DAYS * DAY > now) return "оставлено";
    tx.delete(ref);
    return "удалено";
  });
});
