import { Router } from "express";
import admin from "firebase-admin";
import { requireFirebaseAuth } from "./authRoutes.js";
import { hasPerm, staffCaller, type StaffCaller } from "../server/access.js";
import { requireScreen } from "../server/tenantAccess.js";
import { actorOf, writeAudit } from "../server/audit.js";
import { notifyEvent } from "../server/notify.js";
import { loadSite, mainSiteTenant, siteRef } from "../server/eventSite.js";
import { contactId, parseContact, requestPurgeAt, requestsCol, schedulePurge, subscribe } from "../server/subscribers.js";
import { EMPTY_EVENT_SITE, HELP_REASONS, HELP_STATUSES, publicEventSite, sanitizeEventSite, signupReady } from "../shared/eventSite.js";
import type { PermissionKey } from "../shared/permissions.js";

/** /api/event-site — сайт мероприятия: содержимое, форма «Будем на связи» и обращения гостей. */
const router = Router();
const db = () => admin.firestore();
const TENANT = /^[A-Za-z0-9_-]{2,80}$/;
const fail = (res: any, status: number, error: string) => res.status(status).json({ success: false, error });
const clip = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
export const clientMeta = (req: any) => ({
  ip: clip(String(req.headers["x-forwarded-for"] || "").split(",")[0] || req.ip, 60), ua: clip(req.headers["user-agent"], 200),
});

// ── Открытая часть ──────────────────────────────────────────────────────

router.get("/public", async (_req: any, res: any) => {
  try {
    const s = await loadSite(await mainSiteTenant());
    res.set("Cache-Control", "public, max-age=0, s-maxage=30, stale-while-revalidate=300");
    return res.json({ success: true, site: s ? publicEventSite(s) : null });
  } catch (e) { console.error("[event-site] public", e); return fail(res, 500, "Не получилось загрузить"); }
});

router.post("/subscribe", async (req: any, res: any) => {
  try {
    const b = req.body && typeof req.body === "object" ? req.body : {};
    const t = await mainSiteTenant(), site = await loadSite(t);
    if (!site || !signupReady(site.signup)) return fail(res, 503, "Форма ещё не подключена");
    const who = parseContact(b.email, b.phone);
    if (!who) return fail(res, 400, "Проверьте телефон или почту");
    const consent = clip(b.consent, 500), abroad = clip(b.abroad, 500);
    if (consent.length < 10 || abroad.length < 10) return fail(res, 400, "Нужно согласие");
    const city = b.bishkek === "yes" || b.bishkek === "no" ? b.bishkek : null;
    const proof = { text: consent, abroad, policy: clip(b.policy, 20), ...clientMeta(req) };

    if (b.purpose === "ticket-help") {
      const reason = String(b.reason || "");
      if (!(reason in HELP_REASONS)) return fail(res, 400, "Неизвестная причина");
      const now = Date.now();
      // Один человек с одной причиной за день — одно обращение, сколько бы раз ни нажал.
      const id = contactId({ ...who, contact: `${who.contact}|${reason}|${Math.floor(now / 86_400_000)}` });
      const fresh = await requestsCol(t).doc(id).create({ ...who, reason, city, consent: { ...proof, at: now }, status: "new", note: "", createdAt: now })
        .then(() => true, (e: any) => { if (e?.code === 6) return false; throw e; });
      if (fresh) {
        await schedulePurge(t, "request", id, await requestPurgeAt(t, now));
        await notifyEvent({
          tenantId: t, event: "site.help", perms: ["site:manage", "mailing:manage"], title: "Просят помочь с билетом", body: HELP_REASONS[reason],
          url: `/workspace/${t}/requests`, docId: u => `site_help_${id}_${u}`,
        });
      }
      return res.json({ success: true });
    }
    if (b.purpose !== "news") return fail(res, 400, "Неизвестная форма");
    const r = await subscribe(t, { ...who, city, source: "site", consent: proof });
    // Подписан ли адрес уже — не сообщаем: иначе формой можно проверять чужие адреса.
    if (r.ok === false) { console.error("[event-site] confirm mail:", r.reason); return fail(res, 502, "Письмо не ушло, попробуйте ещё раз"); }
    return res.json({ success: true });
  } catch (e) { console.error("[event-site] subscribe", e); return fail(res, 500, "Не получилось отправить"); }
});

// ── Кабинет ─────────────────────────────────────────────────────────────

const gate = (screen: string, ...perms: PermissionKey[]) => [
  requireFirebaseAuth,
  (req: any, res: any, next: any) => (TENANT.test(String(req.params.t)) ? next() : fail(res, 400, "Неверная организация")),
  requireScreen(screen, (req: any) => req.params.t),
  async (req: any, res: any, next: any) => {
    try {
      const c = await staffCaller(db(), req.params.t, req.user);
      if (!hasPerm(c, ...perms)) return fail(res, 403, "Нет доступа");
      req.caller = c as StaffCaller;
      next();
    } catch (e) { console.error("[event-site]", e); return fail(res, 500, "Не удалось проверить доступ"); }
  },
];
const site = gate("eventSite", "site:manage");
const requests = gate("siteRequests", "site:manage", "mailing:manage");

