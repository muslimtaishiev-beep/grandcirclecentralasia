import { Router } from "express";
import admin from "firebase-admin";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "crypto";
import { sendTelegram, telegramConfig, tgCall } from "../server/telegram.js";
import { edit, review, view } from "./examRoutes.js";
import { requireFirebaseAuth } from "./authRoutes.js";
import { applyAction, bankFor, checkIds, examHistory, loadAttempt, loadExam, newLinkCode, publishedNow, saveVersion } from "./examAdminRoutes.js";
import { byToken, resolve } from "./examPublicRoutes.js";
import { liveOnWrite } from "../server/live.js";
import { PREFS, prefsId } from "../server/notify.js";
import { sanitizePrefs, wantsEvent } from "../shared/notifyEvents.js";
import { addEvents, alertProctors, appOf, backupAttempt, bumpAttempt, emptyLive, examSecrets, forgetProctors, issueCode, liveRef, offlineCode, redeemCode, tcol, teleRef, type BackupDoc, type LiveDoc } from "../server/examSession.js";
import { sanitizeAlertLevel, type SessionEvent } from "../shared/examSecurity.js";
import { buildInsights, type Telemetry } from "../shared/examTelemetry.js";
import { gradeAttempt, sanitizeSections, sanitizeSettings, type Attempt, type Exam } from "../shared/examRun.js";
import { DISCIPLINE_CODE, isQuestionType, normalizeLevels, QUESTION_ID, sanitizeContent, validateQuestion, type BankQuestion } from "../shared/exams.js";

/**
 * «Экзамены»: рабочее место проктора — временные коды, перенос работы,
 * лента и метрики, копии ответов, версии и файлы экзаменов.
 *
 * Проктор — любой с правом «Проверка и прокторинг» или на управление
 * тестами; отдельной должности нет.
 */
const router = Router();
const db = () => admin.firestore();
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const fail = (res: any, status: number, error: string, extra: object = {}) => res.status(status).json({ success: false, error, ...extra });
const oops = (res: any, e: any) => { console.error("[exam-proctor]", e?.message || e); return fail(res, 500, "Ошибка сервера — попробуйте ещё раз"); };
const person = (req: any) => ({ uid: str(req.user?.uid, 128), name: str(req.user?.name || req.user?.email || "Сотрудник", 120) });

router.use("/:tenantId/exams-import", liveOnWrite(["exams"]));

// ── Коды ────────────────────────────────────────────────────────────────

/** Личный временный код: проктор вводит его на компьютере ученика. */
router.post("/:tenantId/proctor/code", ...review, async (req: any, res: any) => {
  try { return res.json({ success: true, ...(await issueCode({ kind: "proctor", tenantId: req.params.tenantId, ...person(req) })), now: Date.now() }); }
  catch (e) { return oops(res, e); }
});

/** Перенести работу: одноразовый код, который ученик вводит на другом компьютере. */
router.post("/:tenantId/attempts/:aid/transfer", ...review, checkIds, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId;
    const a = await loadAttempt(t, req.params.aid);
    if (!a) return fail(res, 404, "Работа не найдена");
    if (a.status !== "in_progress") return fail(res, 409, "Работа уже не идёт");
    const exam = await loadExam(t, a.examId);
    if (!exam) return fail(res, 404, "Экзамен не найден");
    const c = await issueCode({ kind: "transfer", tenantId: t, ...person(req), attemptId: a.id, examCode: exam.code });
    await examHistory(t, req, { examId: a.examId, attemptId: a.id, action: "Код переноса на другой компьютер", detail: a.student?.name || "" });
    return res.json({ success: true, ...c, now: Date.now() });
  } catch (e) { return oops(res, e); }
});

/** Код снятия блокировки, который действует без интернета. */
router.post("/:tenantId/attempts/:aid/offline-code", ...review, checkIds, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId;
    const a = await loadAttempt(t, req.params.aid);
    if (!a) return fail(res, 404, "Работа не найдена");
    await examHistory(t, req, { examId: a.examId, attemptId: a.id, action: "Показан код снятия блокировки без интернета", detail: a.student?.name || "" });
    return res.json({ success: true, code: await offlineCode(a.id) });
  } catch (e) { return oops(res, e); }
});

// ── Порог уведомлений ───────────────────────────────────────────────────

