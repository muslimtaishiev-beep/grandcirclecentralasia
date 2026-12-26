import admin from "firebase-admin";
import { createHash, createHmac, pbkdf2Sync, randomBytes, randomInt, timingSafeEqual } from "crypto";
import { membersWith } from "./access.js";
import { deliver, PREFS, prefsId } from "./notify.js";
import { bumpLive } from "./live.js";
import {
  alertWanted, countEvents, linkGap, sanitizeAlertLevel, securityOf, topSeverity, zeroCounts,
  EVENT_LABEL, LOST_MS, PROCTOR_WAIT_MS, CODE_ABC, TRANSFER_LEN,
  type AlertLevel, type AttemptPause, type Counts, type SessionEvent,
} from "../shared/examSecurity.js";
import { MAX_EVENTS, type Telemetry } from "../shared/examTelemetry.js";
import type { Attempt, Exam } from "../shared/examRun.js";

/**
 * Сеанс экзамена: сигнал от программы ученика, пауза, лента событий, копии
 * ответов, одноразовые коды, подпись приложения, уведомления прокторам.
 *
 * exam_live/{работа} — то, что меняется каждые 10 секунд: пишется отдельно
 * от работы, чтобы не переписывать её целиком. exam_telemetry/{работа} —
 * метрики по вопросам и лента. exam_backups — копии ответов.
 */
const db = () => admin.firestore();
export const tcol = (t: string, name: string) => db().collection("tenants").doc(t).collection(name);
const F = admin.firestore.FieldValue;

export interface LiveCommand { id: string; kind: "message" | "restart"; text?: string; at: number; by: string }
export interface LiveDoc {
  examId: string; lastSeen: number; instance: string;
  app: string; platform: string;
  qid: string; qNo: number; answered: number; marked: number; battery: number | null; charging: boolean | null; camera: "on" | "off" | "none";
  counts: Counts; lastEvent: SessionEvent | null; callAt: number | null;
  cmd: LiveCommand | null;
  alertAt: number; backupAt: number;
  badPin?: { n: number; until: number };
  grant?: { hash: string; until: number; uid: string; name: string } | null;
}
export const liveRef = (t: string, id: string) => tcol(t, "exam_live").doc(id);
export const teleRef = (t: string, id: string) => tcol(t, "exam_telemetry").doc(id);

// ── Секреты ─────────────────────────────────────────────────────────────

let secrets: Promise<{ secret: string; appKey: string }> | null = null;
/** Секрет сервера и ключ подписи приложения; заводятся сами при первом обращении. */
export function examSecrets(): Promise<{ secret: string; appKey: string }> {
  if (!secrets) secrets = (async () => {
    const ref = db().collection("server_secrets").doc("exam_app");
    return db().runTransaction(async tx => {
      const d = (await tx.get(ref)).data() as any;
      const out = { secret: String(d?.secret || randomBytes(32).toString("hex")), appKey: String(process.env.EXAM_APP_KEY || d?.appKey || randomBytes(32).toString("hex")) };
      if (!d?.secret || !d?.appKey) tx.set(ref, { ...out, createdAt: Date.now() }, { merge: true });
      return out;
    });
  })().catch(e => { secrets = null; throw e; });
  return secrets;
}
const hmac = (key: string, v: string) => createHmac("sha256", key).update(v).digest();
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Канал «проверь состояние»: неугадываемый адрес, внутри только время. */
export async function signalId(attemptId: string): Promise<string> { return hmac((await examSecrets()).secret, `signal|${attemptId}`).toString("base64url").slice(0, 32); }
export async function bumpSignal(attemptId: string): Promise<void> {
  try { await db().collection("exam_signals").doc(await signalId(attemptId)).set({ at: Date.now() }); }
  catch (e: any) { console.warn("[exam-signal]", e?.message); }
}

/** Код снятия блокировки без интернета: у каждой работы свой, программа знает только его отпечаток. */
export async function offlineCode(attemptId: string): Promise<string> {
  const n = hmac((await examSecrets()).secret, `offline|${attemptId}`).readUIntBE(0, 6);
  return String(n % 100_000_000).padStart(8, "0");
}
const offlineCache = new Map<string, { salt: string; iter: number; hash: string }>();
export async function offlineProof(attemptId: string) {
  const hit = offlineCache.get(attemptId); if (hit) return hit;
  const salt = createHash("sha256").update(attemptId).digest("hex").slice(0, 32), iter = 210_000;
  const out = { salt, iter, hash: pbkdf2Sync(await offlineCode(attemptId), Buffer.from(salt, "hex"), iter, 32, "sha256").toString("hex") };
  if (offlineCache.size > 2000) offlineCache.clear();
  offlineCache.set(attemptId, out);
  return out;
}

