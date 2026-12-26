import React, { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { signInWithCustomToken, signOut } from "firebase/auth";
import { auth } from "../../../lib/firebase";
import { useAuth } from "../../../contexts/AuthContext";
import { formatCode } from "../../../shared/examSecurity";
import { call } from "./api";
import { bridge, type StoredWork } from "./bridge";
import { CodeForm, lastWork } from "./ExamEntry";
import { Page } from "./Page";
import { useLook } from "./look";

const bearer = async () => ({ Authorization: `Bearer ${await auth.currentUser?.getIdToken()}` });

const newer = (a: string, b: string) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

/** /app — первый экран программы; в браузере — страница установки. */
export default function AppHome() {
  const [look] = useLook(); const app = bridge();
  const [work, setWork] = useState<StoredWork | null>(null);
  const [fresh, setFresh] = useState("");
  useEffect(() => { if (app) call<{ version: string | null }>("/api/exam-app/downloads").then(d => { if (d.version && newer(d.version, app.version)) setFresh(d.version); }).catch(() => {}); }, [app]);
  useEffect(() => { void app?.load().then(setWork).catch(() => {}); }, [app]);
  if (!app) return <Page look={look}><Download /></Page>;
  const mine = work ? { code: work.code, shortId: work.shortId } : lastWork();
  return (
    <Page look={look}>
      <h1 className="mb-6">Сдать экзамен</h1>
      {mine && <Link className="ex-btn w-full mb-6" to={`/exam/${mine.code}`}>Продолжить работу {mine.shortId} <span className="ex-muted ex-num">{formatCode(mine.code)}</span></Link>}
      <CodeForm />
      <div className="flex justify-between mt-10 pt-5 border-t" style={{ borderColor: "var(--ex-line)" }}>
        <button className="ex-link" onClick={() => void app.staff("/app/staff")}>Войти как сотрудник</button>
        {fresh ? <button className="ex-link ex-num" onClick={() => void app.openExternal(`${window.location.origin}/app`)}>Скачать версию {fresh}</button> : <span className="ex-muted text-sm ex-num">Версия {app.version}</span>}
      </div>
    </Page>
  );
}

function Download() {
  const [d, setD] = useState<{ version: string | null; macArm: string | null; macIntel: string | null; win: string | null } | null>(null);
  useEffect(() => { call("/api/exam-app/downloads").then(setD).catch(() => setD({ version: null, macArm: null, macIntel: null, win: null })); }, []);
  const mac = /Mac/i.test(navigator.userAgent);
  const rows = [
    { l: "Windows 10 и 11", u: d?.win, first: !mac }, { l: "Mac с процессором Apple", u: d?.macArm, first: mac }, { l: "Mac с процессором Intel", u: d?.macIntel, first: false },
  ];
  return (
    <>
      <h1>Приложение для экзаменов</h1>
      <table className="ex-table mt-6"><tbody>
        {rows.map(r => <tr key={r.l}><td className="!py-4">{r.l}</td><td>{r.u ? <a className={`ex-btn small ${r.first ? "primary" : ""}`} href={r.u}>Скачать</a> : <span className="ex-muted">{d ? "Скоро" : "…"}</span>}</td></tr>)}
      </tbody></table>
      {d?.version && <p className="ex-muted text-sm mt-3 ex-num">Версия {d.version}</p>}
      <details className="mt-6">
        <summary className="cursor-pointer">Если система не даёт открыть программу</summary>
        <ul className="list-disc pl-5 mt-3 space-y-2">
          <li>Mac: после первого запуска откройте «Системные настройки», раздел «Конфиденциальность и безопасность», и нажмите «Всё равно открыть».</li>
          <li>Windows: в синем окне нажмите «Подробнее», затем «Выполнить в любом случае».</li>
        </ul>
      </details>
      <p className="mt-6"><Link className="ex-link" to="/exam">Ввести код теста в браузере</Link></p>
    </>
  );
}

/** Вход сотрудника в программе: почта и пароль или обычный браузер (Google внутри чужих программ вход запрещает). */
export function AppStaff() {
  const [look] = useLook(); const go = useNavigate(); const { user, loading } = useAuth();
  const [req, setReq] = useState<{ id: string; secret: string; check: string } | null>(null);
  const [error, setError] = useState("");
  const [orgs, setOrgs] = useState<{ tenantId: string; tenantName?: string; name?: string }[] | null>(null);
  useEffect(() => {
    if (!user) { setOrgs(null); return; }
    void (async () => {
      try {
        const j = await (await fetch("/api/auth/me", { headers: await bearer() })).json();
        const list = (j.memberships || []).filter((m: { tenantId?: string }) => m.tenantId);
        if (list.length === 1) go(`/workspace/${list[0].tenantId}/exams?tab=live`, { replace: true }); else setOrgs(list);
      } catch { setError("Нет связи. Проверьте интернет."); }
    })();
  }, [user, go]);
  useEffect(() => {
    if (!req) return;
    const t = setInterval(async () => {
      try {
        const r = await call<{ token: string | null }>("/api/exam-app/login/claim", { id: req.id, secret: req.secret });
        if (r.token) { clearInterval(t); setReq(null); await signInWithCustomToken(auth, r.token); }
      } catch (e) { if (!(e as { o?: { offline?: boolean } }).o?.offline) { clearInterval(t); setReq(null); setError((e as Error).message); } }
    }, 2500);
    return () => clearInterval(t);
  }, [req]);
  const viaBrowser = async () => {
    setError("");
    try {
      const r = await call<{ id: string; secret: string; check: string }>("/api/exam-app/login/start", {});
      setReq(r);
      const url = `${window.location.origin}/app/link?id=${r.id}`;
      const app = bridge(); if (app) await app.openExternal(url); else window.open(url, "_blank", "noopener");
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Page look={look}>
      <h1>Вход для сотрудника</h1>
      {loading ? null : user ? (
        <div className="mt-6 space-y-2">
          {orgs?.map(o => <Link key={o.tenantId} className="ex-btn w-full" to={`/workspace/${o.tenantId}/exams?tab=live`}>{o.tenantName || o.name || o.tenantId}</Link>)}
          {orgs && !orgs.length && <p>У этого аккаунта нет организаций.</p>}
          <button className="ex-link" onClick={() => void signOut(auth)}>Выйти</button>
        </div>
      ) : req ? (
        <div className="mt-6 space-y-3">
          <p>Подтвердите вход в браузере. Там должно быть это число:</p>
          <p className="ex-num text-5xl font-semibold">{req.check}</p>
          <button className="ex-link" onClick={() => setReq(null)}>Отмена</button>
        </div>
      ) : (
        <div className="mt-6 grid gap-2">
          <button className="ex-btn primary" onClick={viaBrowser}>Войти через браузер</button>
          <Link className="ex-btn" to="/login?next=/app/staff">Почта и пароль</Link>
        </div>
      )}
      {error && <p className="ex-warn mt-4" role="alert">{error}</p>}
    </Page>
  );
}

/** Подтверждение входа в программу — открывается в обычном браузере. */
export function AppLink() {
  const [look] = useLook(); const [search] = useSearchParams(); const id = search.get("id") || "";
  const { user, loading } = useAuth();
  const [check, setCheck] = useState(""); const [error, setError] = useState(""); const [done, setDone] = useState(false); const [busy, setBusy] = useState(false);
  const ask = async (path: string, method: "GET" | "POST") => { const j = await (await fetch(`/api/exam-app/login/${encodeURIComponent(id)}${path}`, { method, headers: await bearer() })).json(); if (!j.success) throw new Error(j.error); return j; };
  useEffect(() => { if (user) ask("", "GET").then(j => setCheck(j.check)).catch(e => setError(e.message)); }, [user]); // eslint-disable-line react-hooks/exhaustive-deps
  if (loading) return null;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(`/app/link?id=${id}`)}`} replace />;
  return (
    <Page look={look}>
      <h1>{done ? "Вход подтверждён" : "Вход в приложение для экзаменов"}</h1>
      {done ? <p className="mt-2">Вернитесь в приложение.</p> : error ? <p className="ex-warn mt-3" role="alert">{error}</p> : check && (
        <div className="mt-4 space-y-4">
          <p>{user.email}</p>
          <p>Подтверждайте, только если вход начали вы и в приложении то же число:</p>
          <p className="ex-num text-5xl font-semibold">{check}</p>
          <button className="ex-btn primary" disabled={busy} onClick={async () => { setBusy(true); try { await ask("/approve", "POST"); setDone(true); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }}>Подтвердить вход</button>
        </div>
      )}
    </Page>
  );
}
