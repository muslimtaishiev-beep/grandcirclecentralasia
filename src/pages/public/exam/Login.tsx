import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import FormFiller from "../../../components/admissions/FormFiller";
import { missingFor, type QAnswers } from "../../../shared/questionnaires";
import { GUARDIAN_NOTE, examConsentText, privacyHref, termsHref } from "../../../shared/legalDocs";
import { formatCode } from "../../../shared/examSecurity";
import { deviceId, type Info, type State } from "./api";
import { Field, Page } from "./Page";
import type { Look } from "./look";

/** Анкета перед экзаменом. По направлению (ref) данные берутся из карточки поступающего. */
export default function Login({ info, code, refToken, look, post, onStarted, note }: {
  info: Info; code: string; refToken: string; look: Look; note: string | null;
  post: (path: string, body: object) => Promise<any>; onStarted: (token: string, shortId: string, state: State) => void;
}) {
  const [child, setChild] = useState<{ name: string; grade: string } | null>(null);
  const [form, setForm] = useState({ name: "", phone: "", email: "", level: "", pin: "" });
  const [extra, setExtra] = useState<Record<string, string>>({});
  const [intake, setIntake] = useState<QAnswers>({});
  const [consented, setConsented] = useState(false);
  const [known, setKnown] = useState<Set<string>>(new Set());
  const [editKnown, setEditKnown] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(note);
  const device = useMemo(deviceId, []);
  useEffect(() => {
    if (!refToken) return;
    fetch(`/api/admissions/link/${encodeURIComponent(refToken)}`).then(r => r.json()).then(j => {
      if (!j.success || j.mode !== "student") return;
      setChild(j.child);
      const pre = Object.fromEntries(Object.entries(j.prefill || {}).filter(([, v]) => v)) as Record<string, string>;
      setExtra(x => ({ ...pre, ...x })); setKnown(new Set(Object.keys(pre))); setConsented(!!j.consented);
    }).catch(() => {});
  }, [refToken]);

  const { exam, org } = info; const reg = exam.registration; const agreed = !!refToken && consented;
  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    const miss = exam.intake ? missingFor(exam.intake, intake, null, null) : [];
    if (miss.length) { setError(`Заполните: ${miss.slice(0, 4).join(", ")}`); return; }
    setBusy(true); setError(null);
    try {
      const j = refToken ? await post("/start-referral", { ref: refToken, device, pin: form.pin, consent: consent || consented, extra, intake }) : await post("/start", { ...form, device, consent, extra, intake });
      onStarted(j.token, j.shortId, j.state);
    } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  };
  const result = <Link className="ex-link" to={`/exam/${code}/result`}>Узнать результат</Link>;
  const total = exam.sections.reduce((n, s) => n + s.minutes, 0);
  const appOnly = exam.security.where === "app" && !info.inApp;
  return (
    <Page look={look} org={org}>
      <h1>{exam.title}</h1>
      {exam.description && <p className="ex-muted mt-1 whitespace-pre-line">{exam.description}</p>}
      <p className="ex-muted mt-2 ex-num">{exam.sections.map(s => `${s.title}, ${s.minutes} мин`).join(" · ")}{exam.sections.length > 1 ? ` · всего ${total} мин` : ""}</p>
      <hr className="my-6 border-[var(--ex-line)]" />
      {!exam.open ? (
        <div className="space-y-4"><p>{exam.opensAt && Date.now() < exam.opensAt ? `Экзамен откроется ${new Date(exam.opensAt).toLocaleString("ru-RU")}` : "Экзамен сейчас закрыт."}</p>{result}</div>
      ) : appOnly ? (
        <div className="space-y-4">
          <p>Этот экзамен сдают в приложении для Mac или Windows. Откройте его и введите код теста:</p>
          <p className="ex-num text-3xl font-semibold tracking-wider">{formatCode(code)}</p>
          <Link className="ex-btn primary" to="/app">Скачать приложение</Link>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={start}>
          {refToken ? (
            <div><div className="ex-muted text-sm">По направлению</div><div className="font-semibold">{child ? `${child.name}, ${child.grade} класс` : "…"}</div></div>
          ) : <>
            <Field l="Фамилия и имя"><input className="ex-input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} autoComplete="name" /></Field>
            {reg.phone && <Field l="Телефон"><input className="ex-input" type="tel" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} placeholder="+996" autoComplete="tel" /></Field>}
            {reg.email && <Field l="Почта"><input className="ex-input" type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} autoComplete="email" /></Field>}
            {reg.level && <Field l={reg.levelLabel}><input className="ex-input" value={form.level} onChange={e => setForm({ ...form, level: e.target.value })} /></Field>}
          </>}
          {refToken && !editKnown && (reg.extra || []).some(f => known.has(f.id)) && (
            <div className="space-y-0.5">
              {(reg.extra || []).filter(f => known.has(f.id)).map(f => <div key={f.id}><span className="ex-muted">{f.label}:</span> {f.kind === "date" && /^\d{4}-\d{2}-\d{2}$/.test(extra[f.id] || "") ? new Date(extra[f.id]).toLocaleDateString("ru-RU") : extra[f.id]}</div>)}
              <button type="button" className="ex-link text-sm" onClick={() => setEditKnown(true)}>Исправить</button>
            </div>
          )}
          {(reg.extra || []).filter(f => !refToken || editKnown || !known.has(f.id)).map(f => (
            <Field key={f.id} l={`${f.label}${f.required ? "" : " (необязательно)"}`}>
              <input className="ex-input" type={f.kind === "date" ? "date" : f.kind === "phone" ? "tel" : "text"} value={extra[f.id] || ""} onChange={e => setExtra({ ...extra, [f.id]: e.target.value })} placeholder={f.kind === "phone" ? "+996" : undefined} />
            </Field>
          ))}
          {exam.intake && <FormFiller template={exam.intake} grade={null} answers={intake} onChange={setIntake} />}
          {exam.needPin && <Field l="PIN аудитории"><input className="ex-input ex-num !text-xl tracking-[0.3em]" inputMode="numeric" autoComplete="off" value={form.pin} onChange={e => setForm({ ...form, pin: e.target.value.replace(/\D/g, "").slice(0, 8) })} /></Field>}
          {!agreed && <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" className="mt-1 w-5 h-5 shrink-0 accent-[var(--ex-accent)]" checked={consent} onChange={e => setConsent(e.target.checked)} />
            <span className="text-sm leading-relaxed">
              {examConsentText(org.name, org.consentText)}{" "}
              <a href={privacyHref(org.id)} target="_blank" rel="noreferrer" className="ex-link">Политика конфиденциальности</a>,{" "}
              <a href={termsHref(org.id)} target="_blank" rel="noreferrer" className="ex-link">Соглашение</a>
              <span className="block ex-muted mt-1.5">{GUARDIAN_NOTE}</span>
            </span>
          </label>}
          {error && <p className="ex-warn" role="alert">{error}</p>}
          <button className="ex-btn primary w-full" disabled={busy || (!refToken && !form.name.trim()) || !(consent || agreed)}>{busy ? "Проверяем…" : "Продолжить"}</button>
          <div className="flex justify-between text-sm"><Link className="ex-link" to="/exam">Другой код</Link>{result}</div>
        </form>
      )}
    </Page>
  );
}
