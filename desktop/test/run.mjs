// Проверка программы: поддельный сайт вместо настоящего, страница сама вызывает мост и пишет отчёт.
// node test/run.mjs <путь к программе | dev>. Закрывает только программу из SFF_ONLY, которую сама и открыла.
import http from "node:http"; import { spawn, execFileSync } from "node:child_process"; import { createHmac, pbkdf2Sync } from "node:crypto"; import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"; import { tmpdir } from "node:os"; import { join, dirname } from "node:path"; import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), ".."), win = process.platform === "win32", target = process.argv[2] || "dev";
const victim = win ? "notepad" : "TextEdit"; const data = mkdtempSync(join(tmpdir(), "sff-")); const sleep = ms => new Promise(r => setTimeout(r, ms));
const lines = []; const print = console.log; console.log = (...a) => { print(...a); lines.push(a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")); };
let ok = 0, bad = 0; const t = (n, c, x = "") => { if (c) { ok++; console.log("  ok", n); } else { bad++; console.log("FAIL", n, typeof x === "string" ? x : JSON.stringify(x)); } };
const log = []; let html = "", up = true, headers = []; const waiters = [];
const page = `<!doctype html><meta charset=utf-8><title>t</title><body><input id=i autofocus><script>
const say=(k,v)=>fetch("/api/report",{method:"POST",body:JSON.stringify({k,v})}).catch(()=>{});
if(window.examApp){ examApp.onEvent(e=>say("event",e)); examApp.onEmergency(()=>say("emergency",1)); }
addEventListener("blur",()=>say("blur",1));
say("load",{url:location.pathname,bridge:!!window.examApp,node:typeof require,platform:window.examApp&&examApp.platform});
(async()=>{ for(;;){ try{ const c=await (await fetch("/api/cmd")).json(); if(c.js){ let v; try{ v=await (0,eval)("(async()=>{"+c.js+"})()"); say("done",{id:c.id,v:v===undefined?null:v}); }catch(e){ say("done",{id:c.id,err:String(e.message||e)}); } } }catch{ await new Promise(r=>setTimeout(r,300)); } } })();
</script>`;
let cmds = [], idle = null, n = 0;
const srv = http.createServer((q, r) => {
  if (!up) { r.destroy(); return; }
  if (q.url.startsWith("/api/")) headers.push(q.headers["x-sff-app"] || "");
  if (q.url === "/api/exam-app/ping") { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ success: true, serverNow: Date.now() + 3600_000 })); return; }
  if (q.url === "/api/report") { let b = ""; q.on("data", d => b += d); q.on("end", () => { const m = { ...JSON.parse(b), at: Date.now() }; log.push(m); for (const w of [...waiters]) w(m); r.end("{}"); }); return; }
  if (q.url === "/api/cmd") { const send = c => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify(c)); }; if (cmds.length) send(cmds.shift()); else { const h = setTimeout(() => { if (idle === send) idle = null; send({}); }, 5000); idle = c => { clearTimeout(h); send(c); }; } return; }
  r.setHeader("content-type", "text/html; charset=utf-8"); r.end(page);
});
await new Promise(r => srv.listen(4173, "127.0.0.1", r));
const until = (f, ms = 12000) => new Promise(res => { const hit = log.find(f); if (hit) return res(hit); const h = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); res(null); }, ms); const w = m => { if (f(m)) { clearTimeout(h); waiters.splice(waiters.indexOf(w), 1); res(m); } }; waiters.push(w); });
const js = async (code, ms = 25000) => { const id = ++n, c = { id, js: code }; if (idle) { const f = idle; idle = null; f(c); } else cmds.push(c); const m = await until(x => x.k === "done" && x.v.id === id, ms); return m ? m.v : { err: "нет ответа" }; };
let proc; const out = [];
const launch = () => { const env = { ...process.env, SFF_DATA: data, SFF_ONLY: victim, SFF_MAX_LOCK: "25" }; delete env.ELECTRON_RUN_AS_NODE;
  proc = target === "dev" ? spawn(join(root, "node_modules/electron/dist", win ? "electron.exe" : "Electron.app/Contents/MacOS/Electron"), [root], { env }) : spawn(target, [], { env });
  proc.stdout.on("data", d => out.push(String(d))); proc.stderr.on("data", d => out.push(String(d))); proc.on("exit", c => out.push(`EXIT ${c}`)); };