router.get("/:tenantId/proctor/prefs", ...review, async (req: any, res: any) => {
  try {
    const d = (await db().collection(PREFS).doc(prefsId(req.params.tenantId, req.user.uid)).get()).data();
    return res.json({ success: true, level: wantsEvent(sanitizePrefs(d?.prefs), "exam.proctoring") ? sanitizeAlertLevel(d?.proctorLevel) : "OFF", sound: d?.proctorSound !== false });
  } catch (e) { return oops(res, e); }
});
router.put("/:tenantId/proctor/prefs", ...review, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId;
    const ref = db().collection(PREFS).doc(prefsId(t, req.user.uid));
    const level = sanitizeAlertLevel(req.body?.level);
    // «Выключены» здесь и выключатель в профиле — одна настройка; порог при этом помнится.
    const prefs = { ...sanitizePrefs((await ref.get()).data()?.prefs) }; delete prefs["exam.proctoring"];
    if (wantsEvent(null, "exam.proctoring") !== (level !== "OFF")) prefs["exam.proctoring"] = level !== "OFF";
    const fields = { tenantId: t, uid: req.user.uid, prefs, proctorSound: req.body?.sound !== false, updatedAt: Date.now(), ...(level !== "OFF" ? { proctorLevel: level } : {}) };
    await ref.set(fields, { mergeFields: Object.keys(fields) });
    forgetProctors(t);
    return res.json({ success: true });
  } catch (e) { return oops(res, e); }
});

// ── Лента, метрики, аналитика ───────────────────────────────────────────

router.get("/:tenantId/attempts/:aid/timeline", ...review, checkIds, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId, id = String(req.params.aid);
    const [ts, ls] = await db().getAll(teleRef(t, id), liveRef(t, id));
    const x = (ts.data() || {}) as Partial<Telemetry>; const l = ls.data() as LiveDoc | undefined;
    return res.json({ success: true, events: x.events || [], q: x.q || {}, live: l ? { lastSeen: l.lastSeen, app: l.app, platform: l.platform, qid: l.qid, qNo: l.qNo, answered: l.answered, marked: l.marked, battery: l.battery, charging: l.charging, camera: l.camera, counts: l.counts } : null, now: Date.now() });
  } catch (e) { return oops(res, e); }
});

/** Последние кадры камер: ?ids=a,b. Кадр сданной или давно молчащей работы не показывается и стирается. */
router.get("/:tenantId/frames", ...review, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId;
    const ids = [...new Set(String(req.query.ids || "").split(",").filter(x => /^[\w-]{4,64}$/.test(x)))].slice(0, 60);
    if (!ids.length) return res.json({ success: true, frames: {}, now: Date.now() });
    const [fs, as] = await Promise.all([db().getAll(...ids.map(id => tcol(t, "exam_frames").doc(id))), db().getAll(...ids.map(id => tcol(t, "exam_attempts").doc(id)), { fieldMask: ["status"] })]);
    const frames: Record<string, { at: number; dataUrl: string }> = {};
    for (const [i, d] of fs.entries()) {
      if (!d.exists) continue;
      if (as[i].data()?.status !== "in_progress") { void d.ref.delete().catch(() => {}); continue; }
      frames[d.id] = { at: d.data()!.at, dataUrl: d.data()!.dataUrl };
    }
    return res.json({ success: true, frames, now: Date.now() });
  } catch (e) { return oops(res, e); }
});

/** Сводка по экзамену: время и правки по вопросам, внимание по каждому, похожие работы. */
router.get("/:tenantId/exams/:id/insights", ...review, checkIds, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId;
    const snap = await tcol(t, "exam_attempts").where("examId", "==", String(req.params.id)).select("student", "status", "superseded", "result", "examId").get();
    const level = str(req.query.level, 60);
    const attempts = snap.docs.map(d => ({ ...(d.data() as Attempt), id: d.id })).filter(a => !level || a.student?.level === level);
    const tele = new Map<string, Telemetry>();
    for (let i = 0; i < attempts.length; i += 100) {
      for (const d of await db().getAll(...attempts.slice(i, i + 100).map(a => teleRef(t, a.id)))) if (d.exists) tele.set(d.id, d.data() as Telemetry);
    }
    return res.json({ success: true, insights: buildInsights(attempts, tele) });
  } catch (e) { return oops(res, e); }
});

// ── Копии ответов ───────────────────────────────────────────────────────