/** Подпись приложения: «версия;платформа;время;hmac». Время — по часам сервера. */
export async function appOf(req: any): Promise<{ version: string; platform: string } | null> {
  const [version, platform, ts, sig] = String(req.headers["x-sff-app"] || "").slice(0, 200).split(";");
  if (!sig || !/^\d+\.\d+\.\d+$/.test(version) || !/^(mac|win|linux)$/.test(platform)) return null;
  if (!(Math.abs(Date.now() - Number(ts)) < 5 * 60_000)) return null;
  return same(sig, hmac((await examSecrets()).appKey, `${version};${platform};${ts}`).toString("hex")) ? { version, platform } : null;
}

// ── Одноразовые коды ────────────────────────────────────────────────────

export interface CodeDoc { kind: "proctor" | "transfer"; tenantId: string; uid: string; name: string; exp: number; attemptId?: string; examCode?: string }
const codeId = async (kind: string, tenantId: string, code: string) => hmac((await examSecrets()).secret, `${kind}|${tenantId}|${code}`).toString("hex").slice(0, 48);
export const PROCTOR_CODE_MS = 5 * 60_000, TRANSFER_CODE_MS = 15 * 60_000;

/** Новый код; хранится только отпечаток. Прежний код проктора перестаёт действовать. */
export async function issueCode(d: Omit<CodeDoc, "exp">): Promise<{ code: string; exp: number }> {
  const exp = Date.now() + (d.kind === "proctor" ? PROCTOR_CODE_MS : TRANSFER_CODE_MS);
  const scope = d.kind === "proctor" ? d.tenantId : "";
  const owner = db().collection("exam_codes").doc(`owner_${createHash("sha256").update(`${d.kind}|${d.tenantId}|${d.attemptId || d.uid}`).digest("hex").slice(0, 40)}`);
  for (let i = 0; i < 6; i++) {
    const code = d.kind === "proctor" ? String(randomInt(0, 1_000_000)).padStart(6, "0") : Array.from({ length: TRANSFER_LEN }, () => CODE_ABC[randomInt(CODE_ABC.length)]).join("");
    const ref = db().collection("exam_codes").doc(await codeId(d.kind, scope, code));
    const ok = await db().runTransaction(async tx => {
      const [cur, own] = [await tx.get(ref), await tx.get(owner)];
      if (cur.exists && Number(cur.data()?.exp) > Date.now()) return false;
      const prev = own.data()?.ref;
      if (prev && prev !== ref.id) tx.delete(db().collection("exam_codes").doc(prev));
      tx.set(ref, { ...d, exp }); tx.set(owner, { ref: ref.id, exp });
      return true;
    });
    if (ok) return { code, exp };
  }
  throw new Error("Не удалось выдать код — попробуйте ещё раз");
}
/** Погасить код: сработает ровно один раз. */
export async function redeemCode(kind: CodeDoc["kind"], tenantId: string, code: string): Promise<CodeDoc | null> {
  const ref = db().collection("exam_codes").doc(await codeId(kind, kind === "proctor" ? tenantId : "", code));
  return db().runTransaction(async tx => {
    const d = (await tx.get(ref)).data() as CodeDoc | undefined;
    if (!d) return null;
    tx.delete(ref);
    return d.exp > Date.now() && d.kind === kind ? d : null;
  });
}

// ── Лента и сигнал ──────────────────────────────────────────────────────

export const emptyLive = (examId: string): LiveDoc => ({
  examId, lastSeen: 0, instance: "", app: "", platform: "", qid: "", qNo: 0, answered: 0, marked: 0, battery: null, charging: null, camera: "none",
  counts: zeroCounts(), lastEvent: null, callAt: null, cmd: null, alertAt: 0, backupAt: 0,
});
/** Добавить события в ленту. Переполнилась — выпадают старые мелкие, серьёзные остаются. */
export function mergeEvents(old: SessionEvent[] | undefined, add: SessionEvent[]): SessionEvent[] {
  const all = [...(old || []), ...add].sort((a, b) => a.at - b.at);
  if (all.length <= MAX_EVENTS) return all;
  let extra = all.length - MAX_EVENTS;
  const kept = all.filter(e => !(extra > 0 && (e.s === "LOW" || e.s === "INFO") && extra--));
  return kept.slice(-MAX_EVENTS);
}
/** Запись о событии со стороны сервера (пауза, перенос, экстренный код…). */
export async function addEvents(t: string, attemptId: string, examId: string, events: SessionEvent[]): Promise<void> {
  if (!events.length) return;
  await db().runTransaction(async tx => {
    const [ts, ls] = [await tx.get(teleRef(t, attemptId)), await tx.get(liveRef(t, attemptId))];
    tx.set(teleRef(t, attemptId), { attemptId, ...(examId ? { examId } : {}), events: mergeEvents((ts.data() as Telemetry)?.events, events), updatedAt: Date.now() }, { merge: true });
    const l = ls.data() as LiveDoc | undefined;
    if (l) tx.update(ls.ref, { counts: countEvents(events, l.counts), lastEvent: events[events.length - 1] });
  }).catch(e => console.warn("[exam-events]", e?.message));
}

