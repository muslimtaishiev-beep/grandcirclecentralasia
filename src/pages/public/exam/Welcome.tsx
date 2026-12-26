import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Type } from "lucide-react";
import type { Info, State } from "./api";
import { bridge, type MachineCheck } from "./bridge";
import { serverNow } from "./clock";
import { canFullscreen } from "./useGuard";
import { Page } from "./Page";
import Runner, { NO_MARKS, type Marks } from "./Runner";
import { lookAttrs, type Look } from "./look";

/** Вводные экраны. Таймер ещё не идёт: его запускает «Начать» на последнем. */
export default function Welcome({ info, state, look, onLook, stream, camFail, openCamera, needCamera, onPhoto, onBegin, onLock, error, busy }: {
  info: Info; state: State; look: Look; onLook: () => void;
  stream: MediaStream | null; camFail: boolean; openCamera: () => void; needCamera: boolean;
  onPhoto: (photo: string) => Promise<void>; onBegin: () => void; /** Программа: компьютер проверен — дальше только это окно. */ onLock: () => void; error: string | null; busy: boolean;
}) {
  const { exam } = info; const sec = exam.security;
  const steps = ["Экзамен", "Компьютер", ...(exam.registration.photo ? ["Фото"] : []), "Как пользоваться", "Правила"];
  const [i, setI] = useState(0); const step = steps[i];
  const [ready, setReady] = useState(true);
  const [demo, setDemo] = useState(false);
  const head = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => { setReady(step !== "Компьютер"); window.scrollTo({ top: 0 }); head.current?.focus(); }, [step]);
  if (demo) return <Demo look={look} onLook={onLook} layout={exam.layout === "list" ? "list" : "paged"} onDone={() => setDemo(false)} />;
  const title = step === "Экзамен" ? exam.title : step === "Компьютер" ? "Проверка компьютера" : step === "Фото" ? "Фото" : step === "Правила" ? "Правила" : "Как пользоваться тестом";
  const cam = exam.proctoring.enabled, mic = cam && exam.proctoring.detectors.audioAnalysis !== false;
  return (
    <Page look={look} org={i === 0 ? info.org : null} wide legal={false}>
      <div className="flex items-center justify-between gap-3 mb-8">
        <span className="ex-muted text-sm ex-num">Шаг {i + 1} из {steps.length}</span>
        <div className="flex gap-2">
          <button className="ex-btn small" onClick={onLook}><Type className="w-4 h-4" />Вид</button>
          {bridge() && <button className="ex-btn small" onClick={() => { const a = bridge()!; void a.unlock().then(() => a.quit()); }}>Выйти</button>}
        </div>
      </div>
      <h1 ref={head} tabIndex={-1} className="!outline-none">{title}</h1>
      <div className="mt-5 min-h-[260px]">
        {step === "Экзамен" && <>
          <p>{state.student.name}</p>
          <p className="ex-muted ex-num">Номер работы {state.shortId}</p>
          <table className="ex-table mt-6"><tbody>
            {state.sections.map(s => <tr key={s.id}><td>{s.title}</td><td className="ex-num ex-muted">Вопросов: {s.count}</td><td className="ex-num">{s.minutes} мин</td></tr>)}
          </tbody></table>
        </>}
        {step === "Компьютер" && <Machine info={info} stream={stream} camFail={camFail} openCamera={openCamera} needCamera={needCamera} onReady={setReady} />}
        {step === "Фото" && <Photo stream={stream} fail={camFail} open={openCamera} onPhoto={onPhoto} />}
        {step === "Как пользоваться" && <>
          <ul className="space-y-3 list-disc pl-5">
            <li>«Назад» и «Далее» переключают вопросы. Кнопка с номером вопроса внизу открывает карту: по ней можно перейти к любому.</li>
            <li>«Вернуться позже» отмечает вопрос закладкой.</li>
            <li>Кнопка с перечёркнутой буквой рядом с вариантом зачёркивает его. На ответ это не влияет.</li>
            <li>«Вид» меняет размер текста, шрифт и цвета. Время можно скрыть значком рядом с ним.</li>
            <li>Ответы сохраняются сами. Если экран завис, откройте меню справа сверху и нажмите «Перезапустить экран»: вы вернётесь на тот же вопрос.</li>
          </ul>
          <button className="ex-btn mt-6" onClick={() => setDemo(true)}>Попробовать на примере</button>
        </>}
        {step === "Правила" && <>
          <ul className="space-y-3 list-disc pl-5">
            {bridge() ? <li>До конца теста доступно только это окно. Другие программы закрыты.</li>
              : sec.fullscreen && canFullscreen() ? <li>Тест идёт на весь экран. При выходе вопросы скрываются, выход записывается.</li>
              : exam.proctoring.tabSwitch && cam ? <li>Не уходите со страницы теста: уход записывается.</li> : null}
            {sec.clipboard && <li>Копирование, вставка, печать и поиск по странице отключены.</li>}
            {cam && <li>{mic ? "Камера и микрофон работают" : "Камера работает"} до конца теста, проктор видит изображение. Нарушения записываются со снимком. Телефон, книги и записи уберите со стола.</li>}
            <li>Проктор видит время на каждом вопросе и изменения ответов.</li>
            {sec.link.pause && <li>Если пропадёт связь или выключится компьютер, таймер остановится, ответы сохранятся. Откройте тест снова, и он продолжится.</li>}
            <li>Если нужна помощь, нажмите «Позвать проктора».</li>
          </ul>
          <p className="mt-6">Время первого раздела пойдёт сразу после нажатия «Начать».</p>
        </>}
      </div>
      {error && <p className="ex-warn mt-4" role="alert">{error}</p>}
      <div className="flex justify-between mt-8 border-t pt-5" style={{ borderColor: "var(--ex-line)" }}>
        <button className="ex-btn" disabled={i === 0 || busy} onClick={() => setI(i - 1)}>Назад</button>
        {i < steps.length - 1 ? <button className="ex-btn primary" disabled={!ready} onClick={() => { if (step === "Компьютер") onLock(); setI(i + 1); }}>Далее</button>
          : <button className="ex-btn primary" disabled={busy} onClick={onBegin}>{busy ? "Начинаем…" : "Начать"}</button>}
      </div>
    </Page>
  );
}