router.get("/:tenantId/attempts/:aid/backups", ...review, checkIds, async (req: any, res: any) => {
  try {
    const snap = await tcol(req.params.tenantId, "exam_backups").where("attemptId", "==", String(req.params.aid)).get();
    const rows = snap.docs.map(d => { const { answers: _a, overrides: _o, ...x } = d.data() as BackupDoc; return { id: d.id, ...x }; }).sort((a, b) => b.at - a.at);
    return res.json({ success: true, rows });
  } catch (e) { return oops(res, e); }
});

/** Файл, который программа ученика сохранила без интернета: { payload, sig }. Подпись — токеном работы. */
router.post("/:tenantId/exams/:id/import-work", ...review, checkIds, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId;
    const payload = String(req.body?.payload || ""), sig = String(req.body?.sig || "");
    if (!payload || payload.length > 1_500_000 || !/^[a-f0-9]{64}$/.test(sig)) return fail(res, 400, "Это не файл работы");
    let x: any; try { x = JSON.parse(payload); } catch { return fail(res, 400, "Файл повреждён"); }
    const snap = await tcol(t, "exam_attempts").where("examId", "==", String(req.params.id)).where("shortId", "==", str(x?.shortId, 10)).limit(1).get();
    if (snap.empty) return fail(res, 404, "Работа с этим номером в экзамене не найдена");
    const a = { ...(snap.docs[0].data() as any), id: snap.docs[0].id } as Attempt & { token: string; movedTokens?: string[]; questions: Record<string, any> };
    const ok = [a.token, ...(a.movedTokens || [])].filter(Boolean).some(k => timingSafeEqual(createHmac("sha256", k).update(payload).digest(), Buffer.from(sig, "hex")));
    if (!ok) return fail(res, 400, "Файл изменён или принадлежит другой работе — загрузить нельзя");
    if (a.status === "annulled") return fail(res, 409, "Работа аннулирована");
    if (await publishedNow(t, a)) return fail(res, 409, "Результаты опубликованы — сначала снимите публикацию");
    await backupAttempt(t, a, "Перед загрузкой файла", person(req).name);
    const answers = { ...a.answers }; let n = 0;
    for (const [k, v] of Object.entries(x.answers || {})) {
      if (!Object.prototype.hasOwnProperty.call(a.questions, k)) continue;
      const s = String(v ?? "").slice(0, 2000);
      if (s.trim() && answers[k] !== s) { answers[k] = s; n++; }
    }
    const exam = await loadExam(t, a.examId);
    await snap.docs[0].ref.update({ answers, ...(a.status === "finished" && exam ? { result: gradeAttempt(a.sections, a.questions, answers, exam.settings, a.review?.overrides || {}) } : {}) });
    await addEvents(t, a.id, a.examId, [{ t: "FILE", s: "MEDIUM", at: Date.now(), d: `изменилось ответов: ${n}, файл от ${new Date(Number(x.at) || 0).toISOString().slice(0, 16).replace("T", " ")} UTC` }]);
    await examHistory(t, req, { examId: a.examId, attemptId: a.id, action: "Ответы загружены из файла", detail: `${a.student?.name || ""} · изменилось ${n}` });
    await bumpAttempt(t, a);
    return res.json({ success: true, name: a.student?.name || "", changed: n, attemptId: a.id });
  } catch (e) { return oops(res, e); }
});

// ── Версии и файлы экзамена ─────────────────────────────────────────────

router.get("/:tenantId/exams/:id/versions", ...view, checkIds, async (req: any, res: any) => {
  try {
    const snap = await tcol(req.params.tenantId, "exam_versions").where("examId", "==", String(req.params.id)).get();
    const rows = snap.docs.map(d => { const x = d.data(); return { id: d.id, at: x.at, by: x.by, title: x.title, sections: (x.sections || []).length, minutes: (x.sections || []).reduce((n: number, s: any, i: number) => n + (i > 0 && s.joinPrev ? 0 : Number(s.minutes) || 0), 0) }; }).sort((a, b) => b.at - a.at);
    return res.json({ success: true, rows });
  } catch (e) { return oops(res, e); }
});
router.post("/:tenantId/exams/:id/versions/:vid/restore", ...edit, checkIds, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId;
    const exam = await loadExam(t, req.params.id);
    if (!exam) return fail(res, 404, "Экзамен не найден");
    if (exam.archived) return fail(res, 409, "Экзамен в архиве — сначала верните его");
    const v = /^[\w-]{4,64}$/.test(String(req.params.vid)) ? (await tcol(t, "exam_versions").doc(String(req.params.vid)).get()).data() : null;
    if (!v || v.examId !== exam.id) return fail(res, 404, "Версия не найдена");
    await saveVersion(t, exam, person(req).name);
    await tcol(t, "exams").doc(exam.id).update(JSON.parse(JSON.stringify({ title: str(v.title, 120) || exam.title, description: str(v.description, 1000), group: str(v.group, 80), sections: sanitizeSections(v.sections), settings: sanitizeSettings(v.settings), updatedAt: Date.now() })));
    await examHistory(t, req, { examId: exam.id, action: "Возвращена версия", detail: `от ${new Date(v.at).toISOString().slice(0, 16).replace("T", " ")} UTC` });
    return res.json({ success: true });
  } catch (e) { return oops(res, e); }
});