/** Время раздела с учётом обрыва: вернуть потерянное или встать на паузу до проктора. */
export function applyGap(a: Attempt, live: Pick<LiveDoc, "lastSeen"> | undefined, exam: Exam, now: number, away: boolean): { patch: Record<string, unknown>; event: SessionEvent | null; sections?: Attempt["sections"]; pause?: AttemptPause } {
  const cur = a.sections[a.current];
  // away — программа работала, но ученик ушёл с её окна: время не возвращаем.
  if (a.status !== "in_progress" || a.pause || !cur?.deadline || !live?.lastSeen || away) return { patch: {}, event: null };
  const g = linkGap({ lastSeen: live.lastSeen, now, deadline: cur.deadline, drops: a.drops || 0, lostMs: a.lostMs || 0, link: securityOf(exam.settings).link });
  if (g.lost === false) return { patch: {}, event: null };
  const event: SessionEvent = { t: "LINK_LOST", s: "LOW", at: live.lastSeen, ms: g.gap };
  const patch: Record<string, unknown> = { drops: g.drops, lostMs: g.lostMs };
  if (g.hold) { const pause: AttemptPause = { at: live.lastSeen, reason: "link", hold: true }; return { patch: { ...patch, pause }, event, pause }; }
  const sections = a.sections.map((s, i) => (i === a.current ? { ...s, deadline: s.deadline! + g.gap } : s));
  return { patch: { ...patch, sections }, event, sections };
}

/** Сколько ещё ждать молчащую или стоящую работу, прежде чем сдать её; ≤ 0 — пора. Null — ждать нечего. */
export function waitLeft(a: Attempt, live: Pick<LiveDoc, "lastSeen"> | undefined, exam: Exam, now: number): { left: number; from: number } | null {
  const link = securityOf(exam.settings).link;
  if (a.pause) return { left: a.pause.at + (a.pause.reason === "link" ? link.waitMinutes * 60_000 : PROCTOR_WAIT_MS) - now, from: a.pause.at };
  const dl = a.sections[a.current]?.deadline;
  if (link.pause && live?.lastSeen && dl && now - live.lastSeen > LOST_MS && live.lastSeen + LOST_MS < dl) return { left: live.lastSeen + link.waitMinutes * 60_000 - now, from: live.lastSeen };
  return null;
}

/** Поставить паузу. Ученик без связи — пауза с последнего сигнала. */
export async function pauseAttempt(t: string, id: string, reason: AttemptPause["reason"], by: string): Promise<{ error?: string }> {
  const now = Date.now();
  const r = await db().runTransaction(async tx => {
    const ref = tcol(t, "exam_attempts").doc(id);
    const [s, l] = [await tx.get(ref), await tx.get(liveRef(t, id))];
    const a = s.data() as Attempt | undefined;
    if (!a || a.status !== "in_progress") return { error: "Работа уже не идёт" };
    if (a.pause) { if (a.pause.reason === "link") { tx.update(ref, { pause: { ...a.pause, reason, by, hold: true } }); return {}; } return { error: "Работа уже на паузе" }; }
    const dl = a.sections[a.current]?.deadline;
    if (!dl) return { error: "Тест ещё не начат" };
    const seen = (l.data() as LiveDoc | undefined)?.lastSeen || 0;
    const at = seen && now - seen > LOST_MS ? Math.min(seen, dl) : Math.min(now, dl);
    tx.update(ref, { pause: { at, reason, by, hold: true } });
    return {};
  });
  if (!r.error) { await addEvents(t, id, "", [{ t: reason === "emergency" ? "EMERGENCY" : "PAUSE", s: "INFO", at: now, d: by }]).catch(() => {}); await bumpSignal(id); }
  return r;
}
/** Продолжить: срок раздела сдвигается ровно на время паузы, счёт обрывов начинается заново. */
export async function resumeAttempt(t: string, id: string, by: string): Promise<{ error?: string }> {
  const now = Date.now(); let ms = 0;
  const r = await db().runTransaction(async tx => {
    const ref = tcol(t, "exam_attempts").doc(id);
    const [s, l] = [await tx.get(ref), await tx.get(liveRef(t, id))];
    const a = s.data() as Attempt | undefined;
    if (!a || a.status !== "in_progress") return { error: "Работа уже не идёт" };
    if (!a.pause) return { error: "Работа не на паузе" };
    ms = Math.max(0, now - a.pause.at);
    const sections = a.sections.map((x, i) => (i === a.current && x.deadline ? { ...x, deadline: x.deadline + ms } : x));
    tx.update(ref, { sections, pause: null, drops: 0, lostMs: 0 });
    // Ученик ещё без связи: его обрыв считается уже от этой минуты, а не дважды.
    if (l.exists) tx.update(l.ref, { lastSeen: now });
    return {};
  });
  if (!r.error) { await addEvents(t, id, "", [{ t: "RESUME", s: "INFO", at: now, ms, d: by }]).catch(() => {}); await bumpSignal(id); }
  return r;
}

