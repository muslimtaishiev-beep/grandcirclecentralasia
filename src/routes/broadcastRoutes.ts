import { Router } from "express";
import admin from "firebase-admin";
import { requireFirebaseAuth } from "./authRoutes.js";
import { clientMeta } from "./eventSiteRoutes.js";
import { hasPerm, staffCaller } from "../server/access.js";
import { requireScreen } from "../server/tenantAccess.js";
import { actorOf, writeAudit } from "../server/audit.js";
import { effectiveSender, sendMail } from "../server/mail.js";
import { appUrl, orgMail } from "../server/emailEvents.js";
import { loadSite } from "../server/eventSite.js";
import { byToken, confirmSubscriber, contactId, parseContact, resendConfirm, subscribe, subscribersCol, unsubscribe } from "../server/subscribers.js";
import { audienceSize, BroadcastError, broadcastMail, broadcastsCol, retryFailed, startBroadcast, stopBroadcast } from "../server/broadcasts.js";
import { broadcastProblem, sanitizeBroadcast, type Broadcast, type Subscriber } from "../shared/broadcasts.js";

/** /api/broadcasts — рассылки и подписчики организации, страницы подтверждения и отписки. */
const router = Router();
const db = () => admin.firestore();
const TENANT = /^[A-Za-z0-9_-]{2,80}$/;
const fail = (res: any, status: number, error: string) => res.status(status).json({ success: false, error });

// ── Ссылки из писем ─────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const page = (res: any, status: number, title: string, body: string, color = "#4f46e5") =>
  res.status(status).set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" }).send(`<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;background:#f4f2fb;color:#241a4d;font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}main{box-sizing:border-box;width:min(460px,calc(100vw - 32px));padding:36px;border-radius:24px;background:#fff;box-shadow:0 16px 50px rgba(36,26,77,.14)}h1{margin:0 0 12px;font-size:27px;line-height:1.2}p{margin:0 0 22px;overflow-wrap:anywhere}button,a.b{box-sizing:border-box;display:block;width:100%;padding:15px;border:0;border-radius:14px;background:${color};color:#fff;font:600 17px/1.2 inherit;font-family:inherit;text-align:center;text-decoration:none;cursor:pointer}</style></head>
