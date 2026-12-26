import { bumpLive } from "../server/live.js";
import { applicantForStudent, applyIntake, intakeFor, isAdmissionExam, notifyApplicantStep, notifyTested, readIntake, syncReferral } from "./admissionRoutes.js";
import { nameKey } from "../shared/applicantMatch.js";
import { splitIntake } from "../shared/candidateIntake.js";
import { gradeOf } from "../shared/questionnaires.js";
import type { Applicant } from "../shared/admissions.js";
import { notifyEvent } from "../server/notify.js";
import type { PermissionKey } from "../shared/permissions.js";
import { Router } from "express";
import admin from "firebase-admin";
import { createHash, randomBytes, randomInt } from "crypto";
import { checkTenantOpen } from "../server/tenantAccess.js";
import { pinMatches } from "../shared/pin.js";
import { tenantLogos } from "../shared/legal.js";
import { resolveLegalProfile } from "../shared/legal.js";
import { studentView, type BankQuestion } from "../shared/exams.js";
import { LEGAL_VERSION } from "../shared/legalDocs.js";
import { examResultView, examUsesPage } from "../server/examResults.js";
import {
  DECISION_LABEL, gradeAttempt, isWindowOpen, partResults, pickSectionQuestions, readExtra,
  type Attempt, type AttemptSection, type Exam, type FrozenQuestion,
} from "../shared/examRun.js";

import { isAnswerCorrect } from "../lib/scoringEngine.js";
import { BEAT_MS, countEvents, LOST_MS, normalizeCode, sanitizeEvents, securityOf, topSeverity, TRANSFER_LEN, type AttemptPause, type SessionEvent } from "../shared/examSecurity.js";
import { applyTrackDelta, emptyTrack, pushChange, type QuestionTrack, type Telemetry } from "../shared/examTelemetry.js";
import {
  alertProctors, appOf, applyGap, BACKUP_MS, backupAttempt, bumpAttempt, emptyLive, liveRef, mergeEvents, offlineProof, redeemCode, signalId, teleRef, waitLeft, addEvents, type LiveDoc,
} from "../server/examSession.js";

/**
 * «Экзамены»: страница ученика — без входа, по ссылке экзамена и PIN.
 *
 * Ученик получает секретный токен работы; ответы, сдача раздела и отчёт
 * прокторинга принимаются только с ним. (В прежнем срезе хватало знать
 * шестизначный номер — по нему можно было дописать ответы в чужую работу.)
 * Номер работы остаётся — по нему и фамилии ученик потом узнаёт результат.
 */
const router = Router();
const db = () => admin.firestore();
const col = (t: string, name: string) => db().collection("tenants").doc(t).collection(name);
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const fail = (res: any, status: number, error: string, extra: object = {}) => res.status(status).json({ success: false, error, ...extra });
/** Сбой сервера: подробности — в журнал, ученику — общее сообщение (ошибки Firestore раскрывают проект и поля). */
const oops = (res: any, e: any) => { console.error("[exam-public]", e?.message || e); return fail(res, 500, "Ошибка сервера — попробуйте ещё раз через минуту"); };
/** Запас на сеть: последний ответ, отправленный в последнюю секунду, не теряется. */
const GRACE_MS = 45_000;

export type Full = Attempt & { token: string; questions: Record<string, FrozenQuestion> };

export async function resolve(code: string): Promise<{ tenant: any; exam: Exam } | { error: string; status: number }> {
  if (!/^[A-Z0-9]{5,10}$/.test(code)) return { error: "Ссылка на экзамен неверна", status: 404 };
  const link = await db().collection("exam_links").doc(code).get();
  if (!link.exists) return { error: "Экзамен не найден", status: 404 };
  const { tenantId, examId } = link.data() as any;
  const gate = await checkTenantOpen(tenantId, "exams");
  if (!gate.ok) return { error: gate.error || "Экзамен недоступен", status: gate.status || 403 };
  const s = await col(tenantId, "exams").doc(examId).get();
  if (!s.exists || s.data()?.archived) return { error: "Экзамен не найден", status: 404 };
  if (s.data()?.settings?.paper === true) return { error: "Этот тест пишут на бумаге в школе — онлайн он не открывается", status: 409 };
  return { tenant: gate.tenant, exam: { ...(s.data() as Exam), id: s.id } };
}

/**
 * То же для частых запросов идущего теста (сигнал, ответы, кадр камеры):
 * настройки экзамена помнятся 10 секунд. Иначе сто учеников каждую секунду
 * заново читали бы одно и то же. Вход, старт и сдача раздела — всегда свежие.
 */
const hot = new Map<string, { at: number; v: ReturnType<typeof resolve> }>();
function resolveHot(code: string): ReturnType<typeof resolve> {
  const now = Date.now(), c = hot.get(code);
  if (c && now - c.at < 10_000) return c.v;
  if (hot.size > 500) hot.clear();
  const v = resolve(code);
  hot.set(code, { at: now, v });
  // Отказ и сбой не запоминаем.
  v.then(r => { if ("error" in r) hot.delete(code); }, () => hot.delete(code));
  return v;
}

const orgView = (t: any) => ({ id: str(t?.id, 80), name: str(t?.name, 120), consentText: str(t?.workspaceConfig?.registration?.consentText, 1200), ...tenantLogos(t) });

export async function byToken(t: string, token: string): Promise<Full | null> {
  if (!/^[\w-]{20,60}$/.test(token)) return null;
  const snap = await col(t, "exam_attempts").where("token", "==", token).limit(1).get();
  return snap.empty ? null : ({ ...(snap.docs[0].data() as Full), id: snap.docs[0].id });
}
/** Работа по токену не найдена: её перенесли на другой компьютер или она исчезла. */
async function lost(res: any, t: string, token: string) {
  if (/^[\w-]{20,60}$/.test(token)) {
    const moved = await col(t, "exam_attempts").where("movedTokens", "array-contains", token).limit(1).get();
    if (!moved.empty) return fail(res, 410, "Работа продолжается на другом компьютере", { code: "moved" });
  }
  return fail(res, 404, "Работа не найдена", { reset: true });
}
const NEED_APP = "Этот экзамен сдают в приложении. Откройте его на компьютере и введите код теста.";
/** Экзамен только в приложении, а запрос пришёл не из него. true — ответ уже отправлен. */
async function appMissing(exam: Exam, req: any, res: any): Promise<boolean> {
  if (securityOf(exam.settings).where !== "app" || (await appOf(req))) return false;
  fail(res, 403, NEED_APP, { code: "app_required" });
  return true;
}

/**
 * Сдать раздел `expected` и открыть следующий; после последнего — подсчёт.
 *
 * В транзакции и только если работа всё ещё на этом разделе: таймер
 * ученика, его нажатие и досдача со стороны менеджера могут прийти
 * одновременно, и без проверки раздел «перескакивал» через следующий.
 */