export async function sendCommand(t: string, id: string, examId: string, kind: LiveCommand["kind"], by: string, text = ""): Promise<void> {
  const now = Date.now();
  const cmd: LiveCommand = { id: randomBytes(6).toString("hex"), kind, at: now, by, ...(text ? { text } : {}) };
  await liveRef(t, id).set({ ...((await liveRef(t, id).get()).exists ? {} : emptyLive(examId)), cmd }, { merge: true });
  await addEvents(t, id, examId, [{ t: kind === "message" ? "MESSAGE" : "RESTART", s: "INFO", at: now, d: kind === "message" ? text : by }]);
  await bumpSignal(id);
}

// ── Копии ответов ───────────────────────────────────────────────────────

export const BACKUP_MS = 5 * 60_000;
const MAX_BACKUPS = 60;
export interface BackupDoc { attemptId: string; examId: string; at: number; reason: string; by: string; current: number; status: string; answered: number; answers: Record<string, string>; overrides?: Record<string, number> }
export async function backupAttempt(t: string, a: Attempt, reason: string, by = "", answers = a.answers): Promise<void> {
  try {
    const answered = Object.values(answers || {}).filter(v => String(v ?? "").trim()).length;
    if (!answered) return;
    const doc: BackupDoc = { attemptId: a.id, examId: a.examId, at: Date.now(), reason, by, current: a.current, status: a.status, answered, answers, overrides: a.review?.overrides || {} };
    await tcol(t, "exam_backups").add(doc);
    const all = await tcol(t, "exam_backups").where("attemptId", "==", a.id).select("at").get();
    if (all.size > MAX_BACKUPS) {
      const b = db().batch();
      all.docs.sort((x, y) => x.data().at - y.data().at).slice(0, all.size - MAX_BACKUPS).forEach(d => b.delete(d.ref));
      await b.commit();
    }
  } catch (e: any) { console.warn("[exam-backup]", e?.message); }
}

// ── Уведомления прокторам ───────────────────────────────────────────────

const staffCache = new Map<string, { at: number; list: { uid: string; level: AlertLevel }[] }>();
async function proctors(t: string) {
  const c = staffCache.get(t);
  if (c && Date.now() - c.at < 60_000) return c.list;
  const people = await membersWith(db(), t, ["tests:manage", "tests:review"]);
  const snaps = people.length ? await db().getAll(...people.map(p => db().collection(PREFS).doc(prefsId(t, p.uid)))) : [];
  const list = people.map((p, i) => ({ uid: p.uid, level: sanitizeAlertLevel(snaps[i]?.data()?.proctorLevel) }));
  staffCache.set(t, { at: Date.now(), list });
  return list;
}
export const forgetProctors = (t: string) => staffCache.delete(t);

/** Нарушение или вызов проктора — тем, у кого порог это пропускает. Одна запись на ученика: последнее событие. */
export async function alertProctors(t: string, a: Attempt, events: SessionEvent[]): Promise<void> {
  const call = events.some(e => e.t === "CALL");
  const top = call ? "HIGH" : topSeverity(events);
  if (top === "INFO") return;
  const to = (await proctors(t)).filter(p => alertWanted(p.level, top)).map(p => p.uid);
  if (!to.length) return;
  const main = events.find(e => (call ? e.t === "CALL" : e.s === top))!;
  await deliver({
    tenantId: t, event: "exam.proctoring", uids: to, type: "exam", title: call ? "Ученик зовёт проктора" : "Нарушение на экзамене",
    body: [a.student.name, [EVENT_LABEL[main.t] || main.t, main.d].filter(Boolean).join(": "), a.examTitle].filter(Boolean).join(" · "),
    url: `/workspace/${t}/exams?tab=live&exam=${a.examId}&student=${a.id}`, docId: u => `proctor_${a.id}_${u}`,
    extra: { severity: top, attemptId: a.id }, quietIfUnread: true,
  });
}

export const bumpAttempt = (t: string, a: Attempt) => bumpLive(t, a.applicantId ? ["exams", "admissions"] : ["exams"], a.applicantId || a.id);
export { F as FieldValue };