const mark = () => { log.length = 0; };
const shot = name => { try { if (win) execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${name}.png')`]); } catch (e) { console.log("снимок:", e.message.slice(0, 100)); } };
const keys = (...vk) => execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -Name K -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e);'; ${vk.map(v => `[S.K]::keybd_event(${v},0,0,[System.UIntPtr]::Zero)`).join(";")}; Start-Sleep -Milliseconds 80; ${[...vk].reverse().map(v => `[S.K]::keybd_event(${v},0,2,[System.UIntPtr]::Zero)`).join(";")}`]);
const openVictim = () => { if (win) spawn("notepad.exe", [], { detached: true, stdio: "ignore" }).unref(); else execFileSync("open", ["-g", "-n", "-a", "TextEdit"]); };
const victimRuns = () => { try { return win ? /notepad/i.test(execFileSync("tasklist", ["/fi", "imagename eq notepad.exe"]).toString()) : !!execFileSync("pgrep", ["-x", "TextEdit"]).toString().trim(); } catch { return false; } };
try {
  if (!win && victimRuns()) { console.log("TextEdit уже открыт — закройте его сами, проверка остановлена"); process.exit(2); }
  launch(); const l = await until(m => m.k === "load", 40000);
  t("программа открыла страницу", l?.v.url === "/app" && l.v.bridge, l || out.join("").slice(-800)); if (!l) throw new Error("не запустилась");
  t("страница без доступа к системе", l.v.node === "undefined", l.v);
  await sleep(300); const h = headers.filter(Boolean).at(-1) || ""; const [v, p, ts, sig] = h.split(";");
  t("подпись запроса верна", sig === createHmac("sha256", process.env.EXAM_APP_KEY || "test-key").update(`${v};${p};${ts}`).digest("hex"), h);
  t("время в подписи — серверное", Math.abs(Number(ts) - Date.now() - 3600_000) < 5000, ts);
  let r = await js(`return await examApp.check({allowApps:[]})`); t("проверка компьютера", r.v && r.v.displays >= 1 && Array.isArray(r.v.apps) && !r.v.apps.length, r); console.log("   ", JSON.stringify(r.v));
  if (process.env.GITHUB_ACTIONS && win) t("виртуальная машина узнана", !!r.v?.vm, r);
  openVictim(); await sleep(2500);
  r = await js(`return await examApp.check({allowApps:[]})`); t("посторонняя программа видна", r.v?.apps.length === 1, r);
  r = await js(`return await examApp.check({allowApps:[${JSON.stringify(r.v?.apps[0]?.name || "x")}]})`); t("разрешённая не мешает", r.v?.apps.length === 0, r);
  r = await js(`return await examApp.closeApps({allowApps:[]})`); t("программа закрыта", r.v?.closed.length === 1 && !r.v.stuck.length && !victimRuns(), r); t("событие о закрытии", !!(await until(m => m.k === "event" && m.v.t === "APPS_CLOSED", 3000)));
  const off = "12345678", salt = "00112233445566778899aabbccddeeff", hash = pbkdf2Sync(off, Buffer.from(salt, "hex"), 1000, 32, "sha256").toString("hex");
  r = await js(`await examApp.save({code:"TESTAAA",token:"секрет-токен",shortId:"123",title:"T",name:"Имя",at:1,answers:{a:"да"},offline:{salt:"${salt}",iter:1000,hash:"${hash}"},running:true}); return await examApp.load()`); t("копия сохраняется и читается", r.v?.answers.a === "да", r);
  t("файл копии зашифрован", existsSync(join(data, "work.bin")) && !readFileSync(join(data, "work.bin")).includes(Buffer.from("секрет-токен")));

  mark(); r = await js(`return await examApp.lock({closeApps:true,allowApps:[],capture:true,singleDisplay:false,remote:true})`); t("блокировка включилась", r.v?.ok, r); await sleep(1500);
  r = await js(`return {w:innerWidth,h:innerHeight,sw:screen.width,sh:screen.height,f:document.hasFocus()}`); t("окно на весь экран и в фокусе", r.v && r.v.w >= r.v.sw - 2 && r.v.h >= r.v.sh - 40 && r.v.f, r);
  r = await js(`return await examApp.quit().then(()=>"вышла",e=>"отказ")`); t("выйти нельзя", r.v === "отказ", r);
  r = await js(`return await examApp.openExternal(location.origin).then(()=>"открыла",e=>"отказ")`); t("браузер не открыть", r.v === "отказ", r);
  if (win) {
    shot("lock"); for (const [name, ...vk] of [["Win", 0x5b], ["Alt+Tab", 0x12, 0x09], ["Alt+F4", 0x12, 0x73], ["Ctrl+Esc", 0x11, 0x1b]]) { keys(...vk); t(`клавиши ${name} не проходят`, !!(await until(m => m.k === "event" && m.v.t === "KEY_BLOCKED" && m.v.d === name, 4000))); }
    execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -Name K -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e);'; $z=[System.UIntPtr]::Zero; $m=@{17=0x1D;16=0x2A;18=0x38;80=0x19}; foreach($k in 17,16,18,80){[S.K]::keybd_event($k,$m[$k],0,$z)}; Start-Sleep -Milliseconds 2800; foreach($k in 80,18,16,17){[S.K]::keybd_event($k,$m[$k],2,$z)}`]);
    t("экстренное сочетание проктора", !!(await until(m => m.k === "emergency", 5000)));
    // Уведомление Windows во время теста: чьё окно видно в правом нижнем углу.
    writeFileSync(join(data, "toast.ps1"), `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Name P -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr WindowFromPoint(long p); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p); [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int s);'
$null=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]; $null=[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]
$x=New-Object Windows.Data.Xml.Dom.XmlDocument; $x.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Test</text><text>Over exam</text></binding></visual></toast>')
$n=[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'); $n.Show([Windows.UI.Notifications.ToastNotification]::new($x))
Start-Sleep -Milliseconds 1800; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $st=0; $null=[S.P]::SHQueryUserNotificationState([ref]$st)
foreach($d in 60,110,160){ $q=[long]($b.Width-180) -bor ([long]($b.Height-$d) -shl 32); $pid2=0; $null=[S.P]::GetWindowThreadProcessId([S.P]::WindowFromPoint($q),[ref]$pid2); "$d=" + (Get-Process -Id $pid2).ProcessName }
"setting=" + $n.Setting + " state=" + $st`);
    let toast = ""; try { toast = execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(data, "toast.ps1")]).toString().replace(/\s+/g, " "); } catch (e) { toast = "проба не удалась: " + String(e.stderr || e.message).slice(0, 200); }
    console.log("    уведомление Windows:", toast); shot("toast");
    r = await js(`return document.hasFocus()`); t("окно осталось в фокусе", r.v === true, r);
  }
  openVictim(); t("открытая во время теста программа замечена", !!(await until(m => m.k === "event" && m.v.t === "APP_OPENED", 9000))); await sleep(3000); t("и закрыта", !victimRuns());
  r = await js(`return document.hasFocus()`); t("фокус вернулся к тесту", r.v === true, r);

  await js(`return await examApp.lock({closeApps:true,allowApps:[],capture:true,singleDisplay:false,remote:true})`); // отсчёт предохранителя заново
  mark(); void js(`setTimeout(()=>{for(;;);},100)`); const back = await until(m => m.k === "load", 45000); t("зависшая страница перезапущена", !!back, out.join("").slice(-500)); t("событие о зависании дошло", !!(await until(m => m.k === "event" && m.v.t === "CRASH", 4000)));
  r = await js(`return innerHeight>=screen.height-40`); cmds = [];
  await js(`await examApp.unlock(); return 1`); await sleep(1200);
  r = await js(`return innerHeight<screen.height-20`); t("блокировка снята", r.v === true, r);

  // Обрыв связи: своя страница и возвращение само.
  up = false; proc.exitCode === null && await (async () => { srv.closeAllConnections(); })(); await sleep(300); up = true; mark();
  await js(`setTimeout(()=>examApp.reload(),300); return 1`); await sleep(150); up = false; srv.closeAllConnections(); await sleep(4000); shot("offline"); up = true; mark(); t("после обрыва страница вернулась сама", !!(await until(m => m.k === "load", 15000)));

  // Выключение посреди теста: новая программа сразу открывает ту же работу.
  proc.kill("SIGKILL"); if (win) { try { execFileSync("taskkill", ["/IM", "StudyFree Exam.exe", "/F", "/T"], { stdio: "ignore" }); } catch { /* уже нет */ } } await sleep(2500); mark(); launch(); const again = await until(m => m.k === "load", 30000); t("после выключения открыта та же работа", again?.v.url === "/exam/TESTAAA", again);
  await js(`await examApp.save(null); return 1`); mark(); void js(`setTimeout(()=>examApp.quit(),200); return 1`); await sleep(3000); t("закрывается сама, когда можно", /EXIT/.test(out.slice(-3).join("")) || proc.exitCode !== null, proc.exitCode);
} catch (e) { console.log("СТОП", e.message); bad++; } finally {
  try { proc?.kill("SIGKILL"); } catch { /* уже нет */ } srv.closeAllConnections(); srv.close(); try { rmSync(data, { recursive: true, force: true }); } catch { /* занято */ }
  const err = out.join("").split("\n").filter(x => /ошибка|клавиши:|программы:|Error/i.test(x)).slice(0, 10); if (err.length) console.log("вывод программы:\n" + err.join("\n"));
  console.log(`итого ok ${ok}, ошибок ${bad}`);
  // Итог одной строкой: виден на странице сборки без входа.
  if (process.env.GITHUB_ACTIONS) print(`::${bad ? "error" : "notice"} title=Проверка::${lines.join("\n").slice(0, 3500).replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A")}`); writeFileSync(join(root, "test/result.txt"), `ok ${ok}, ошибок ${bad}\n${out.join("")}`); process.exit(bad ? 1 : 0);
}