export function Preview({ stream, className = "" }: { stream: MediaStream | null; className?: string }) {
  const v = useRef<HTMLVideoElement | null>(null);
  useEffect(() => { if (v.current && v.current.srcObject !== stream) { v.current.srcObject = stream; if (stream) void v.current.play().catch(() => {}); } }, [stream]);
  return <video ref={v} muted playsInline className={`bg-black -scale-x-100 object-cover ${className}`} />;
}

/** Связь, камера, зарядка, монитор; в программе — ещё и посторонние программы. */
function Machine({ info, stream, camFail, openCamera, needCamera, onReady }: { info: Info; stream: MediaStream | null; camFail: boolean; openCamera: () => void; needCamera: boolean; onReady: (ok: boolean) => void }) {
  const app = bridge(); const sec = info.exam.security;
  const [link, setLink] = useState<number | null | "bad">(null);
  const [power, setPower] = useState<{ level: number; charging: boolean } | null>(null);
  const [pc, setPc] = useState<MachineCheck | null>(null);
  const [busy, setBusy] = useState(false); const [stuck, setStuck] = useState<string[]>([]);
  const check = useCallback(async () => {
    const t0 = performance.now();
    try { await fetch("/api/exam-app/ping", { cache: "no-store" }); setLink(Math.round(performance.now() - t0)); } catch { setLink("bad"); }
    if (app) setPc(await app.check({ allowApps: sec.allowApps }).catch(() => null));
    const b = await (navigator as any).getBattery?.().catch(() => null);
    if (b) setPower({ level: Math.round(b.level * 100), charging: b.charging });
  }, [app, sec.allowApps]);
  useEffect(() => { void check(); const t = setInterval(() => void check(), 4000); return () => clearInterval(t); }, [check]);
  useEffect(() => { if (needCamera && !stream && !camFail) openCamera(); }, [needCamera, stream, camFail, openCamera]);
  const extended = app ? (pc?.displays || 1) > 1 : (window.screen as Screen & { isExtended?: boolean }).isExtended === true;
  const apps = app && sec.closeApps ? pc?.apps || [] : [];
  const okDisplay = !(app && sec.singleDisplay && extended);
  const ok = typeof link === "number" && okDisplay && (!app || !!pc) && !apps.length;
  useEffect(() => { onReady(ok); }, [ok, onReady]);
  const close = async () => { setBusy(true); try { const r = await app!.closeApps({ allowApps: sec.allowApps }); setStuck(r.stuck.map(a => a.name)); await check(); } finally { setBusy(false); } };
  const row = (name: string, good: boolean | null, text: React.ReactNode) => (
    <tr key={name}><th scope="row">{name}</th><td className={good === false ? "ex-warn" : ""}><span className="inline-flex items-center gap-2 justify-end">{text}{good && <Check className="w-4 h-4" aria-hidden />}</span></td></tr>
  );
  return (
    <div className="grid gap-6">
      <table className="ex-table"><tbody>
        {row("Связь", link === null ? null : typeof link === "number", link === null ? "Проверяем…" : link === "bad" ? "Нет связи" : link > 1500 ? "Медленная" : "Есть")}
        {needCamera && row(info.exam.proctoring.enabled && info.exam.proctoring.detectors.audioAnalysis !== false ? "Камера и микрофон" : "Камера", stream ? true : camFail ? false : null, stream ? "Работает" : camFail ? <>Нет доступа <button className="ex-link" onClick={openCamera}>Повторить</button></> : "Разрешите доступ в окне браузера")}
        {power && row("Питание", power.charging || power.level > 60, power.charging ? "Подключено" : `${power.level}%, подключите зарядку`)}
        {(app || extended) && row("Второй монитор", okDisplay && !(extended && sec.singleDisplay), extended ? "Подключён, отключите" : "Нет")}
        {app && sec.closeApps && row("Другие программы", pc ? !apps.length : null, !pc ? "Проверяем…" : apps.length ? `Открыто: ${apps.length}` : "Закрыты")}
        {app && pc?.vm && row("Виртуальная машина", false, pc.vm)}
      </tbody></table>
      {apps.length > 0 && (
        <div className="border rounded p-4" style={{ borderColor: "var(--ex-line)" }}>
          <p>Сохраните файлы. Эти программы будут закрыты:</p>
          <ul className="mt-2 columns-2 text-sm">{apps.map(a => <li key={a.id}>{a.name}</li>)}</ul>
          {stuck.length > 0 && <p className="ex-warn text-sm mt-2">Не закрылись: {stuck.join(", ")}. Закройте их сами или позовите проктора.</p>}
          <button className="ex-btn primary mt-4" disabled={busy} onClick={close}>{busy ? "Закрываем…" : "Закрыть программы"}</button>
        </div>
      )}
    </div>
  );
}