async function advance(t: string, exam: Exam, attemptId: string, expected: number, now = Date.now(), o: { force?: boolean } = {}): Promise<Full> {
  const ref = col(t, "exam_attempts").doc(attemptId);
  const out = await db().runTransaction(async tx => {
    const snap = await tx.get(ref);
    const a = { ...(snap.data() as Full), id: snap.id };
    // На паузе раздел не сдаётся: время стоит, и решает проктор.
    if (a.status !== "in_progress" || a.current !== expected || (a.pause && !o.force)) return { a, finished: false, changed: false };
    const sections = a.sections.map(s => ({ ...s }));
    const cur = sections[a.current];
    if (cur && !cur.finishedAt) cur.finishedAt = now;
    const next = a.current + 1;
    const patch: Partial<Full> = { sections, ...(a.pause ? { pause: null } : {}) };
    if (next < sections.length) {
      // Следующий раздел начинается в момент окончания предыдущего: ушедший
      // ученик досдаёт разделы цепочкой, а не получает свежий таймер.
      sections[next].startedAt = now;
      sections[next].deadline = now + sections[next].minutes * 60_000;
      patch.current = next;
    } else {
      patch.status = "finished";
      patch.finishedAt = now;
      patch.result = gradeAttempt(sections, a.questions, a.answers, exam.settings, a.review?.overrides || {});
    }
    tx.update(ref, JSON.parse(JSON.stringify(patch)));
    return { a: { ...a, ...patch } as Full, finished: patch.status === "finished", changed: true };
  });
  if (out.changed) {
    await bumpAttempt(t, out.a);
    await backupAttempt(t, out.a, `Сдан раздел «${out.a.sections[expected]?.title || expected + 1}»`);
    await addEvents(t, attemptId, exam.id, [{ t: "SECTION", s: "INFO", at: now, d: out.a.sections[expected]?.title || "" }]);
  }
  // Ученик сдал повторную попытку — прежняя больше не считается.
  if (out.finished) await supersedeOthers(t, out.a);
  // Без направления — экзаменаторам «Тест сдан», даже если работа сейчас сама попадёт в «Поступающие».
  const viaReferral = !!out.a.applicantId;
  if (out.finished) await notifyTested(t, out.a, exam);
  if (out.finished && !viaReferral) {
    const pct = out.a.result?.percent;
    await notifyEvent({
      tenantId: t, event: "exam.finished", perms: EXAM_STAFF, title: "Тест сдан", type: "exam",
      body: [out.a.student.name, exam.title, pct != null ? `${String(pct).replace(".", ",")}%` : ""].filter(Boolean).join(" · "),
      url: `/workspace/${t}/exams/${exam.id}`, docId: u => `exam_${attemptId}_${u}`,
    });
  }
  if (out.changed && !out.finished) await notifyTestStep(t, exam, out.a, "section", `часть ${expected + 1} из ${out.a.sections.length} · ${out.a.sections[expected]?.title || ""}`);
  return out.a;
}

const EXAM_STAFF: PermissionKey[] = ["tests:manage", "tests:review"];
/** Начал тест, закончил часть — поступающему через приём, остальным — тем, кто ведёт экзамены. */
async function notifyTestStep(t: string, exam: Exam, a: Full, step: "start" | "section", summary = "") {
  if (a.applicantId) return notifyApplicantStep(t, a.applicantId, step === "start" ? "test_start" : "section", summary);
  await notifyEvent({
    tenantId: t, event: step === "start" ? "exam.start" : "exam.section", perms: EXAM_STAFF, type: "exam",
    title: step === "start" ? "Начал тест" : "Закончил часть теста",
    body: [a.student.name, exam.title, summary].filter(Boolean).join(" · "),
    url: `/workspace/${t}/exams/${exam.id}`, docId: u => `exam_${a.id}_${u}`,
  });
}

export async function supersedeOthers(t: string, a: Full) {
  // Тот же человек — по ключу работы (по направлению он «a:карточка», а не ФИО+телефон) и по карточке поступающего:
  // вошёл ли он по QR или по общей ссылке, в зачёт идёт одна, последняя работа.
  const key = String((a as any).identity || identityKey(a.student));
  const q = col(t, "exam_attempts").where("examId", "==", a.examId);
  const [byKey, byCard] = await Promise.all([q.where("identity", "==", key).get(), a.applicantId ? q.where("applicantId", "==", a.applicantId).get() : null]);
  const docs = new Map([...byKey.docs, ...(byCard?.docs || [])].map(d => [d.id, d]));
  const b = db().batch(); let n = 0;
  for (const d of docs.values()) if (d.id !== a.id && d.data().status === "finished" && !d.data().superseded) { b.update(d.ref, { superseded: true, supersededBy: a.id }); n++; }
  if (n) await b.commit();
}

/**
 * Время раздела вышло, а ученик закрыл вкладку или пропала сеть: разделы
 * досдаются сами — по запросу ученика или при открытии списка менеджером.
 */
export async function finalizeIfExpired(t: string, exam: Exam, a0: Attempt, now = Date.now()): Promise<Attempt> {
  let a = a0 as Full;
  if (a.status !== "in_progress") return a;
  const due = a.pause || (a.sections[a.current]?.deadline && now > a.sections[a.current].deadline!);
  if (due) {
    // Пауза или пропавшая связь: время стоит. Ждём, сколько задано в экзамене, и сдаём с тем, что сохранено.
    const w = waitLeft(a, (await liveRef(t, a.id).get()).data() as LiveDoc | undefined, exam, now);
    if (w && w.left > 0) return a;
    if (w) {
      for (let guard = 0; guard < 25 && a.status === "in_progress"; guard++) a = await advance(t, exam, a.id, a.current, w.from, { force: true });
      return a;
    }
  }
  for (let guard = 0; guard < 25 && a.status === "in_progress"; guard++) {
    const cur = a.sections[a.current];
    if (!cur?.deadline || now <= cur.deadline + GRACE_MS) break;
    a = await advance(t, exam, a.id, a.current, cur.deadline);
  }
  return a;
}

const digits = (s: string) => s.replace(/\D/g, "");
/**
 * Счётчик неудачных попыток: PIN из 4 цифр с окном ±1 час (3 кода из 9000)
 * при общем лимите перебирался бы за пару минут, номер работы с фамилией —
 * за несколько часов. После 10 ошибок за 10 минут адрес ждёт до конца окна.
 * Память процесса: на нескольких экземплярах сервера защита частичная, но
 * перебор всё равно замедляется на порядки.
 */
const FAIL_WINDOW = 10 * 60_000, FAIL_LIMIT = 10;
const failures = new Map<string, { n: number; until: number }>();
/** Общий потолок неверных PIN с одного адреса (школьная сеть) за окно. */
const HALL_LIMIT = 150;
function blocked(key: string, limit = FAIL_LIMIT): number {
  const f = failures.get(key);
  if (!f || Date.now() > f.until) return 0;
  return f.n >= limit ? Math.ceil((f.until - Date.now()) / 60_000) : 0;
}
function fail1(key: string) {
  const f = failures.get(key);
  if (!f || Date.now() > f.until) failures.set(key, { n: 1, until: Date.now() + FAIL_WINDOW });
  else f.n++;
  if (failures.size > 50_000) for (const [k, v] of failures) if (Date.now() > v.until) failures.delete(k);
}

/**
 * Кто сдаёт: ФИО (порядок слов не важен) и, если спрашиваем, телефон.
 * Только по телефону было нельзя: кто знает номер одноклассника, мог
 * начать «его» работу (и заблокировать ему вход) или сдать пустую
 * пересдачу, которая заменяла его настоящую.
 */
const identityKey = (st: Attempt["student"]) => `${digits(st.phone).slice(-9) ? `p:${digits(st.phone).slice(-9)}|` : ""}n:${nameKey(st.name)}`;

/** То, что ученик видит про работу: без ключей и без чужих разделов. */
export function studentState(exam: Exam, a: Full) {
  // Раздел ещё не запущен (ждём фото) — вопросы не показываем.
  const cur = a.status === "in_progress" && a.sections[a.current]?.deadline ? a.sections[a.current] : null;
  // Поступающему результаты открывает администрация после обратной связи — по QR направления, не здесь.
  const showNow = a.status === "finished" && exam.settings.results.showToStudent === "immediately" && !a.applicantId;
  return {
    shortId: a.shortId,
    status: a.status,
    waitingStart: a.status === "in_progress" && !a.sections[a.current]?.deadline,
    student: { name: a.student.name },
    current: a.current,
    sections: a.sections.map(s => ({ id: s.id, title: s.title, minutes: s.minutes, count: s.questionIds.length, finished: !!s.finishedAt })),
    section: cur ? {
      id: cur.id, title: cur.title, deadline: cur.deadline,
      blocks: (cur.blocks || []).map(b => ({ title: b.title, first: b.questionIds[0] })),
      questions: cur.questionIds.map(id => a.questions[id]).filter(Boolean).map(q => studentView(q as unknown as BankQuestion)),
      answers: Object.fromEntries(cur.questionIds.filter(id => a.answers[id] !== undefined).map(id => [id, a.answers[id]])),
    } : null,
    result: showNow && a.result ? publicResult(exam, a) : null,
    /** Время стоит: сколько осталось у раздела и может ли продолжить только проктор. */
    pause: a.status === "in_progress" && a.pause ? { reason: a.pause.reason, hold: !!a.pause.hold, leftMs: Math.max(0, (a.sections[a.current]?.deadline || a.pause.at) - a.pause.at) } : null,
    serverNow: Date.now(),
  };
}