const FILE_KIND = "studyfree-exam";
/** Экзамен файлом: настройки и вопросы вместе с ключами. */
router.get("/:tenantId/exams/:id/export", ...edit, checkIds, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId;
    const exam = await loadExam(t, req.params.id);
    if (!exam) return fail(res, 404, "Экзамен не найден");
    const codes = [...new Set(exam.sections.map(s => s.disciplineId))];
    const [bank, ds] = await Promise.all([bankFor(t, codes), codes.length ? db().getAll(...codes.map(c => tcol(t, "exam_disciplines").doc(c))) : Promise.resolve([])]);
    const { title, description, group, sections, settings } = exam;
    await examHistory(t, req, { examId: exam.id, action: "Экзамен выгружен в файл", detail: `вопросов: ${bank.length}` });
    return res.json({
      success: true, file: {
        kind: FILE_KIND, v: 1, at: Date.now(), exam: { title, description, group, sections, settings },
        disciplines: ds.filter(d => d.exists).map(d => ({ code: d.id, name: d.data()?.name || d.id })),
        questions: bank.map(({ tenantId: _t, createdAt: _c, updatedAt: _u, updatedBy: _b, source: _s, ...q }) => q),
      },
    });
  } catch (e) { return oops(res, e); }
});
/** Восстановить экзамен из файла: новый черновик; недостающие вопросы возвращаются в банк, имеющиеся не трогаются. */
router.post("/:tenantId/exams-import", ...edit, async (req: any, res: any) => {
  try {
    const t = req.params.tenantId; const f = req.body?.file; const now = Date.now(); const me = person(req);
    if (f?.kind !== FILE_KIND || !f.exam || !Array.isArray(f.questions)) return fail(res, 400, "Это не файл экзамена");
    const qs = (f.questions as any[]).slice(0, 5000).flatMap(q => {
      const m = QUESTION_ID.exec(String(q?.id)); if (!m || !isQuestionType(q.type)) return [];
      const base = {
        ...sanitizeContent(q.type, q), id: q.id as string, tenantId: t, disciplineId: m[1], number: Number(m[2]), levels: normalizeLevels(q.levels), topic: str(q.topic, 160),
        difficulty: [1, 2, 3].includes(q.difficulty) ? q.difficulty : 2, type: q.type, points: Number(q.points) > 0 ? Math.min(100, Number(q.points)) : 1, answer: String(q.answer ?? "").slice(0, 2000), active: q.active !== false,
        ...(Number.isFinite(q.order) ? { order: q.order } : {}), createdAt: now, updatedAt: now, updatedBy: me.name,
      } as BankQuestion;
      // Копия не теряет вопросы: недописанный возвращается выключенным.
      return [validateQuestion(base).some(i => i.level === "error") ? { ...base, active: false } : base];
    });
    const have = new Set<string>();
    for (let i = 0; i < qs.length; i += 300) for (const d of await db().getAll(...qs.slice(i, i + 300).map(q => tcol(t, "exam_bank").doc(q.id)))) if (d.exists) have.add(d.id);
    const add = qs.filter(q => !have.has(q.id));
    const names = new Map<string, string>((Array.isArray(f.disciplines) ? f.disciplines : []).map((d: any) => [str(d?.code, 8).toUpperCase(), str(d?.name, 80)]));
    for (const code of new Set(qs.map(q => q.disciplineId))) {
      if (!DISCIPLINE_CODE.test(code)) continue;
      const max = Math.max(0, ...qs.filter(q => q.disciplineId === code).map(q => q.number));
      const ref = tcol(t, "exam_disciplines").doc(code);
      // Счётчик номеров не должен отстать от вернувшихся вопросов.
      await db().runTransaction(async tx => {
        const d = await tx.get(ref);
        if (!d.exists) tx.set(ref, { code, name: names.get(code) || code, description: "", nextNumber: max + 1, createdAt: now, updatedAt: now });
        else if ((Number(d.data()?.nextNumber) || 1) <= max) tx.update(ref, { nextNumber: max + 1, updatedAt: now });
      });
    }
    for (let i = 0; i < add.length; i += 400) { const b = db().batch(); for (const q of add.slice(i, i + 400)) b.set(tcol(t, "exam_bank").doc(q.id), JSON.parse(JSON.stringify(q))); await b.commit(); }
    const ref = tcol(t, "exams").doc(), code = await newLinkCode();
    const exam: Exam = {
      id: ref.id, tenantId: t, code, title: `${str(f.exam.title, 100) || "Экзамен"} (из файла)`, description: str(f.exam.description, 1000), group: str(f.exam.group, 80),
      status: "draft", sections: sanitizeSections(f.exam.sections), settings: sanitizeSettings(f.exam.settings), createdAt: now, updatedAt: now, createdBy: me.name,
    };
    const b = db().batch();
    b.create(ref, JSON.parse(JSON.stringify(exam))); b.create(db().collection("exam_links").doc(code), { tenantId: t, examId: ref.id, createdAt: now });
    await b.commit();
    await examHistory(t, req, { examId: ref.id, action: "Восстановлен из файла", detail: `вопросов добавлено: ${add.length}, уже были: ${have.size}` });
    return res.json({ success: true, id: ref.id, added: add.length, kept: have.size, skipped: f.questions.length - qs.length });
  } catch (e) { return oops(res, e); }
});