/** Фото до начала экзамена — для сертификата и сверки личности. */
function Photo({ stream, fail, open, onPhoto }: { stream: MediaStream | null; fail: boolean; open: () => void; onPhoto: (p: string) => Promise<void> }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [shot, setShot] = useState<string | null>(null); const [state, setState] = useState("");
  useEffect(() => { if (!stream && !fail) open(); }, [stream, fail, open]);
  const take = async () => {
    const el = box.current?.querySelector("video"); if (!el?.videoWidth) return;
    const c = document.createElement("canvas"), k = Math.min(1, 480 / el.videoWidth);
    c.width = Math.round(el.videoWidth * k); c.height = Math.round(el.videoHeight * k);
    c.getContext("2d")!.drawImage(el, 0, 0, c.width, c.height);
    const url = c.toDataURL("image/jpeg", 0.8); setShot(url); setState("Сохраняем…");
    try { await onPhoto(url); setState("Сохранено"); } catch { setState("Не сохранилось. Снимите ещё раз."); }
  };
  if (fail) return <p>Камера недоступна. Можно продолжить без фото.</p>;
  return (
    <div className="space-y-4">
      <p>Смотрите в камеру, лицо целиком в кадре.</p>
      <div ref={box}>{shot ? <img src={shot} alt="Ваше фото" className="w-80 rounded" /> : <Preview stream={stream} className="w-80 aspect-[4/3] rounded" />}</div>
      <div className="flex items-center gap-3">{shot ? <button className="ex-btn" onClick={() => { setShot(null); setState(""); }}>Переснять</button> : <button className="ex-btn primary" disabled={!stream} onClick={take}>Сделать фото</button>}<span className="ex-muted text-sm" role="status">{state}</span></div>
    </div>
  );
}

const SAMPLE = [
  { id: "demo1", type: "multiple_choice", text: "Сколько минут в одном часе?", options: ["30", "45", "60", "90"], points: 1 },
  { id: "demo2", type: "text_input", text: "Запишите число, которое следует за 41.", points: 1 },
  { id: "demo3", type: "ordering", text: "Расставьте дни недели по порядку.", dragItems: ["Среда", "Понедельник", "Вторник"], points: 1 },
];
/** Тот же экран теста на пробных вопросах: ничего не записывается. */
function Demo({ look, onLook, layout, onDone }: { look: Look; onLook: () => void; layout: "paged" | "list"; onDone: () => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [marks, setMarks] = useState<Marks>(NO_MARKS);
  const [called, setCalled] = useState(false);
  const [deadline] = useState(() => serverNow() + 30 * 60_000);
  const none = useCallback(() => {}, []);
  return (
    <div className="ex" {...lookAttrs(look)}>
      <Runner examTitle="Пример" shortId="000000" sec={{ id: "demo", title: "Пример, ответы не записываются", deadline, questions: SAMPLE, answers: {} }} secNo={1} secCount={1} nextTitle={null} layout={layout}
        answers={answers} onAnswer={(id, v) => setAnswers(a => ({ ...a, [id]: String(v) }))} marks={marks} setMarks={setMarks} save="saved" busy={false} error={null} banner={null} live={false}
        onTrack={none} onPlace={none} onFinish={onDone} onLook={onLook} onCall={() => setCalled(true)} called={called} onRestart={onDone} onEmergency={none} />
    </div>
  );
}