function publicResult(exam: Exam, a: Attempt) {
  const r = a.result!;
  const parts = partResults(r.sections, exam.settings.scoring);
  // Части нельзя смешивать — общий итог ученику не показываем вовсе.
  const hideTotal = parts.length > 0 && !!exam.settings.scoring.hideTotal;
  return {
    percent: r.percent, earned: r.earned, max: r.max, correct: r.correct, total: r.total,
    sections: r.sections, mark: hideTotal ? null : r.mark, band: hideTotal ? null : r.band, scaleLabel: hideTotal ? null : r.scaleLabel,
    parts: parts.map(p => ({ title: p.title, value: p.value })), hideTotal,
    topics: r.topics.slice(0, 30),
    group: exam.settings.results.groups.length ? a.group || null : null,
    decision: exam.settings.results.decisions && a.decision ? DECISION_LABEL[a.decision.value] : null,
    finishedAt: a.finishedAt,
  };
}

// ── Ручки ───────────────────────────────────────────────────────────────

router.get("/:code", async (req: any, res: any) => {
  try {
    const r = await resolve(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const { exam, tenant } = r;
    const now = Date.now();
    // Вступительный экзамен: вопросы ученику — из анкеты кандидата; по направлению — только недостающее.
    const ap = req.query.ref ? await referralApplicant(exam.tenantId, str(req.query.ref, 80)) : null;
    const intake = await intakeFor(exam.tenantId, exam, ap).catch(e => { console.warn("[exam] intake", e?.message); return null; });
    return res.json({
      success: true,
      org: orgView(tenant),
      exam: {
        intake,
        title: exam.title, description: exam.description,
        open: isWindowOpen(exam, now), status: exam.status,
        opensAt: exam.settings.access.opensAt, closesAt: exam.settings.access.closesAt,
        needPin: exam.settings.access.pinMode !== "none",
        registration: { ...exam.settings.registration, extra: extraFields(exam, !!intake) },
        proctoring: { enabled: exam.settings.proctoring.enabled, detectors: exam.settings.proctoring.detectors, tabSwitch: exam.settings.proctoring.tabSwitch },
        sections: exam.sections.map(s => ({ title: s.title, minutes: s.minutes })),
        resultsMode: exam.settings.results.showToStudent,
        // У экзаменов, сохранённых до появления настройки, её нет — по умолчанию по одному.
        layout: exam.settings.display?.layout === "list" ? "list" : "paged",
        security: securityOf(exam.settings),
      },
      inApp: !!(await appOf(req)), serverNow: now,
    });
  } catch (e: any) { return oops(res, e); }
});

/** Карточка поступающего по токену направления (null — не направление этой организации). */
async function referralApplicant(t: string, token: string): Promise<Applicant | null> {
  if (!/^[\w-]{20,60}$/.test(token)) return null;
  const l = (await db().collection("applicant_links").doc(token).get()).data() as { tenantId: string; applicantId: string; purpose: string } | undefined;
  if (!l || l.purpose !== "referral" || l.tenantId !== t) return null;
  const as = await col(t, "applicants").doc(l.applicantId).get();
  const ap: any = as.exists ? as.data() : null;
  return ap && ap.tokens?.referral === token && !ap.archived ? { ...ap, id: as.id } : null;
}
/** Поля «о себе» экзамена. Когда вопросы идут из анкеты кандидата, готовые поля (дата рождения, школа, родитель) не дублируются. */
const PRESET_IDS = new Set(["birthDate", "school", "studentPhone", "parentName", "parentPhone"]);
const extraFields = (exam: Exam, intake: boolean) => (exam.settings.registration.extra || []).filter(f => !intake || !PRESET_IDS.has(f.id));

/**
 * PIN аудитории. false — ответ уже отправлен (неверный PIN или перебор).
 * Вход по направлению проверяет тот же PIN: направление — пропуск на тест,
 * а не разрешение решать дома.
 */
function pinOk(exam: Exam, req: any, res: any): boolean {
  const acc = exam.settings.access; const t = exam.tenantId;
  const pin = str(req.body?.pin, 12).replace(/\D/g, "");
  // Весь зал выходит в сеть с одного адреса школы: лимит считаем по
  // устройству (метка из браузера) и отдельно — щедрый общий на адрес,
  // чтобы ошибки одного ученика не запирали остальных, а перебор с одного
  // адреса со сменой меток всё равно упирался в потолок.
  const device = /^[\w-]{8,64}$/.test(String(req.body?.device || "")) ? String(req.body.device) : "none";
  const pinKey = `pin:${exam.id}:${req.ip}:${device}`;
  const hallKey = `pinhall:${exam.id}:${req.ip}`;
  const wait = blocked(pinKey) || blocked(hallKey, HALL_LIMIT);
  if (wait) { fail(res, 429, `Слишком много неверных PIN. Попробуйте через ${wait} мин.`); return false; }
  // Постоянный PIN не задан — не пускаем: пустой PIN не должен совпадать с пустым.
  const fixed = acc.fixedPin.replace(/\D/g, "");
  const ok = acc.pinMode === "none" || (acc.pinMode === "hourly" ? pinMatches(pin, `${t}:${exam.id}`) : !!fixed && pin === fixed);
  if (!ok) { fail1(pinKey); fail1(hallKey); fail(res, 403, "Неверный PIN — уточните его у организатора в аудитории"); return false; }
  return true;
}

/**
 * Новая работа: вопросы из банка, разделы, номер, токен; лимит попыток и
 * «одна идущая работа» — в транзакции. Общая для регистрации по ссылке и
 * для входа по направлению (там identity — поступающий, а не ФИО+телефон).
 */
/** Отпечаток устройства: ответ на «Продолжить» потерялся в пути — повтор с того же устройства вернёт ту же работу. */
const deviceHash = (exam: Exam, req: any) => (/^[\w-]{8,64}$/.test(String(req.body?.device || "")) ? createHash("sha256").update(`${exam.id}|${req.body.device}`).digest("hex").slice(0, 32) : null);

async function createAttempt(exam: Exam, tenant: any, student: Attempt["student"], identity: string, req: any, extra: Record<string, unknown> = {}):
  Promise<{ error: string; status: number } | { attempt: Full; resumed?: boolean }> {
  const t = exam.tenantId; const acc = exam.settings.access;
    const ids = [...new Set(exam.sections.map(s => s.disciplineId))];
    const bank: BankQuestion[] = [];
    for (let i = 0; i < ids.length; i += 10) {
      const snap = await col(t, "exam_bank").where("disciplineId", "in", ids.slice(i, i + 10)).get();
      bank.push(...snap.docs.map(d => ({ ...(d.data() as BankQuestion), id: d.id })));
    }
    const now = Date.now();
    const questions: Record<string, FrozenQuestion> = {};
    const parts: AttemptSection[] = exam.sections.map((s, i) => {
      const qs = pickSectionQuestions(s, bank);
      for (const q of qs) { const { tenantId: _t, source: _s, createdAt: _c, updatedAt: _u, updatedBy: _b, ...frozen } = q as any; questions[q.id] = frozen; }
      return {
        id: s.id, title: s.title, disciplineId: s.disciplineId, minutes: s.minutes, questionIds: qs.map(q => q.id),
        startedAt: i === 0 ? now : null, deadline: i === 0 ? now + s.minutes * 60_000 : null, finishedAt: null,
      };
    });
    // Дисциплины «с общим таймером» сливаются с предыдущей в одну часть:
    // одна страница, один таймер, но блоки — для заголовков и баллов.
    const sections: AttemptSection[] = [];
    exam.sections.forEach((s, i) => {
      const p = parts[i];
      if (!p.questionIds.length) return;
      const block = { id: p.id, title: p.title, disciplineId: p.disciplineId, questionIds: p.questionIds };
      const last = sections[sections.length - 1];
      if (s.joinPrev && last) {
        last.blocks = [...(last.blocks || [{ id: last.id, title: last.title, disciplineId: last.disciplineId, questionIds: last.questionIds }]), block];
        last.questionIds = [...last.questionIds, ...p.questionIds];
        last.title = last.blocks.map(x => x.title).join(", ");
      } else sections.push({ ...p });
    });
    if (!sections.length) return { error: "Для экзамена нет вопросов — сообщите организатору", status: 503 };
    // Таймер первого раздела запускает /begin — после вводных экранов и фото:
    // проверка компьютера и знакомство с тестом не съедают время экзамена.
    sections[0].startedAt = null; sections[0].deadline = null;

    let shortId = "";
    for (let k = 0; k < 8 && !shortId; k++) {
      const c = String(randomInt(100000, 1000000));
      const clash = await col(t, "exam_attempts").where("examId", "==", exam.id).where("shortId", "==", c).limit(1).get();
      if (clash.empty) shortId = c;
    }
    const token = randomBytes(24).toString("base64url");
    const ref = col(t, "exam_attempts").doc();
    const app = await appOf(req);
    const attempt: Full & { identity: string; consent: object; app: object | null; device: string | null } = {
      app, device: deviceHash(exam, req),
      id: ref.id, tenantId: t, examId: exam.id, examTitle: exam.title, shortId, token, identity,
      student, status: "in_progress", startedAt: now, finishedAt: null, current: 0, sections, questions,
      answers: {}, result: null, review: { status: "none", overrides: {}, notes: {} },
      proctoring: { enabled: exam.settings.proctoring.enabled },
      published: false, decision: null, group: null, retakeAllowed: false, superseded: false, hasPhoto: false,
      meta: { ip: str(req.ip, 64), userAgent: str(req.headers["user-agent"], 300) },
      // Согласие — с редакцией документов и временем: доказательство для Организации.
      consent: { at: now, version: LEGAL_VERSION, ip: str(req.ip, 64), custom: !!str(tenant?.workspaceConfig?.registration?.consentText, 10) },
      ...extra,
    };
    // Проверка попыток и создание — одной транзакцией: два параллельных
    // «Начать» не создадут две работы и не потратят одно разрешение дважды.
    // Считаются все неаннулированные попытки, в том числе заменённые
    // пересдачей: иначе при лимите 2 пересдавать можно было бесконечно.
    // Замок — свой документ на ученика и экзамен. Запрос по работам внутри
    // транзакции запирал бы все работы экзамена: когда зал входил разом,
    // из ста человек восемьдесят получали ошибку.
    const guard = col(t, "exam_guards").doc(createHash("sha256").update(`${exam.id}|${identity}`).digest("hex").slice(0, 40));
    const device = deviceHash(exam, req);
    const refused = await db().runTransaction(async (tx): Promise<string | Full | null> => {
      await tx.get(guard);
      const prev = await col(t, "exam_attempts").where("examId", "==", exam.id).where("identity", "==", identity).get();
      const alive = prev.docs.map(d => ({ ...(d.data() as Full), id: d.id })).filter(a => a.status !== "annulled");
      // Запись прошла, а подтверждение потерялось: транзакция повторяется и видит собственную работу.
      if (alive.some(a => a.id === ref.id)) return null;
      const mine = device && alive.find(a => a.status === "in_progress" && (a as any).device === device);
      if (mine) return mine;
      if (alive.some(a => a.status === "in_progress")) return "У вас уже начата работа на другом устройстве. Продолжите там или обратитесь к организатору.";
      const grant = alive.find(a => a.retakeAllowed);
      if (alive.length >= acc.maxAttempts && !grant) return "Вы уже сдавали этот экзамен. Если нужна пересдача — обратитесь к организатору.";
      if (alive.length >= acc.maxAttempts && grant) tx.update(col(t, "exam_attempts").doc(grant.id), { retakeAllowed: false });
      tx.set(guard, { examId: exam.id, attemptId: ref.id, at: now });
      tx.set(ref, JSON.parse(JSON.stringify(attempt)));
      return null;
    });
    if (typeof refused === "string") return { error: refused, status: 409 };
    if (refused) return { attempt: refused, resumed: true };
    await bumpLive(t, attempt.applicantId ? ["exams", "admissions"] : ["exams"], attempt.applicantId || attempt.id);
    await notifyTestStep(t, exam, attempt, "start", exam.title);
  return { attempt };
}

router.post("/:code/start", async (req: any, res: any) => {
  try {
    const r = await resolve(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const { exam, tenant } = r;
    if (!isWindowOpen(exam)) return fail(res, 403, exam.status === "open" ? "Экзамен сейчас закрыт — проверьте время начала" : "Экзамен не открыт для сдачи");
    if (await appMissing(exam, req, res)) return;
    if (exam.settings.admission?.referralOnly) return fail(res, 403, "На этот экзамен входят только по направлению — отсканируйте QR-код с направления");
    const reg = exam.settings.registration;
    const student = {
      name: str(req.body?.name, 120), phone: reg.phone ? str(req.body?.phone, 30) : "",
      email: reg.email ? str(req.body?.email, 120).toLowerCase() : "", level: reg.level ? str(req.body?.level, 30) : "",
    };
    if (student.name.split(/\s+/).filter(Boolean).length < 2) return fail(res, 400, "Укажите фамилию и имя полностью");
    if (reg.phone && digits(student.phone).length < 9) return fail(res, 400, "Укажите номер телефона");
    if (reg.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(student.email)) return fail(res, 400, "Укажите почту");
    if (reg.level && !student.level) return fail(res, 400, `Укажите: ${reg.levelLabel.toLowerCase()}`);
    const intakeTpl = await intakeFor(exam.tenantId, exam, null);
    const extra = readExtra(extraFields(exam, !!intakeTpl), req.body?.extra);
    if (extra.missing.length) return fail(res, 400, `Заполните: ${extra.missing.join(", ")}`);
    const grades = exam.settings.admission?.grades || [];
    const intake = readIntake(intakeTpl, req.body?.intake, grades.length === 1 ? grades[0] : null, req.body?.extra);
    if (intake.error) return fail(res, 400, intake.error);
    if (req.body?.consent !== true) return fail(res, 400, "Нужно согласие на обработку персональных данных");
    if (!pinOk(exam, req, res)) return;
    const about = { ...extra.values, ...intake.extra };
    if (!student.email && intake.email) student.email = intake.email;
    // Вступительный экзамен без QR направления: у ребёнка уже может быть карточка в «Приёме» (ФИО + дата рождения
    // или телефон совпали) — работа сразу идёт в неё, как по направлению, а не заводит вторую карточку после сдачи.
    const card = isAdmissionExam(exam)
      ? await applicantForStudent(exam.tenantId, { name: student.name, birthDate: about.birthDate, phones: [student.phone, about.studentPhone, about.parentPhone] }).catch(() => null)
      : null;
    if (card) {
      const live = await col(exam.tenantId, "exam_attempts").where("examId", "==", exam.id).where("applicantId", "==", card.id).where("status", "==", "in_progress").limit(1).get();
      const dev = deviceHash(exam, req);
      if (!live.empty && !(dev && live.docs[0].data().device === dev)) return fail(res, 409, "Работа уже начата на другом устройстве. Продолжите там или обратитесь к организатору.");
    }
    // Ответы на вопросы анкеты кандидата едут в работе и попадут в карточку, когда работа привяжется к поступающему.
    const made = await createAttempt(exam, tenant, { ...student, ...(Object.keys(about).length ? { extra: about } : {}) }, card ? `a:${card.id}` : identityKey(student), req, {
      ...(intakeTpl && intake.rows.length ? { intake: { rows: intake.rows, free: splitIntake(intakeTpl, intake.answers).free } } : {}),
      ...(card ? { applicantId: card.id, refNo: Number(card.refNo) || null } : {}),
    });
    // Ученик дописал о себе — пустые поля карточки и ответы анкеты заполняются (заполненное не трогаем).
    if (card && !("error" in made)) {
      await applyIntake(exam.tenantId, card, intakeTpl, intake.answers).catch(e => console.warn("[exam] intake", e?.message));
      const fill: Record<string, unknown> = {};
      if (student.phone && !card.child?.phone) fill["child.phone"] = student.phone;
      if (student.email && !card.child?.email) fill["child.email"] = student.email;
      if (Object.keys(fill).length) await col(exam.tenantId, "applicants").doc(card.id).update({ ...fill, updatedAt: Date.now() }).catch(() => {});
    }
    if ("error" in made) return fail(res, made.status, made.error);
    return res.json({ success: true, token: made.attempt.token, shortId: made.attempt.shortId, org: orgView(tenant), state: studentState(exam, made.attempt) });
  } catch (e: any) { return oops(res, e); }
});

/**
 * Вход по направлению (QR с направления психолога). Данные ученика — из
 * карточки поступающего, вводить ничего не нужно; PIN аудитории — как
 * обычно. Работа уже начата (например, на другом телефоне) — продолжаем её.
 */
router.post("/:code/start-referral", async (req: any, res: any) => {
  try {
    const r = await resolve(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const { exam, tenant } = r; const t = exam.tenantId;
    const token = str(req.body?.ref, 80);
    const link = /^[\w-]{20,60}$/.test(token) ? await db().collection("applicant_links").doc(token).get() : null;
    const l = link?.exists ? (link.data() as { tenantId: string; applicantId: string; purpose: string }) : null;
    if (!l || l.purpose !== "referral" || l.tenantId !== t) return fail(res, 404, "Направление не найдено");
    const as = await col(t, "applicants").doc(l.applicantId).get();
    const ap: any = as.exists ? as.data() : null;
    if (!ap || ap.tokens?.referral !== token) return fail(res, 404, "Направление заменено новым — возьмите новое у приёмной");
    // Тест подбирается по классу в момент входа: экзамен могли открыть уже после выдачи направления.
    if (ap.referral && ap.referral.examId !== exam.id) ap.referral = await syncReferral(t, { ...ap, id: as.id }).catch(() => ap.referral);
    if (ap.referral?.examId !== exam.id) return fail(res, 403, ap.referral ? "Направление выдано на другой экзамен" : "Направление на тест пока не выдано");
    if (!isWindowOpen(exam)) return fail(res, 403, exam.status === "open" ? "Экзамен сейчас закрыт — проверьте время начала" : "Экзамен не открыт для сдачи");
    if (await appMissing(exam, req, res)) return;
    if (!pinOk(exam, req, res)) return;
    const live = await col(t, "exam_attempts").where("examId", "==", exam.id).where("applicantId", "==", as.id).where("status", "==", "in_progress").limit(1).get();
    if (!live.empty) {
      const a = { ...(live.docs[0].data() as Full), id: live.docs[0].id };
      return res.json({ success: true, token: a.token, shortId: a.shortId, org: orgView(tenant), state: studentState(exam, a), resumed: true });
    }
    // Согласие родителя дано в его анкете; если её нет — согласие на странице теста.
    const forms = await col(t, "applicant_forms").where("applicantId", "==", as.id).get();
    const parentConsent = forms.docs.map(d => d.data()).find((f: any) => f.consent);
    if (!parentConsent && req.body?.consent !== true) return fail(res, 400, "Нужно согласие на обработку персональных данных");
    const card: Applicant = { ...ap, id: as.id };
    const intakeTpl = await intakeFor(t, exam, card);
    const extra = readExtra(extraFields(exam, !!intakeTpl), req.body?.extra);
    if (extra.missing.length) return fail(res, 400, `Заполните: ${extra.missing.join(", ")}`);
    const intake = readIntake(intakeTpl, req.body?.intake, gradeOf(ap.child?.grade), req.body?.extra);
    if (intake.error) return fail(res, 400, intake.error);
    const about = { ...extra.values, ...intake.extra };
    const student = {
      name: str(ap.child?.name, 120), phone: str(ap.child?.phone || intake.extra.studentPhone || ap.parent?.phone, 30), email: str(ap.child?.email || intake.email, 120),
      level: str(ap.child?.grade, 30), ...(Object.keys(about).length ? { extra: about } : {}),
    };
    const made = await createAttempt(exam, tenant, student, `a:${as.id}`, req, { applicantId: as.id, refNo: Number(ap.refNo) || null, ...(intake.rows.length ? { intake: { rows: intake.rows } } : {}) });
    if ("error" in made) return fail(res, made.status, made.error);
    // Ученик дописал о себе — пустые поля карточки и ответы анкеты заполняются (заполненное не трогаем).
    await applyIntake(t, card, intakeTpl, intake.answers).catch(e => console.warn("[exam] intake", e?.message));
    // Прежние поля «о себе» экзамена (если остались) — так же, только в пустые поля карточки.
    const v = extra.values; const patch: Record<string, unknown> = {};
    if (v.birthDate && !ap.child?.birthDate) patch["child.birthDate"] = v.birthDate;
    if (v.parentName && !ap.parent?.name) patch["parent.name"] = v.parentName;
    if (v.parentPhone && !ap.parent?.phone) patch["parent.phone"] = v.parentPhone;
    if (v.school && !ap.child?.school) patch["child.school"] = v.school;
    if (Object.keys(patch).length) await col(t, "applicants").doc(as.id).update({ ...patch, updatedAt: Date.now() }).catch(() => {});
    return res.json({ success: true, token: made.attempt.token, shortId: made.attempt.shortId, org: orgView(tenant), state: studentState(exam, made.attempt) });
  } catch (e: any) { return oops(res, e); }
});

/**
 * Сигнал: программа жива. Возвращает время, потерянное на обрыве связи, или
 * ставит паузу до проктора, пишет метрики и события, отдаёт команды.
 *
 * instance — окно, в котором открыта работа: одновременно решать можно в
 * одном. claim — «продолжить здесь» (первый запрос после загрузки страницы).
 */
async function touch(t: string, exam: Exam, id: string, body: any, app: { version: string; platform: string } | null): Promise<{ a: Full; live: LiveDoc; taken: boolean; events: SessionEvent[] }> {
  const now = Date.now();
  const instance = /^[\w-]{6,40}$/.test(String(body?.instance || "")) ? String(body.instance) : "";
  const out = await db().runTransaction(async tx => {
    const ref = col(t, "exam_attempts").doc(id);
    const [as, ls, ts] = await tx.getAll(ref, liveRef(t, id), teleRef(t, id));
    let a = { ...(as.data() as Full), id };
    const prev = ls.data() as LiveDoc | undefined;
    const live: LiveDoc = { ...emptyLive(exam.id), ...(prev || {}) };
    if (a.status !== "in_progress") return { a, live, taken: false, events: [] };
    const other = !!prev?.instance && !!instance && prev.instance !== instance;
    if (other && body?.claim !== true) return { a, live, taken: true, events: [] };
    const events = sanitizeEvents(body?.events, now);
    if (other && now - prev!.lastSeen < LOST_MS) events.push({ t: "TAKEOVER", s: "LOW", at: now });
    const g = applyGap(a, prev, exam, now, body?.away === true);
    if (g.event) {
      events.unshift(g.event);
      tx.update(ref, JSON.parse(JSON.stringify(g.patch)));
      a = { ...a, ...(g.patch as Partial<Full>) };
    }
    // Метрики: приращение не больше, чем прошло времени с прошлого сигнала.
    const tele = (ts.data() || {}) as Partial<Telemetry>;
    const q: Record<string, QuestionTrack> = { ...(tele.q || {}) };
    const since = prev?.lastSeen ? now - prev.lastSeen + BEAT_MS : 60_000;
    const tracked = applyTrackDelta(q, body?.track, new Set(a.sections.flatMap(s => s.questionIds)), since);
    if (events.length || tracked) {
      tx.set(teleRef(t, id), JSON.parse(JSON.stringify({ attemptId: id, examId: exam.id, ...(tracked ? { q } : {}), ...(events.length ? { events: mergeEvents(tele.events, events) } : {}), updatedAt: now })), { merge: true });
    }
    const n = (v: unknown, max: number) => Math.min(max, Math.max(0, Math.round(Number(v) || 0)));
    const st = body?.at || {};
    Object.assign(live, {
      lastSeen: now, instance: instance || live.instance, app: app?.version || "", platform: app?.platform || "web",
      qid: str(st.qid, 20) || live.qid, qNo: st.qNo === undefined ? live.qNo : n(st.qNo, 999), answered: st.answered === undefined ? live.answered : n(st.answered, 999), marked: st.marked === undefined ? live.marked : n(st.marked, 999),
      battery: Number.isFinite(st.battery) ? n(st.battery, 100) : live.battery, charging: typeof st.charging === "boolean" ? st.charging : live.charging,
      camera: ["on", "off", "none"].includes(st.camera) ? st.camera : live.camera,
      counts: countEvents(events, live.counts), lastEvent: [...events].reverse().find(e => e.s !== "INFO") || live.lastEvent,
      callAt: events.some(e => e.t === "CALL") ? now : live.callAt,
    });
    if (live.cmd && body?.ack === live.cmd.id) live.cmd = null;
    tx.set(liveRef(t, id), JSON.parse(JSON.stringify(live)));
    return { a, live, taken: false, events };
  });
  const loud = out.events.filter(e => e.t !== "LINK_LOST");
  if (loud.some(e => e.t === "CALL") || topSeverity(loud) !== "INFO") {
    await alertProctors(t, out.a, loud);
    if (loud.some(e => e.t === "CALL" || e.s === "HIGH")) await bumpAttempt(t, out.a);
  }
  if (out.a.pause && out.events.some(e => e.t === "LINK_LOST")) await bumpAttempt(t, out.a);
  return out;
}
const sessionView = (live: LiveDoc) => ({ cmd: live.cmd });

/** Состояние работы по токену — для продолжения после перезагрузки. */
router.post("/:code/state", async (req: any, res: any) => {
  try {
    const r = await resolve(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const t = r.exam.tenantId;
    let a = await byToken(t, str(req.body?.token, 80));
    if (!a || a.examId !== r.exam.id) return lost(res, t, str(req.body?.token, 80));
    if (a.status === "annulled") return fail(res, 410, "Работа аннулирована организатором", { code: "annulled" });
    let taken = false, live: LiveDoc | null = null;
    if (req.body?.instance && a.status === "in_progress") {
      if (req.body?.claim === true && (await appMissing(r.exam, req, res))) return;
      // Сначала обрыв, потом «время вышло»: вернувшийся ученик получает своё время обратно.
      const x = await touch(t, r.exam, a.id, req.body, await appOf(req));
      taken = x.taken; live = x.live; a = x.a;
    }
    a = (await finalizeIfExpired(t, r.exam, a)) as Full;
    return res.json({ success: true, state: studentState(r.exam, a), taken, signal: await signalId(a.id), offline: await offlineProof(a.id), ...(live ? sessionView(live) : {}) });
  } catch (e: any) { return oops(res, e); }
});

/** Сигнал раз в 10 секунд (и сразу — при нарушении). Короткий ответ; что-то изменилось — страница сама спросит /state. */
router.post("/:code/beat", async (req: any, res: any) => {
  try {
    const r = await resolveHot(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const t = r.exam.tenantId;
    const a0 = await byToken(t, str(req.body?.token, 80));
    if (!a0 || a0.examId !== r.exam.id) return lost(res, t, str(req.body?.token, 80));
    if (a0.status !== "in_progress") return res.json({ success: true, status: a0.status, serverNow: Date.now() });
    const x = await touch(t, r.exam, a0.id, req.body, await appOf(req));
    const cur = x.a.sections[x.a.current];
    return res.json({
      success: true, status: x.a.status, taken: x.taken, sectionId: cur?.id || null, deadline: cur?.deadline || null,
      pause: x.a.pause ? { reason: x.a.pause.reason, hold: !!x.a.pause.hold } : null, serverNow: Date.now(), ...(x.taken ? {} : sessionView(x.live)),
    });
  } catch (e: any) { return oops(res, e); }
});

/** Камера для проктора: последний кадр (frame) или снимок нарушения (shot). Кадр один на работу и удаляется после сдачи. */
router.post("/:code/frame", async (req: any, res: any) => {
  try {
    const r = await resolveHot(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const t = r.exam.tenantId;
    const a = await byToken(t, str(req.body?.token, 80));
    if (!a || a.examId !== r.exam.id) return lost(res, t, str(req.body?.token, 80));
    if (a.status !== "in_progress" || !r.exam.settings.proctoring.enabled) return res.json({ success: true });
    const jpeg = (v: unknown, max: number) => (/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(String(v || "")) && String(v).length < max ? String(v) : "");
    const frame = jpeg(req.body?.frame, 60_000);
    if (frame) await col(t, "exam_frames").doc(a.id).set({ examId: a.examId, at: Date.now(), dataUrl: frame });
    const shot = jpeg(req.body?.shot?.dataUrl, 150_000);
    if (shot) {
      const ref = col(t, "exam_evidence").doc(a.id);
      await db().runTransaction(async tx => {
        const have = ((await tx.get(ref)).data()?.snapshots || []) as { dataUrl: string }[];
        if (have.length >= 20 || have.reduce((n, x) => n + x.dataUrl.length, 0) + shot.length > 900_000) return;
        tx.set(ref, { snapshots: [...have, { type: str(req.body.shot.type, 40), atMs: Math.max(0, Number(req.body.shot.atMs)) || 0, dataUrl: shot }], at: Date.now() });
      });
    }
    return res.json({ success: true });
  } catch (e: any) { return oops(res, e); }
});

/** Продолжить работу на этом компьютере по одноразовому коду проктора. Прежний компьютер теряет доступ. */
router.post("/transfer", async (req: any, res: any) => {
  try {
    const key = `tr:${req.ip}`;
    const wait = blocked(key, 30);
    if (wait) return fail(res, 429, `Слишком много попыток. Попробуйте через ${wait} мин.`);
    const code = normalizeCode(req.body?.code);
    const c = code.length === TRANSFER_LEN ? await redeemCode("transfer", "", code) : null;
    if (!c?.attemptId || !c.examCode) { fail1(key); return fail(res, 404, "Код переноса не подошёл — попросите у проктора новый"); }
    const ref = col(c.tenantId, "exam_attempts").doc(c.attemptId);
    const token = randomBytes(24).toString("base64url");
    const a = await db().runTransaction(async tx => {
      const x = (await tx.get(ref)).data() as Full | undefined;
      if (!x || x.status !== "in_progress") return null;
      tx.update(ref, { token, movedTokens: admin.firestore.FieldValue.arrayUnion(x.token) });
      tx.set(liveRef(c.tenantId, c.attemptId!), { instance: "" }, { merge: true });
      return x;
    });
    if (!a) return fail(res, 409, "Работа уже сдана");
    await addEvents(c.tenantId, c.attemptId, a.examId, [{ t: "TRANSFER", s: "INFO", at: Date.now(), d: `код выдал(а): ${c.name}` }]);
    await bumpAttempt(c.tenantId, { ...a, id: c.attemptId });
    return res.json({ success: true, examCode: c.examCode, token, shortId: a.shortId });
  } catch (e: any) { return oops(res, e); }
});

/** Ответы текущего раздела: { token, answers: { id: значение } } — пачкой. Каждое изменение попадает в историю ответа. */
router.post("/:code/answer", async (req: any, res: any) => {
  try {
    const r = await resolveHot(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const t = r.exam.tenantId;
    const token = str(req.body?.token, 80);
    const ref0 = await byToken(t, token);
    if (!ref0 || ref0.examId !== r.exam.id) return lost(res, t, token);
    const ref = col(t, "exam_attempts").doc(ref0.id);
    const instance = str(req.body?.instance, 40);
    const out = await db().runTransaction(async tx => {
      const [s, ls, ts] = await tx.getAll(ref, liveRef(t, ref0.id), teleRef(t, ref0.id));
      let a = { ...(s.data() as Full), id: ref0.id };
      const now = Date.now();
      if (a.status !== "in_progress") return { status: 409, error: "Работа уже сдана" };
      const live = ls.data() as LiveDoc | undefined;
      const answers = Object.fromEntries(Object.entries(req.body?.answers || {}).slice(0, 500).map(([k, v]) => [k, String(v ?? "").slice(0, 2000)]));
      // Работа открыта в другом окне: ответы этого не смешиваем, но и не теряем — уходят в копию.
      if (live?.instance && instance && live.instance !== instance) return { status: 409, error: "Работа открыта в другом окне", code: "taken", stray: { a, answers } };
      // Связь вернулась вместе с ответами: сначала возвращаем время, иначе они «опоздали» бы.
      const events: SessionEvent[] = [];
      const patch: Record<string, unknown> = {};
      const g = applyGap(a, live, r.exam, now, false);
      if (g.event) { events.push(g.event); Object.assign(patch, JSON.parse(JSON.stringify(g.patch))); a = { ...a, ...(g.patch as Partial<Full>) }; }
      const cur = a.sections[a.current];
      if (!a.pause && cur.deadline && now > cur.deadline + GRACE_MS) return { status: 409, error: "Время раздела вышло" };
      const p = a.pause as AttemptPause | null | undefined;
      if (p && p.reason !== "link" && now - p.at > 30_000) events.push({ t: "LATE_ANSWER", s: "MEDIUM", at: now });
      const allowed = new Set(cur.questionIds);
      const q: Record<string, QuestionTrack> = {};
      const old = (ts.data() as Telemetry | undefined);
      let saved = 0;
      for (const [qid, v] of Object.entries(answers)) {
        if (!allowed.has(qid)) continue;
        patch[`answers.${qid}`] = v; saved++;
        if (String(a.answers?.[qid] ?? "") === v) continue;
        const track: QuestionTrack = { ...emptyTrack(), ...(old?.q?.[qid] || {}) }; track.ch = [...(track.ch || [])];
        pushChange(track, v, !!v.trim() && isAnswerCorrect(v, a.questions[qid]?.answer), now);
        q[qid] = track;
      }
      const due = saved > 0 && now - Number(live?.backupAt || 0) > BACKUP_MS;
      if (Object.keys(patch).length) tx.update(ref, patch);
      if (live && (due || g.event)) tx.update(ls.ref, { ...(due ? { backupAt: now } : {}), ...(g.event ? { lastSeen: now } : {}) });
      if (Object.keys(q).length || events.length) tx.set(teleRef(t, a.id), JSON.parse(JSON.stringify({ attemptId: a.id, examId: a.examId, ...(Object.keys(q).length ? { q } : {}), ...(events.length ? { events: mergeEvents(old?.events, events) } : {}), updatedAt: now })), { merge: true });
      return { saved, copy: due ? { ...a, answers: { ...a.answers, ...Object.fromEntries(Object.entries(answers).filter(([k]) => allowed.has(k))) } } : null };
    });
    if ("error" in out) {
      if (out.stray) await backupAttempt(t, out.stray.a, "Ответы из другого окна", "", { ...out.stray.a.answers, ...out.stray.answers });
      return fail(res, out.status as number, out.error as string, out.code ? { code: out.code } : {});
    }
    if (out.copy) await backupAttempt(t, out.copy, "Автоматически");
    return res.json({ success: true, saved: out.saved, serverNow: Date.now() });
  } catch (e: any) { return oops(res, e); }
});

/** Сдать раздел (ученик нажал «Завершить раздел» или вышло время). */
router.post("/:code/finish-section", async (req: any, res: any) => {
  try {
    const r = await resolve(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const t = r.exam.tenantId;
    let a = await byToken(t, str(req.body?.token, 80));
    if (!a || a.examId !== r.exam.id) return lost(res, t, str(req.body?.token, 80));
    // Сначала досдаём просроченное: вернувшись через час, ученик не должен
    // получить свежий таймер на следующий раздел.
    a = (await finalizeIfExpired(t, r.exam, a)) as Full;
    if (a.status !== "in_progress") return res.json({ success: true, state: studentState(r.exam, a) });
    // «Время вышло» решает сервер: компьютер мог спать или быть без связи, и время ученику вернулось.
    if (req.body?.auto === true && req.body?.instance) {
      const x = await touch(t, r.exam, a.id, { instance: req.body.instance }, await appOf(req));
      a = x.a;
      if (a.status !== "in_progress" || x.taken) return res.json({ success: true, state: studentState(r.exam, a) });
      const dl = a.sections[a.current]?.deadline;
      if (!a.pause && dl && dl > Date.now() + 2000) return res.json({ success: true, state: studentState(r.exam, a) });
    }
    if (a.pause) return fail(res, 409, "Тест на паузе", { code: "paused" });
    if (req.body?.sectionId && a.sections[a.current]?.id !== req.body.sectionId) {
      return res.json({ success: true, state: studentState(r.exam, a) }); // повторное нажатие — раздел уже сдан
    }
    a = await advance(t, r.exam, a.id, a.current);
    return res.json({ success: true, state: studentState(r.exam, a) });
  } catch (e: any) { return oops(res, e); }
});

/** Запустить таймер раздела, отложенного до фото. Повторный вызов ничего не меняет. */
router.post("/:code/begin", async (req: any, res: any) => {
  try {
    const r = await resolve(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const t = r.exam.tenantId;
    const a0 = await byToken(t, str(req.body?.token, 80));
    if (!a0 || a0.examId !== r.exam.id) return lost(res, t, str(req.body?.token, 80));
    if (await appMissing(r.exam, req, res)) return;
    const ref = col(t, "exam_attempts").doc(a0.id);
    let begun = false;
    const a = await db().runTransaction(async tx => {
      const a1 = { ...((await tx.get(ref)).data() as Full), id: a0.id };
      const cur = a1.sections[a1.current];
      if (a1.status === "in_progress" && cur && !cur.deadline) {
        const now = Date.now();
        const sections = a1.sections.map((x, i) => (i === a1.current ? { ...x, startedAt: now, deadline: now + x.minutes * 60_000 } : x));
        tx.update(ref, { sections }); begun = true;
        return { ...a1, sections };
      }
      return a1;
    });
    if (begun && req.body?.instance) {
      // Отсчёт обрывов — с этой минуты: вводные экраны временем теста не считаются.
      await liveRef(t, a.id).set({ ...((await liveRef(t, a.id).get()).exists ? {} : emptyLive(a.examId)), lastSeen: Date.now() }, { merge: true });
      await addEvents(t, a.id, a.examId, [{ t: "BEGIN", s: "INFO", at: Date.now() }]);
      await bumpAttempt(t, a);
    }
    return res.json({ success: true, state: studentState(r.exam, a) });
  } catch (e: any) { return oops(res, e); }
});

/** Фото на сертификат — до начала экзамена; одно, перезаписывается. */
router.post("/:code/photo", async (req: any, res: any) => {
  try {
    const r = await resolve(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const a = await byToken(r.exam.tenantId, str(req.body?.token, 80));
    if (!a || a.examId !== r.exam.id) return fail(res, 404, "Работа не найдена");
    if (a.status !== "in_progress") return fail(res, 409, "Фото можно сделать только перед экзаменом");
    const photo = String(req.body?.photo || "");
    if (!/^data:image\/jpeg;base64,/.test(photo) || photo.length > 400_000) return fail(res, 400, "Фото не подходит");
    await col(r.exam.tenantId, "exam_photos").doc(a.id).set({ photo, at: Date.now() });
    await col(r.exam.tenantId, "exam_attempts").doc(a.id).update({ hasPhoto: true });
    return res.json({ success: true });
  } catch (e: any) { return oops(res, e); }
});

/** Протокол прокторинга: нарушения с отметкой времени и до 20 снимков. */
router.post("/:code/proctoring", async (req: any, res: any) => {
  try {
    const r = await resolve(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const t = r.exam.tenantId;
    const a = await byToken(t, str(req.body?.token, 80));
    if (!a || a.examId !== r.exam.id) return fail(res, 404, "Работа не найдена");
    // Протокол принимается один раз: иначе после сдачи можно прислать
    // «чистый» протокол поверх настоящего.
    if (a.proctoring?.endedAt) return fail(res, 409, "Протокол уже получен");
    const b = req.body || {};
    // Промежуточный отчёт во время экзамена — только счётчики для «Сейчас»;
    // протокол со снимками приходит один раз, в конце.
    if (b.partial === true) {
      if (a.status !== "in_progress") return res.json({ success: true });
      const vs = Array.isArray(b.violations) ? b.violations.slice(0, 300) : [];
      const bySeverity: Record<string, number> = { HIGH: 0, MEDIUM: 0, LOW: 0 };
      for (const v of vs) { const k = ["LOW", "MEDIUM", "HIGH"].includes(v?.severity) ? v.severity : "LOW"; bySeverity[k]++; }
      const last = vs.slice(-5).map((v: any) => ({ type: str(v?.type, 40), severity: ["LOW", "MEDIUM", "HIGH"].includes(v?.severity) ? v.severity : "LOW", description: str(v?.description, 200) }));
      await col(t, "exam_attempts").doc(a.id).update({
        proctoring: { enabled: true, live: true, totalViolations: vs.length, bySeverity, recent: last, honestyIndex: Number.isFinite(Number(b.honestyIndex)) ? Math.round(Number(b.honestyIndex)) : null, updatedAt: Date.now() },
      });
      if (bySeverity.HIGH > Number(a.proctoring?.bySeverity?.HIGH || 0)) await bumpLive(t, a.applicantId ? ["exams", "admissions"] : ["exams"], a.applicantId || a.id);
      return res.json({ success: true });
    }
    const startedAt = Number(b.startedAt) || null;
    const violations = (Array.isArray(b.violations) ? b.violations : []).slice(0, 300).map((v: any) => ({
      type: str(v?.type, 40), severity: ["LOW", "MEDIUM", "HIGH"].includes(v?.severity) ? v.severity : "LOW",
      description: str(v?.description, 200), atMs: Math.max(0, Number(v?.timestamp) - (startedAt || 0)) || 0,
    }));
    const bySeverity: Record<string, number> = { HIGH: 0, MEDIUM: 0, LOW: 0 };
    for (const v of violations) bySeverity[v.severity]++;
    let total = 0;
    const snapshots = (Array.isArray(b.snapshots) ? b.snapshots : []).slice(0, 20)
      .filter((x: any) => /^data:image\/jpeg;base64,/.test(String(x?.dataUrl || "")) && String(x.dataUrl).length < 150_000)
      .filter((x: any) => (total += String(x.dataUrl).length) < 900_000)
      .map((x: any) => ({ type: str(x.type, 40), atMs: Math.max(0, Number(x.atMs) - (startedAt || 0)) || 0, dataUrl: String(x.dataUrl) }));
    const summary = {
      enabled: true, unavailable: b.unavailable === true,
      honestyIndex: Number.isFinite(Number(b.honestyIndex)) ? Math.round(Number(b.honestyIndex)) : null,
      totalViolations: violations.length, bySeverity, violations: violations.slice(0, 200),
      snapshotCount: snapshots.length, startedAt, endedAt: Number(b.endedAt) || Date.now(),
    };
    // Снимки приходили и по ходу теста: после перезапуска страницы у неё остаются не все — не затираем более полный набор.
    const ev = col(t, "exam_evidence").doc(a.id);
    if (snapshots.length && ((await ev.get()).data()?.snapshots || []).length < snapshots.length) await ev.set({ snapshots, at: Date.now() });
    await col(t, "exam_frames").doc(a.id).delete().catch(() => {});
    await col(t, "exam_attempts").doc(a.id).update({ proctoring: summary });
    return res.json({ success: true });
  } catch (e: any) { return oops(res, e); }
});

/** Результат по номеру работы и фамилии — когда организатор его откроет. */
router.post("/:code/result", async (req: any, res: any) => {
  try {
    const r = await resolve(String(req.params.code).toUpperCase());
    if ("error" in r) return fail(res, r.status, r.error);
    const { exam, tenant } = r; const t = exam.tenantId;
    // Личная ссылка из письма: токен работы вместо номера и фамилии.
    const key = str(req.body?.token, 80);
    const shortId = str(req.body?.shortId, 10).replace(/\D/g, "");
    const name = str(req.body?.name, 80).toLowerCase().replace(/ё/g, "е").trim();
    if (!key && (!shortId || name.length < 2)) return fail(res, 400, "Укажите номер работы и фамилию");
    const lookKey = `res:${exam.id}:${req.ip}`;
    const wait = blocked(lookKey);
    if (wait) return fail(res, 429, `Слишком много попыток. Попробуйте через ${wait} мин.`);
    let a: Full | null;
    if (key) {
      a = await byToken(t, key);
      if (a && a.examId !== exam.id) a = null;
      if (!a) { fail1(lookKey); return fail(res, 404, "Ссылка устарела или неверна"); }
    } else {
      const snap = await col(t, "exam_attempts").where("examId", "==", exam.id).where("shortId", "==", shortId).limit(1).get();
      a = snap.empty ? null : ({ ...(snap.docs[0].data() as Full), id: snap.docs[0].id });
      // Фамилия целиком, а не первые буквы: «Ив» подходило к половине класса
      // и сильно облегчало подбор чужого номера.
      const tokens = (a?.student.name || "").toLowerCase().replace(/ё/g, "е").split(/\s+/);
      if (!a || !tokens.includes(name)) { fail1(lookKey); return fail(res, 404, "Работа с таким номером и фамилией не найдена"); }
    }
    if (a.status === "annulled") return res.json({ success: true, state: "annulled" });
    if (a.status !== "finished") return res.json({ success: true, state: "in_progress" });
    // Работа по направлению: результаты — по QR после обратной связи администрации.
    if (a.applicantId || isAdmissionExam(exam)) return res.json({ success: true, state: "pending" });
    const mode = exam.settings.results.showToStudent;
    if (mode === "never") return res.json({ success: true, state: "hidden" });
    if (mode === "after_publish" && !a.published) return res.json({ success: true, state: "pending" });
    // Экзамен отдаёт результаты страницей — её и показываем (вариант по решению).
    if (examUsesPage(exam)) {
      const page = await examResultView(t, exam, a, str(tenant?.name, 120));
      if (page) return res.json({ success: true, state: "ready", page, org: orgView(tenant) });
    }
    const legal = resolveLegalProfile(tenant);
    let photo: string | null = null;
    if (exam.settings.results.certificate && a.hasPhoto) photo = (await col(t, "exam_photos").doc(a.id).get()).data()?.photo || null;
    return res.json({
      success: true, state: "ready",
      student: { name: a.student.name, level: a.student.level ? `${exam.settings.registration.levelLabel}: ${a.student.level}` : "", shortId: a.shortId },
      exam: { title: exam.title, certificate: exam.settings.results.certificate, certificateTitle: exam.settings.results.certificateTitle },
      org: orgView(tenant), school: { legalName: legal.legalName, signatoryTitle: legal.signatoryTitle, signatoryName: legal.signatoryName || "", stampUrl: legal.stampUrl || null },
      result: publicResult(exam, a), photo,
    });
  } catch (e: any) { return oops(res, e); }
});

export default router;
