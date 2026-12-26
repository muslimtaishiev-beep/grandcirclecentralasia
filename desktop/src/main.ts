import { app, BrowserWindow, dialog, ipcMain, Menu, net, screen, session, shell, systemPreferences, type IpcMainInvokeEvent, type Session, type WebContents } from "electron";
import { createHmac, pbkdf2, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { closeApps, listApps, remoteSigns, virtualMachine } from "./apps";
import { KEY, ORIGIN, PLATFORM, TEST, VERSION, type AppEvent, type LockOptions, type StoredWork } from "./env";
import { Lockdown } from "./lockdown";
import { loadWork, saveWork } from "./store";

/**
 * Программа для экзаменов. Показывает страницы сайта, поэтому правки
 * интерфейса не требуют новой установки; сама отвечает за то, чего не умеет
 * браузер: блокировку, закрытие программ, копию на диске, перезапуск.
 */
if (TEST && process.env.SFF_DATA) app.setPath("userData", process.env.SFF_DATA);
if (PLATFORM === "mac") app.commandLine.appendSwitch("use-mock-keychain"); // без окна «пароль от связки ключей»
app.setAppUserModelId("com.studyfree.exam");
// С ключами отладки программой можно управлять снаружи — в обычной сборке с ними не запускаемся.
if (!TEST && (process.argv.some(x => /^--(remote-debugging|inspect|js-flags|load-extension|proxy|host-r|ignore-cert|disable-web-security)/i.test(x)) || app.commandLine.hasSwitch("remote-debugging-port") || app.commandLine.hasSwitch("remote-debugging-pipe"))) process.exit(1);
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const OFFLINE = pathToFileURL(join(__dirname, "offline.html")).href;
let student: BrowserWindow | null = null, staff: BrowserWindow | null = null;
/** Адрес, который не открылся: после возвращения связи открываем его. */
let wanted = `${ORIGIN}/app`;

// ── События странице: до подписки копятся здесь ──
let listening = false; const queued: AppEvent[] = [];
const emit = (e: AppEvent) => {
  if (TEST) console.log("EVENT", JSON.stringify(e));
  if (student && !student.isDestroyed() && listening) student.webContents.send("exam:event", e); else { queued.push(e); if (queued.length > 100) queued.shift(); }
};
const lockdown = new Lockdown(() => student, emit);

// ── Подпись запросов: сервер отличает программу от браузера ──
let skew = 0;
const stamp = () => { const ts = Date.now() + skew; const head = `${VERSION};${PLATFORM};${ts}`; return `${head};${createHmac("sha256", KEY).update(head).digest("hex")}`; };
/** Часы компьютера могут врать — берём время сервера. */
async function syncClock() {
  try { const t0 = Date.now(); const r = await net.fetch(`${ORIGIN}/api/exam-app/ping`, { cache: "no-store" }); const j = (await r.json()) as { serverNow?: number }; if (j.serverNow) skew = Math.round(j.serverNow - (t0 + Date.now()) / 2); } catch { /* без связи — при следующей загрузке */ }
}
const ours = (url: string) => { try { return new URL(url).origin === ORIGIN; } catch { return false; } };

function prepare(s: Session, isStaff: boolean) {
  s.setUserAgent(`${s.getUserAgent().replace(/\s(studyfree-exam|StudyFreeExam|Electron)\/\S+/gi, "")} StudyFreeExam/${VERSION}`);
  s.webRequest.onBeforeSendHeaders({ urls: [`${ORIGIN}/api/*`] }, (d, done) => done({ requestHeaders: { ...d.requestHeaders, "x-sff-app": stamp() } }));
  const good = isStaff ? ["media", "notifications", "clipboard-sanitized-write", "clipboard-read", "fullscreen"] : ["media", "fullscreen", "keyboardLock"];
  s.setPermissionRequestHandler((wc, perm, done, det) => { void (async () => {
    if (!good.includes(perm) || !ours(det.requestingUrl || wc?.getURL() || "")) return done(false);
    if (perm === "media" && PLATFORM === "mac") for (const k of ["camera", "microphone"] as const) if ((det as { mediaTypes?: string[] }).mediaTypes?.includes(k === "camera" ? "video" : "audio")) { if (!(await systemPreferences.askForMediaAccess(k))) return done(false); }
    done(true);
  })(); });
  s.setPermissionCheckHandler((_wc, perm, origin) => good.includes(perm) && ours(origin));
  if (!isStaff) s.on("will-download", e => e.preventDefault());
}
function guard(wc: WebContents, isStaff: boolean) {
  wc.on("will-navigate", (e, url) => { if (!ours(url)) { e.preventDefault(); if (isStaff && /^https:/.test(url)) void shell.openExternal(url); } });
  wc.on("will-attach-webview", e => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    if (!isStaff) return { action: "deny" };
    if (url === "about:blank" || url.startsWith("blob:") || ours(url)) return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { preload: undefined } } };
    if (/^(https|mailto|tel):/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
}
const prefs = (partition: string) => ({ preload: join(__dirname, "preload.js"), partition, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false, devTools: TEST, webviewTag: false });

// ── Окно ученика ──
async function openStudent() {
  if (student) { student.show(); student.focus(); return; }
  const area = screen.getPrimaryDisplay().workAreaSize;
  const w = student = new BrowserWindow({ width: Math.min(1280, area.width), height: Math.min(860, area.height), minWidth: 800, minHeight: 600, title: "StudyFree Exam", backgroundColor: "#ffffff", autoHideMenuBar: true, show: false, fullscreenable: PLATFORM !== "mac", webPreferences: prefs("persist:student") });
  w.once("ready-to-show", () => w.show());
  guard(w.webContents, false);
  w.on("close", e => { if (lockdown.on) e.preventDefault(); });
  w.on("closed", () => { student = null; if (!staff) app.quit(); });
  const wc = w.webContents;
  wc.on("did-start-navigation", d => { if (d.isMainFrame && !d.isSameDocument) listening = false; });
  wc.on("did-navigate", (_e, url) => { if (ours(url)) wanted = url; });
  wc.on("did-navigate-in-page", (_e, url, main) => { if (main && ours(url)) wanted = url; });
  wc.on("did-fail-load", (_e, code, _d, url, main) => { if (main && code !== -3 && !url.startsWith("file:")) { if (ours(url)) wanted = url; void w.loadURL(OFFLINE); } });
  // Сайт ответил ошибкой сервера — та же страница «нет связи» с повтором.
  wc.on("did-navigate", (_e, url, status) => { if (ours(url) && status >= 500) void w.loadURL(OFFLINE); });
  let crashes: number[] = [];
  const revive = (d: string) => {
    if (student !== w || w.isDestroyed()) return;
    const t = Date.now(); crashes = [...crashes.filter(x => t - x < 60_000), t];
    listening = false; // старая страница уже не услышит — событие дождётся новой
    emit({ t: "CRASH", d });
    // Падает раз за разом — показываем простую страницу с повтором, а не бьёмся по кругу.
    setTimeout(() => { if (!w.isDestroyed()) void w.loadURL(crashes.length > 3 ? OFFLINE : wanted); }, 300);
  };
  wc.on("render-process-gone", (_e, d) => { if (d.reason !== "clean-exit") revive(d.reason); });
  // Зависание: страница не ответила 3 раза подряд (15 секунд) — перезапускаем её.
  let miss = 0;
  const pulse = setInterval(async () => {
    if (w.isDestroyed()) return clearInterval(pulse);
    if (!lockdown.on || wc.isLoading() || wc.isCrashed()) { miss = 0; return; }
    const alive = await Promise.race([wc.executeJavaScript("1").then(() => true, () => true), new Promise<boolean>(r => setTimeout(() => r(false), 4000))]);
    miss = alive ? 0 : miss + 1;
    if (miss >= 3) { miss = 0; wc.forcefullyCrashRenderer(); }
  }, 5000);
  w.on("closed", () => clearInterval(pulse));
  // Экстренное сочетание ловит главный процесс: работает, даже если страница не отвечает.
  let held: NodeJS.Timeout | null = null; const off = () => { if (held) clearTimeout(held); held = null; };
  wc.on("before-input-event", (e, i) => {
    if (i.type === "keyDown" && i.control && i.shift && i.alt && (i.code === "KeyP" || /^[pз]$/i.test(i.key))) { if (!held) held = setTimeout(() => { held = null; emergency(); }, 2000); return; }
    if (i.type === "keyUp") off();
    if (!lockdown.on || i.type !== "keyDown") return;
    const cmd = PLATFORM === "mac" ? i.meta : i.control;
    const bad = (cmd && ["KeyQ", "KeyW", "KeyH", "KeyM", "KeyN", "KeyT", "KeyR", "Comma", "Backquote", "Tab", "Space"].includes(i.code)) || (i.alt && ["Tab", "F4", "Space"].includes(i.code)) || (i.meta && PLATFORM !== "mac") || ["F1", "F3", "F5", "F11", "F12"].includes(i.code);
    if (bad) { e.preventDefault(); if (!i.isAutoRepeat && !/^F\d/.test(i.code)) emit({ t: "KEY_BLOCKED", d: [i.control && "Ctrl", i.meta && (PLATFORM === "mac" ? "Cmd" : "Win"), i.alt && "Alt", i.shift && "Shift", i.code.replace(/^Key/, "")].filter(Boolean).join("+") }); }
  });
  w.on("blur", off);
  await syncClock();
  const work = await loadWork();
  // Компьютер выключился посреди теста — сразу открываем ту же работу.
  wanted = work?.running && /^[A-Z0-9]{4,12}$/.test(work.code) ? `${ORIGIN}/exam/${work.code}` : `${ORIGIN}/app`;
  await w.loadURL(wanted).catch(() => {});
}
function emergency() {
  if (!student) return;
  if (TEST) console.log("EMERGENCY");
  student.webContents.send("exam:emergency");
}

// ── Окно сотрудника: отдельный вход, обычное окно ──
function openStaff(path: string) {
  const url = `${ORIGIN}${/^\/[\w\-/?=&.%]*$/.test(path) ? path : "/app/staff"}`;
  if (staff) { staff.show(); staff.focus(); return; }
  const w = staff = new BrowserWindow({ width: 1360, height: 880, title: "StudyFree Exam", autoHideMenuBar: true, webPreferences: prefs("persist:staff") });
  guard(w.webContents, true);
  w.webContents.on("did-fail-load", (_e, code, _d, u, main) => { if (main && code !== -3 && !u.startsWith("file:")) { void dialog.showMessageBox(w, { type: "warning", message: "Нет связи", buttons: ["Повторить"] }).then(() => { if (!w.isDestroyed()) void w.loadURL(u); }); } });
  w.on("closed", () => { staff = null; if (!student) app.quit(); });
  void w.loadURL(url).catch(() => {});
}

// ── Мост ──
const who = (e: IpcMainInvokeEvent): "student" | "staff" | null => {
  const f = e.senderFrame; if (!f || f.parent) return null;
  if (!ours(f.url) && !f.url.startsWith(OFFLINE)) return null;
  return student && e.sender === student.webContents ? "student" : staff && e.sender === staff.webContents ? "staff" : null;
};
const handle = (name: string, fn: (...a: any[]) => unknown, from: ("student" | "staff")[] = ["student"]) =>
  ipcMain.handle(`exam:${name}`, (e, ...a) => { const w = who(e); if (!w || !from.includes(w)) throw new Error("Недоступно"); return fn(...a); });
const names = (v: unknown): string[] => (Array.isArray(v) ? v.map(x => String(x).slice(0, 60)).filter(x => x.length >= 2).slice(0, 30) : []);

handle("check", async (o: any) => { const allow = names(o?.allowApps); const [apps, remote, vm] = await Promise.all([listApps(allow), remoteSigns(allow), virtualMachine()]); return { apps, displays: screen.getAllDisplays().length, remote, vm }; });
handle("closeApps", async (o: any) => { const r = await closeApps(names(o?.allowApps)); if (r.closed.length) emit({ t: "APPS_CLOSED", d: r.closed.map(a => a.name).join(", ").slice(0, 150) }); student?.focus(); return r; });
let autoUnlock: NodeJS.Timeout | null = null;
handle("lock", async (o: any) => {
  const opts: LockOptions = { closeApps: !!o?.closeApps, allowApps: names(o?.allowApps), capture: !!o?.capture, singleDisplay: !!o?.singleDisplay, remote: !!o?.remote };
  staff?.close();
  await lockdown.start(opts); menu();
  if (TEST) { if (autoUnlock) clearTimeout(autoUnlock); autoUnlock = setTimeout(unlock, Number(process.env.SFF_MAX_LOCK || 300) * 1000); }
  return { ok: true };
});
const unlock = () => { lockdown.stop(); menu(); };
handle("unlock", unlock);
handle("save", (w: StoredWork | null) => saveWork(w && typeof w === "object" && JSON.stringify(w).length < 4_000_000 ? w : null));
handle("load", () => loadWork());
handle("saveFile", async (name: unknown, text: unknown) => {
  if (!student) return false;
  const r = await dialog.showSaveDialog(student, { defaultPath: String(name).replace(/[^\w.\- ]/g, "_").slice(0, 80), filters: [{ name: "Работа", extensions: ["json"] }] });
  if (r.canceled || !r.filePath) return false;
  await fs.writeFile(r.filePath, String(text)); return true;
});
handle("openExternal", (url: unknown) => { if (lockdown.on) throw new Error("Недоступно во время теста"); const u = String(url); if (ours(u) || /^https:\/\/t\.me\/\w{3,40}(\?start=[\w-]{1,64})?$/.test(u)) return shell.openExternal(u); throw new Error("Недоступно"); }, ["student", "staff"]);
handle("staff", (path: unknown) => { if (lockdown.on) throw new Error("Недоступно во время теста"); openStaff(String(path || "")); });
handle("reload", async () => { await syncClock(); const w = student; setTimeout(() => { if (w && !w.isDestroyed()) void w.loadURL(wanted).catch(() => {}); }, 50); });
handle("home", async () => { await syncClock(); void student?.loadURL(wanted).catch(() => {}); });
handle("quit", () => { if (lockdown.on) throw new Error("Недоступно во время теста"); app.quit(); });
/** Страница «нет связи»: код этой работы из 8 цифр снимает блокировку. */
let tries = 0;
handle("emergencyUnlock", async (code: unknown) => {
  const p = (await loadWork())?.offline;
  if (!p || ++tries > 10) return false;
  await new Promise(r => setTimeout(r, 600));
  const h = await new Promise<Buffer>((ok, no) => pbkdf2(String(code), Buffer.from(p.salt, "hex"), p.iter, 32, "sha256", (e, k) => (e ? no(e) : ok(k))));
  const good = Buffer.from(p.hash, "hex"); if (good.length !== h.length || !timingSafeEqual(good, h)) return false;
  tries = 0; unlock(); return true;
});
ipcMain.on("exam:listen", e => { if (student && e.sender === student.webContents) { listening = true; for (const x of queued.splice(0)) e.sender.send("exam:event", x); } });

function menu() {
  if (PLATFORM !== "mac") { Menu.setApplicationMenu(null); return; }
  // Во время теста — без «Завершить», «Скрыть» и прочих команд с клавишами.
  const edit = { label: "Правка", submenu: [{ role: "undo" as const, label: "Отменить" }, { role: "redo" as const, label: "Повторить" }, { type: "separator" as const }, { role: "cut" as const, label: "Вырезать" }, { role: "copy" as const, label: "Скопировать" }, { role: "paste" as const, label: "Вставить" }, { role: "selectAll" as const, label: "Выбрать всё" }] };
  Menu.setApplicationMenu(Menu.buildFromTemplate(lockdown.on ? [{ label: "StudyFree Exam", submenu: [{ label: `Версия ${VERSION}`, enabled: false }] }]
    : [{ label: "StudyFree Exam", submenu: [{ label: `Версия ${VERSION}`, enabled: false }, { type: "separator" }, { role: "hide", label: "Скрыть" }, { role: "quit", label: "Завершить" }] }, edit, { label: "Окно", submenu: [{ role: "minimize", label: "Свернуть" }, { role: "close", label: "Закрыть" }] }]));
}

app.on("before-quit", e => { if (lockdown.on) e.preventDefault(); });
app.on("window-all-closed", () => app.quit());
app.on("activate", () => { if (!lockdown.on && !student && !staff) void openStudent(); });
app.on("second-instance", () => { const w = student || staff; if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); } });
// Сеанс завершает система (выключение): не мешаем, работа уже сохранена.
process.on("uncaughtException", e => console.error("ошибка:", e));
process.on("unhandledRejection", e => console.error("ошибка:", e));
void app.whenReady().then(() => {
  prepare(session.fromPartition("persist:student"), false); prepare(session.fromPartition("persist:staff"), true);
  menu(); void openStudent();
});