export default router;

// ── Экстренная остановка: на компьютере ученика, без входа сотрудника ───

/**
 * Проктор вводит временный код в окне теста. Код гасится сразу и даёт
 * разрешение на 3 минуты: пауза, перезапуск, завершить, дисквалифицировать,
 * снять блокировку. Ошибки считаются в самой работе — перезагрузка
 * страницы счётчик не сбрасывает.
 */
export const examEmergencyRoutes = Router();
const GRANT_MS = 3 * 60_000, TRIES = 5, TRY_WINDOW = 10 * 60_000;
const hash = (v: string) => createHash("sha256").update(v).digest("hex");

async function running(req: any, res: any) {
  const r = await resolve(String(req.params.code).toUpperCase());
  if ("error" in r) { fail(res, r.status, r.error); return null; }
  const a = await byToken(r.exam.tenantId, str(req.body?.token, 80));
  if (!a || a.examId !== r.exam.id) { fail(res, 404, "Работа не найдена"); return null; }
  return { t: r.exam.tenantId, exam: r.exam, a };
}
examEmergencyRoutes.post("/:code/emergency", async (req: any, res: any) => {
  try {
    const x = await running(req, res); if (!x) return;
    const { t, a } = x; const ref = liveRef(t, a.id); const now = Date.now();
    // Попытка записывается до проверки кода: одновременные запросы не обходят предел.
    const left = await db().runTransaction(async tx => {
      const l = (await tx.get(ref)).data() as LiveDoc | undefined;
      const b = l?.badPin && l.badPin.until > now ? l.badPin : { n: 0, until: now + TRY_WINDOW };
      if (b.n >= TRIES) return -Math.ceil((b.until - now) / 60_000);
      tx.set(ref, { ...(l ? {} : emptyLive(a.examId)), badPin: { n: b.n + 1, until: b.until } }, { merge: true });
      return TRIES - b.n - 1;
    });
    if (left < 0) return fail(res, 429, `Слишком много неверных кодов. Попробуйте через ${-left} мин.`);
    const pin = str(req.body?.pin, 12).replace(/\D/g, "");
    const c = pin.length === 6 ? await redeemCode("proctor", t, pin) : null;
    if (!c) {
      const ev: SessionEvent = { t: "BAD_PIN", s: "MEDIUM", at: now };
      await addEvents(t, a.id, a.examId, [ev]); await alertProctors(t, a, [ev]);
      return fail(res, 403, left ? "Код не подошёл" : "Код не подошёл. Попытки закончились, подождите 10 минут.");
    }
    const grant = randomBytes(24).toString("base64url");
    await ref.set({ badPin: admin.firestore.FieldValue.delete(), grant: { hash: hash(grant), until: now + GRANT_MS, uid: c.uid, name: c.name } }, { merge: true });
    await examHistory(t, { user: { uid: c.uid, name: c.name } }, { examId: a.examId, attemptId: a.id, action: "Экстренный доступ на компьютере ученика", detail: a.student?.name || "" });
    return res.json({ success: true, grant, name: c.name, paused: !!a.pause, status: a.status });
  } catch (e) { return oops(res, e); }
});
examEmergencyRoutes.post("/:code/emergency/act", async (req: any, res: any) => {
  try {
    const x = await running(req, res); if (!x) return;
    const { t, exam, a } = x; const ref = liveRef(t, a.id);
    const action = String(req.body?.action || "");
    if (!["pause", "resume", "restart", "finish", "annul", "unlock"].includes(action)) return fail(res, 400, "Неизвестное действие");
    const g = ((await ref.get()).data() as LiveDoc | undefined)?.grant;
    if (!g || g.until < Date.now() || g.hash !== hash(String(req.body?.grant || ""))) return fail(res, 403, "Время доступа вышло — введите новый код", { code: "grant" });
    const as = { user: { uid: g.uid, name: g.name }, canEdit: true, system: true, emergency: true };
    if (action === "unlock" || action === "restart") {
      // Блокировка снимается — время ученика при этом не идёт.
      if (action === "unlock" && a.status === "in_progress" && !a.pause && a.sections[a.current]?.deadline) { const r = await applyAction(t, as, a, exam, "pause", {}); if (r.error) return fail(res, r.error[0], r.error[1]); }
      await addEvents(t, a.id, a.examId, [{ t: action === "unlock" ? "UNLOCK" : "RESTART", s: "INFO", at: Date.now(), d: g.name }]);
      await examHistory(t, as, { examId: a.examId, attemptId: a.id, action: action === "unlock" ? "Блокировка снята на компьютере ученика" : "Перезапуск на компьютере ученика", detail: a.student?.name || "" });
    } else {
      const r = await applyAction(t, as, a, exam, action, { reason: str(req.body?.reason, 300) });
      if (r.error) return fail(res, r.error[0], r.error[1]);
    }
    await ref.update({ grant: null });
    await bumpAttempt(t, a);
    return res.json({ success: true });
  } catch (e) { return oops(res, e); }
});