router.get("/:t/content", ...site, async (req: any, res: any) => {
  try {
    const [s, main] = await Promise.all([loadSite(req.params.t), mainSiteTenant()]);
    return res.json({ success: true, site: s || EMPTY_EVENT_SITE, isMain: main === req.params.t });
  } catch (e) { console.error("[event-site]", e); return fail(res, 500, "Не получилось загрузить"); }
});

const LABELS: Record<string, string> = {
  date: "Дата", time: "Время", venue: "Место", address: "Адрес", tagline: "Подзаголовок", price: "Цена", ticketUrl: "Ссылка на билеты", ticketNote: "Подпись под билетом",
  instagram: "Instagram", program: "Программа", speakersNote: "Текст к спикерам", speakers: "Спикеры", trustTitle: "Заголовок о форуме", trustText: "Текст о форуме", partnersNote: "Текст к партнёрам", partners: "Партнёры", faq: "Вопросы", signup: "Форма контактов",
};
const brief = (v: unknown) => (Array.isArray(v) ? v.map((x: any) => x.name || x.title || x.q).join(", ") : v && typeof v === "object" ? Object.values(v).join(", ") : String(v ?? ""));

router.put("/:t/content", ...site, async (req: any, res: any) => {
  try {
    const next = sanitizeEventSite(req.body?.site);
    if (!next.date || !next.time || !next.venue) return fail(res, 400, "Укажите дату, время и место");
    if (next.signup.on && !signupReady(next.signup)) return fail(res, 400, "Для формы контактов укажите, кто отвечает за данные, почту и где они хранятся");
    const before = (await loadSite(req.params.t)) || EMPTY_EVENT_SITE;
    await siteRef(req.params.t).set({ ...next, updatedAt: Date.now(), updatedBy: req.caller.uid });
    const changed = Object.keys(LABELS).filter(k => JSON.stringify((before as any)[k]) !== JSON.stringify((next as any)[k]));
    if (changed.length) await writeAudit(db(), req.params.t, {
      actor: actorOf(req.user), action: "site.save", section: "settings", detail: changed.map(k => LABELS[k]).join(", "),
      changes: changed.map(k => ({ label: LABELS[k], from: brief((before as any)[k]), to: brief((next as any)[k]) })),
    });
    return res.json({ success: true, site: next });
  } catch (e) { console.error("[event-site]", e); return fail(res, 500, "Не получилось сохранить"); }
});

router.get("/:t/requests", ...requests, async (req: any, res: any) => {
  try {
    const s = await requestsCol(req.params.t).orderBy("createdAt", "desc").limit(1000).get();
    return res.json({ success: true, requests: s.docs.map(d => { const x = d.data(); return { id: d.id, channel: x.channel, contact: x.contact, reason: x.reason, city: x.city, status: x.status, note: x.note || "", createdAt: x.createdAt, byName: x.byName || "" }; }) });
  } catch (e) { console.error("[event-site] requests", e); return fail(res, 500, "Не получилось загрузить"); }
});

const REQ_ID = /^[a-f0-9]{40}$/;
router.patch("/:t/requests/:id", ...requests, async (req: any, res: any) => {
  try {
    if (!REQ_ID.test(req.params.id)) return fail(res, 400, "Неверное обращение");
    const patch: Record<string, unknown> = {};
    if (HELP_STATUSES.some(x => x.id === req.body?.status)) patch.status = req.body.status;
    if (typeof req.body?.note === "string") patch.note = clip(req.body.note, 500);
    if (!Object.keys(patch).length) return fail(res, 400, "Нечего менять");
    const ref = requestsCol(req.params.t).doc(req.params.id);
    if (!(await ref.get()).exists) return fail(res, 404, "Обращение не найдено");
    await ref.update({ ...patch, byName: req.caller.name, updatedAt: Date.now() });
    return res.json({ success: true });
  } catch (e) { console.error("[event-site] requests", e); return fail(res, 500, "Не получилось сохранить"); }
});

router.delete("/:t/requests/:id", ...requests, async (req: any, res: any) => {
  try {
    if (!REQ_ID.test(req.params.id)) return fail(res, 400, "Неверное обращение");
    await requestsCol(req.params.t).doc(req.params.id).delete();
    await writeAudit(db(), req.params.t, { actor: actorOf(req.user), action: "site.request", section: "data", detail: "Удалено" });
    return res.json({ success: true });
  } catch (e) { console.error("[event-site] requests", e); return fail(res, 500, "Не получилось удалить"); }
});

export default router;