<body><main><h1>${esc(title)}</h1>${body}</main></body></html>`);
const DEAD = ["Ссылка не работает", "<p>Она устарела или скопирована не полностью.</p>"] as const;
const orgLook = async (t: string) => {
  const d = (await db().collection("tenants").doc(t).get()).data() || {};
  const c = String(d.branding?.primaryColor || "");
  return { name: String(d.name || ""), color: /^#[0-9a-fA-F]{6}$/.test(c) && c.toLowerCase() !== "#000000" ? c : undefined };
};

// Открытие ссылки ничего не меняет — только кнопка: почтовые фильтры сами
// открывают ссылки из писем и иначе подписывали бы и отписывали людей.
router.get("/c/:token", async (req: any, res: any) => {
  try {
    const s = await byToken(req.params.token);
    if (!s || s.data.status === "unsubscribed") return page(res, 404, ...DEAD);
    const [o, site] = await Promise.all([orgLook(s.t), loadSite(s.t)]);
    if (s.data.status === "active") return page(res, 200, "Подписка подтверждена", `<p>Новости «${esc(o.name)}» приходят на ${esc(s.data.contact)}.</p>`, o.color);
    const place = site?.signup.place ? ` Адрес хранится за границей: ${esc(site.signup.place)}.` : "";
    return page(res, 200, "Подтвердите подписку", `<p>Новости «${esc(o.name)}» будут приходить на ${esc(s.data.contact)}.${place} Отписаться можно по ссылке в любом письме.</p><form method="post"><button>Подтвердить</button></form>`, o.color);
  } catch (e) { console.error("[broadcasts] confirm", e); return page(res, 500, "Не получилось открыть", "<p>Попробуйте ещё раз чуть позже.</p>"); }
});
router.post("/c/:token", async (req: any, res: any) => {
  try {
    const s = await byToken(req.params.token);
    if (!s || !(await confirmSubscriber(req.params.token, clientMeta(req)))) return page(res, 404, ...DEAD);
    const o = await orgLook(s.t);
    return page(res, 200, "Готово, вы подписаны", `<p>Напишем, когда будут новости «${esc(o.name)}».</p>`, o.color);
  } catch (e) { console.error("[broadcasts] confirm", e); return page(res, 500, "Не получилось подтвердить", "<p>Попробуйте ещё раз чуть позже.</p>"); }
});
router.get("/u/:token", async (req: any, res: any) => {
  try {
    const s = await byToken(req.params.token);
    if (!s) return page(res, 404, ...DEAD);
    const o = await orgLook(s.t);
    if (s.data.status === "unsubscribed") return page(res, 200, "Вы отписаны", "<p>Писем больше не будет.</p>", o.color);
    return page(res, 200, "Отписаться от новостей?", `<p>«${esc(o.name)}» больше не будет писать на ${esc(s.data.contact)}.</p><form method="post"><button>Отписаться</button></form>`, o.color);
  } catch (e) { console.error("[broadcasts] unsubscribe", e); return page(res, 500, "Не получилось открыть", "<p>Попробуйте ещё раз чуть позже.</p>"); }
});
router.post("/u/:token", async (req: any, res: any) => {
  try {
    if (!(await unsubscribe(req.params.token))) return page(res, 404, ...DEAD);
    return page(res, 200, "Вы отписаны", "<p>Писем больше не будет. Адрес удалим в течение 30 дней.</p>");
  } catch (e) { console.error("[broadcasts] unsubscribe", e); return page(res, 500, "Не получилось отписаться", "<p>Попробуйте ещё раз чуть позже.</p>"); }
});

// ── Кабинет ─────────────────────────────────────────────────────────────

const staff = [
  requireFirebaseAuth,
  (req: any, res: any, next: any) => (TENANT.test(String(req.params.t)) ? next() : fail(res, 400, "Неверная организация")),
  requireScreen("broadcasts", (req: any) => req.params.t),
  async (req: any, res: any, next: any) => {
    try {
      const c = await staffCaller(db(), req.params.t, req.user);
      if (!hasPerm(c, "mailing:manage")) return fail(res, 403, "Нет доступа");
      req.caller = c;
      next();
    } catch (e) { console.error("[broadcasts]", e); return fail(res, 500, "Не удалось проверить доступ"); }
  },
];
/** Обработчик с общей ошибкой: понятные ошибки — своим текстом, остальные — в лог. */
const run = (fn: (req: any, res: any) => Promise<unknown>) => async (req: any, res: any) => {
  try { await fn(req, res); }
  catch (e: any) {
    if (e instanceof BroadcastError) return fail(res, e.status, e.message);
    console.error("[broadcasts]", e);
    return fail(res, 500, "Не получилось выполнить");
  }
};

const subView = (d: FirebaseFirestore.DocumentSnapshot): Subscriber => {
  const x = d.data() || {};
  return { id: d.id, channel: x.channel, contact: x.contact, city: x.city ?? null, status: x.status, source: x.source, consent: x.consent?.text || "", createdAt: x.createdAt || 0, confirmedAt: x.confirmedAt || 0, mailError: x.mailError || "" };
};
const SUB_ID = /^[a-f0-9]{40}$/;

router.get("/:t/subscribers", ...staff, run(async (req, res) => {
  const s = await subscribersCol(req.params.t).orderBy("createdAt", "desc").limit(5000).get();
  return res.json({ success: true, subscribers: s.docs.map(subView) });
}));
/** Сотрудник вносит адрес — человек всё равно подтверждает сам. */
router.post("/:t/subscribers", ...staff, run(async (req, res) => {
  const who = parseContact(req.body?.email, "");
  if (!who) return fail(res, 400, "Проверьте адрес почты");
  if ((await subscribersCol(req.params.t).doc(contactId(who)).get()).data()?.status === "unsubscribed") return fail(res, 409, "Этот человек отписался. Вернуться он может сам, через форму на сайте");
  const r = await subscribe(req.params.t, { ...who, city: null, source: "staff", consent: { text: "Подтверждение по ссылке из письма", addedBy: req.caller.uid } });
  await writeAudit(db(), req.params.t, { actor: actorOf(req.user), action: "subscriber.add", section: "data" });
  if (r.ok === false) return fail(res, 502, r.reason);
  return res.json({ success: true, status: r.status });
}));
router.post("/:t/subscribers/:id/resend", ...staff, run(async (req, res) => {
  if (!SUB_ID.test(req.params.id)) return fail(res, 400, "Неверный подписчик");
  const r = await resendConfirm(req.params.t, req.params.id);
  return r.ok === false ? fail(res, 400, r.reason) : res.json({ success: true });
}));
router.delete("/:t/subscribers/:id", ...staff, run(async (req, res) => {
  if (!SUB_ID.test(req.params.id)) return fail(res, 400, "Неверный подписчик");
  await subscribersCol(req.params.t).doc(req.params.id).delete();
  await writeAudit(db(), req.params.t, { actor: actorOf(req.user), action: "subscriber.delete", section: "data" });
  return res.json({ success: true });
}));

const BID = /^[A-Za-z0-9]{10,40}$/;
const view = (d: FirebaseFirestore.DocumentSnapshot): Broadcast & { error: string } => {
  const x = d.data() || {};
  return {
    id: d.id, status: x.status, ...sanitizeBroadcast(x), counts: { total: x.counts?.total || 0, sent: x.counts?.sent || 0, failed: x.counts?.failed || 0 },
    scheduledAt: x.scheduledAt || 0, startedAt: x.startedAt || 0, finishedAt: x.finishedAt || 0, createdAt: x.createdAt || 0, createdByName: x.createdByName || "", updatedAt: x.updatedAt || 0, error: x.error || "",
  };
};
const refOf = (req: any) => {
  if (!BID.test(req.params.id)) throw new BroadcastError(400, "Неверная рассылка");
  return broadcastsCol(req.params.t).doc(req.params.id);
};
const getOr404 = async (req: any) => {
  const s = await refOf(req).get();
  if (!s.exists) throw new BroadcastError(404, "Рассылка не найдена");
  return s;
};

router.get("/:t", ...staff, run(async (req, res) => {
  const [s, m, sender] = await Promise.all([broadcastsCol(req.params.t).orderBy("createdAt", "desc").limit(300).get(), orgMail(req.params.t), effectiveSender(req.params.t)]);
  const o = await orgLook(req.params.t);
  return res.json({ success: true, broadcasts: s.docs.map(view), org: m.org, fromName: m.fromName, sender: sender?.address || "", color: o.color || "" });
}));
router.get("/:t/audience", ...staff, run(async (req, res) => {
  const [all, yes, no] = await Promise.all([audienceSize(req.params.t, "all"), audienceSize(req.params.t, "yes"), audienceSize(req.params.t, "no")]);
  return res.json({ success: true, size: { all, yes, no } });
}));
router.post("/:t", ...staff, run(async (req, res) => {
  const now = Date.now();
  const ref = await broadcastsCol(req.params.t).add({
    ...sanitizeBroadcast(req.body), status: "draft", counts: { total: 0, sent: 0, failed: 0 }, run: 0, cursor: "", createdAt: now, updatedAt: now, createdBy: req.caller.uid, createdByName: req.caller.name,
  });
  return res.json({ success: true, id: ref.id });
}));
router.put("/:t/:id", ...staff, run(async (req, res) => {
  const ref = refOf(req), next = sanitizeBroadcast(req.body);
  await db().runTransaction(async tx => {
    const cur = (await tx.get(ref)).data();
    if (!cur) throw new BroadcastError(404, "Рассылка не найдена");
    if (cur.status !== "draft") throw new BroadcastError(409, "Изменить можно только черновик");
    tx.update(ref, { ...next, updatedAt: Date.now() });
  });
  return res.json({ success: true });
}));
router.delete("/:t/:id", ...staff, run(async (req, res) => {
  const s = await getOr404(req);
  if (["sending", "scheduled"].includes(s.data()!.status)) throw new BroadcastError(409, "Сначала остановите рассылку");
  await db().recursiveDelete(s.ref);
  await writeAudit(db(), req.params.t, { actor: actorOf(req.user), action: "broadcast.delete", section: "data", target: { kind: "broadcast", id: s.id, name: sanitizeBroadcast(s.data()).mail.subject } });
  return res.json({ success: true });
}));

const lastTest = new Map<string, number>();
router.post("/:t/test", ...staff, run(async (req, res) => {
  const to = req.caller.email;
  if (!to) return fail(res, 400, "У вашего аккаунта нет почты");
  if (Date.now() - (lastTest.get(req.caller.uid) || 0) < 10_000) return fail(res, 429, "Подождите немного");
  lastTest.set(req.caller.uid, Date.now());
  const { mail } = sanitizeBroadcast(req.body);
  const [m, base] = await Promise.all([orgMail(req.params.t), appUrl()]);
  const { subject, html } = broadcastMail(mail, m, base, `${base}/`);
  const r = await sendMail({ to, subject: `[Проба] ${subject}`, html, fromName: m.fromName, replyTo: m.replyTo, tenantId: req.params.t });
  return r.sent ? res.json({ success: true, to }) : fail(res, 502, r.reason || "Не отправилось");
}));

router.post("/:t/:id/send", ...staff, run(async (req, res) => {
  const s = await getOr404(req), { mail, city } = sanitizeBroadcast(s.data());
  const bad = broadcastProblem(mail);
  if (bad) return fail(res, 400, bad);
  const at = Number(req.body?.at) || 0;
  if (at && at < Date.now() - 60_000) return fail(res, 400, "Это время уже прошло");
  if (at > Date.now() + 366 * 86_400_000) return fail(res, 400, "Слишком далёкая дата");
  if (!(await effectiveSender(req.params.t))) return fail(res, 400, "Почта для отправки не настроена");
  const size = await audienceSize(req.params.t, city);
  if (!size && !at) return fail(res, 400, "Некому отправлять: подтверждённых адресов нет");
  await startBroadcast(req.params.t, s.id, at);
  await writeAudit(db(), req.params.t, { actor: actorOf(req.user), action: "broadcast.send", section: "data", target: { kind: "broadcast", id: s.id, name: mail.subject }, detail: at ? `На ${new Date(at).toISOString()}` : `Адресов: ${size}` });
  return res.json({ success: true });
}));
router.post("/:t/:id/stop", ...staff, run(async (req, res) => {
  const s = await getOr404(req);
  await stopBroadcast(req.params.t, s.id);
  await writeAudit(db(), req.params.t, { actor: actorOf(req.user), action: "broadcast.stop", section: "data", target: { kind: "broadcast", id: s.id, name: sanitizeBroadcast(s.data()).mail.subject } });
  return res.json({ success: true });
}));
router.post("/:t/:id/retry", ...staff, run(async (req, res) => { const s = await getOr404(req); await retryFailed(req.params.t, s.id); return res.json({ success: true }); }));

/** Кому не ушло и почему. Адрес берётся у подписчика: в самой рассылке он не хранится. */
router.get("/:t/:id/failed", ...staff, run(async (req, res) => {
  const s = await getOr404(req);
  const f = await s.ref.collection("deliveries").where("status", "==", "failed").limit(200).get();
  const subs = f.empty ? [] : await db().getAll(...f.docs.map(d => subscribersCol(req.params.t).doc(d.id)));
  return res.json({ success: true, failed: f.docs.map((d, i) => ({ id: d.id, contact: subs[i].data()?.contact || "Удалён", reason: d.data().reason || "" })) });
}));

export default router;