// ── Приложение: вход сотрудника через браузер, ссылки на установку ──────

/**
 * Вход в приложение без пароля. Приложение показывает QR и число; сотрудник
 * подтверждает там, где уже вошёл: на сайте (телефон или браузер этого
 * компьютера) или в Telegram, привязанном к его аккаунту. Приложение забирает
 * вход один раз. Google внутри чужих программ вход запрещает — и не нужен.
 */
export const examAppRoutes = Router();
const LINK_MS = 10 * 60_000;
const links = () => db().collection("exam_app_links");
examAppRoutes.post("/login/start", async (req: any, res: any) => {
  try {
    const id = randomBytes(18).toString("base64url"), secret = randomBytes(24).toString("base64url");
    const check = String(100 + (randomBytes(2).readUInt16BE(0) % 900));
    const platform = String((await appOf(req))?.platform || "");
    await links().doc(id).create({ secret: hash(secret), check, exp: Date.now() + LINK_MS, uid: null, platform });
    const bot = (await telegramConfig().catch(() => null))?.username;
    return res.json({ success: true, id, secret, check, telegram: bot ? `https://t.me/${bot}?start=app_${id}` : null });
  } catch (e) { return oops(res, e); }
});
const linkDoc = async (id: unknown) => { const s = String(id || ""); return /^[\w-]{20,40}$/.test(s) ? links().doc(s).get() : null; };
examAppRoutes.get("/login/:id", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const d = (await linkDoc(req.params.id))?.data();
    if (!d || d.exp < Date.now() || d.uid) return fail(res, 404, "Запрос на вход устарел — начните заново в приложении");
    return res.json({ success: true, check: d.check });
  } catch (e) { return oops(res, e); }
});
examAppRoutes.post("/login/:id/approve", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const s = await linkDoc(req.params.id);
    const ok = s && await db().runTransaction(async tx => {
      const d = (await tx.get(s.ref)).data();
      if (!d || d.exp < Date.now() || d.uid || d.denied) return false;
      tx.update(s.ref, { uid: String(req.user.uid) }); return true;
    });
    return ok ? res.json({ success: true }) : fail(res, 404, "Запрос на вход устарел — начните заново в приложении");
  } catch (e) { return oops(res, e); }
});
examAppRoutes.post("/login/claim", async (req: any, res: any) => {
  try {
    const s = await linkDoc(req.body?.id);
    const uid = s && await db().runTransaction(async tx => {
      const d = (await tx.get(s.ref)).data();
      if (!d || d.denied || d.exp < Date.now() || d.secret !== hash(String(req.body?.secret || ""))) return null;
      if (d.uid) tx.delete(s.ref);
      return d.uid || "";
    });
    if (uid === null) return fail(res, 404, "Запрос на вход устарел");
    return res.json({ success: true, token: uid ? await admin.auth().createCustomToken(uid) : null });
  } catch (e) { return oops(res, e); }
});
/** Telegram: «/start app_…» — три числа на выбор, верное то, что на экране программы. Угадать чужой вход нельзя. */
export async function telegramAppLogin(id: string, uid: string | null, chatId: number) {
  const d = (await linkDoc(id))?.data();
  if (!d || d.exp < Date.now() || d.uid || d.denied) return sendTelegram(chatId, "Запрос устарел", "Откройте вход в приложении ещё раз.");
  if (!uid) return sendTelegram(chatId, "Telegram не привязан к аккаунту", "Войдите в приложение другим способом. Привязать: на сайте профиль → «Подключить Telegram».", "/login");
  const nums = new Set<string>([d.check]); while (nums.size < 3) nums.add(String(randomInt(100, 1000)));
  const row = [...nums].sort((a, b) => Number(a) - Number(b)).map(n => ({ text: n, data: `ax:${id}:${n}` }));
  const where = d.platform === "mac" ? " на Mac" : d.platform === "win" ? " на Windows" : "";
  return sendTelegram(chatId, "Вход в приложение для экзаменов", `Кто-то входит${where} под вашим аккаунтом. Если это вы, нажмите число, которое видите в приложении.`, undefined, [row, [{ text: "Это не я", data: `ax:${id}:no` }]]);
}
/** Нажатие числа. true — кнопка наша. */
export async function onAppLoginCallback(data: string, uid: string | null, cq: any): Promise<boolean> {
  const m = data.match(/^ax:([\w-]{20,40}):(\d{3}|no)$/); if (!m) return false;
  const answer = (text: string) => tgCall("answerCallbackQuery", { callback_query_id: cq.id, text });
  const s = uid ? await linkDoc(m[1]) : null;
  const out = s && await db().runTransaction(async tx => {
    const d = (await tx.get(s.ref)).data();
    if (!d || d.exp < Date.now() || d.uid || d.denied) return "old";
    // Одна попытка: неверное число закрывает запрос.
    if (m[2] !== d.check) { tx.update(s.ref, { denied: true }); return m[2] === "no" ? "no" : "wrong"; }
    tx.update(s.ref, { uid }); return "ok";
  });
  const text = out === "ok" ? "Вход подтверждён. Вернитесь в приложение." : out === "wrong" ? "Число не совпало, вход отменён." : out === "no" ? "Вход отменён." : "Запрос устарел.";
  await tgCall("editMessageText", { chat_id: cq.message?.chat?.id, message_id: cq.message?.message_id, text, reply_markup: { inline_keyboard: [] } });
  await answer(text);
  return true;
}
examAppRoutes.get("/ping", (_req: any, res: any) => res.json({ success: true, serverNow: Date.now() }));
/** Свежие установщики: запись server_secrets/exam_app.downloads. */
examAppRoutes.get("/downloads", async (_req: any, res: any) => {
  try {
    await examSecrets();
    const d = (await db().collection("server_secrets").doc("exam_app").get()).data()?.downloads || {};
    const url = (v: unknown) => (/^https:\/\//.test(String(v || "")) ? String(v) : null);
    return res.json({ success: true, version: str(d.version, 20) || null, macArm: url(d.macArm), macIntel: url(d.macIntel), win: url(d.win) });
  } catch (e) { return oops(res, e); }
});
