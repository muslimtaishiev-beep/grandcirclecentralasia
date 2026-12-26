import { execFile } from "node:child_process";
import { basename } from "node:path";
import { PLATFORM, TEST, type RunningApp } from "./env";
import { macQuit, winClose, winRemoteSession, winWindows, type WinWindow } from "./native";

/** Посторонние программы, удалённый доступ и виртуальная машина. */
const run = (cmd: string, args: string[], ms = 6000) => new Promise<string>(ok => execFile(cmd, args, { timeout: ms, windowsHide: true, maxBuffer: 8 << 20 }, (_e, out) => ok(String(out || ""))));
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
interface Found extends RunningApp { pid: number; keep?: boolean; windows?: WinWindow[] }

// Система и защита компьютера: не показываем и не трогаем.
const MAC_SKIP = /^com\.apple\.(finder|dock|loginwindow|systemuiserver|controlcenter|notificationcenterui|spotlight|securityagent|coreservices.*|universalcontrol|windowmanager|accessibility.*|voiceover.*|screenreader.*|softwareupdate.*|installer.*|usernotificationcenter|wallpaper.*|textinput.*|inputmethod.*|keyboardsetupassistant|tccd|systempreferences.*lock)/i;
const WIN_SKIP = new Set(["applicationframehost", "textinputhost", "searchhost", "searchapp", "shellexperiencehost", "startmenuexperiencehost", "lockapp", "logonui", "dwm", "sihost", "ctfmon", "consent", "securityhealthsystray", "securityhealthhost", "smartscreen", "narrator", "magnify", "atbroker", "osk", "tabtip", "widgets", "phoneexperiencehost", "gamebar", "csrss", "winlogon", "wininit", "services", "svchost", "conhost", "crossdeviceresume",
  "avp", "avpui", "avastui", "avgui", "mbam", "egui", "ekrn", "msmpeng", "nortonsecurity", "mcuicnt", "360tray", "360sd", "dwarkdaemon", "spideragent"]);
const NICE: Record<string, string> = { chrome: "Google Chrome", msedge: "Microsoft Edge", firefox: "Firefox", browser: "Яндекс Браузер", opera: "Opera", winword: "Word", excel: "Excel", powerpnt: "PowerPoint", outlook: "Outlook", notepad: "Блокнот", telegram: "Telegram", whatsapp: "WhatsApp", discord: "Discord", taskmgr: "Диспетчер задач", mspaint: "Paint", code: "Visual Studio Code" };

const self = () => new Set([process.pid, process.ppid]);
const allowed = (name: string, id: string, allow: string[]) => allow.some(a => `${name} ${id}`.toLowerCase().includes(a.toLowerCase()));
/** Проверочная сборка видит только программы из SFF_ONLY: на рабочем компьютере разработчика ничего лишнего не закроется. */
const only = TEST ? String(process.env.SFF_ONLY || "").split(",").filter(Boolean) : null;

export function parseLsappinfo(out: string): { name: string; id: string; pid: number; type: string; path: string }[] {
  return out.split(/^\s*\d+\) /m).slice(1).map(b => ({
    name: b.match(/^"([^"]*)"/)?.[1] || "", id: b.match(/bundleID="([^"]*)"/)?.[1] || "", pid: Number(b.match(/\bpid = (\d+)/)?.[1] || 0), type: b.match(/\btype="([^"]*)"/)?.[1] || "", path: b.match(/bundle path="([^"]*)"/)?.[1] || "",
  })).filter(x => x.pid);
}
async function found(allow: string[]): Promise<Found[]> {
  let list: Found[] = [];
  if (PLATFORM === "mac") {
    const mine = self();
    list = parseLsappinfo(await run("/usr/bin/lsappinfo", ["list"])).filter(x => x.type === "Foreground" && !mine.has(x.pid) && !MAC_SKIP.test(x.id) && x.id !== "com.studyfree.exam").map(x => ({ id: `${x.id || x.name}#${x.pid}`, name: x.name, pid: x.pid }));
  } else if (PLATFORM === "win") {
    const by = new Map<number, Found>();
    for (const w of winWindows()) {
      if (w.pid === process.pid) continue;
      const exe = basename(w.exe.replace(/\\/g, "/")).replace(/\.exe$/i, "").toLowerCase();
      // Проводник — это и рабочий стол: закрываем только его окна с папками.
      if (exe === "explorer" && !/^(CabinetWClass|ExploreWClass)$/.test(w.cls)) continue;
      // Программы из магазина рисует общий процесс: закрываем окно, процесс не трогаем.
      const store = exe === "applicationframehost" || exe === "explorer";
      if (!store && (WIN_SKIP.has(exe) || !exe)) continue;
      const key = store ? -Number(w.hwnd) : w.pid;
      const x = by.get(key) || { id: `${exe}#${store ? w.hwnd : w.pid}`, name: exe === "explorer" ? `Папка: ${w.title}` : store ? w.title : NICE[exe] || basename(w.exe.replace(/\\/g, "/")).replace(/\.exe$/i, ""), pid: w.pid, keep: store, windows: [] };
      x.windows!.push(w); by.set(key, x);
    }
    list = [...by.values()];
  }
  return list.filter(x => !allowed(x.name, x.id, allow) && (!only || only.some(o => x.name.toLowerCase().includes(o.toLowerCase()) || x.id.toLowerCase().includes(o.toLowerCase()))));
}
/** Одна программа с несколькими процессами — одна строка в списке. */
const view = (xs: Found[]): RunningApp[] => [...new Map(xs.map(x => [x.name, { id: x.id, name: x.name }])).values()];
export const listApps = async (allow: string[]) => view(await found(allow));

/** Обычное закрытие, через 10 секунд — принудительно. */
export async function closeApps(allow: string[], graceMs = 10_000): Promise<{ closed: RunningApp[]; stuck: RunningApp[] }> {
  const first = await found(allow);
  if (!first.length) return { closed: [], stuck: [] };
  for (const x of first) { if (PLATFORM === "mac") { try { macQuit(x.pid); } catch { /* уже закрылась */ } } else for (const w of x.windows || []) winClose(w.hwnd); }
  let left = first;
  for (const end = Date.now() + graceMs; left.length && Date.now() < end;) { await sleep(500); const ids = new Set((await found(allow)).map(x => x.id)); left = first.filter(x => ids.has(x.id)); }
  for (const x of left) {
    if (PLATFORM === "mac") { try { process.kill(x.pid, "SIGKILL"); } catch { /* нет прав или уже нет */ } }
    else if (!x.keep) await run("taskkill", ["/PID", String(x.pid), "/T", "/F"]);
  }
  if (left.length) { await sleep(1200); const ids = new Set((await found(allow)).map(x => x.id)); left = left.filter(x => ids.has(x.id)); }
  const names = new Set(left.map(x => x.name));
  return { closed: view(first).filter(x => !names.has(x.name)), stuck: view(left) };
}

// Программы, которые работают только во время сеанса удалённого доступа или ради него.
const REMOTE: [RegExp, string][] = [
  [/^teamviewer_desktop/i, "TeamViewer"], [/^anydesk/i, "AnyDesk"], [/^rustdesk/i, "RustDesk"], [/^ultraviewer_desktop/i, "UltraViewer"], [/^(aa_v3|ammyy)/i, "Ammyy Admin"], [/^remoting_desktop/i, "Chrome Remote Desktop"],
  [/^(winvnc|vncserver|tvnserver|x11vnc)/i, "VNC"], [/^(rserver3|radmin)/i, "Radmin"], [/^screenconnect\.windowsclient/i, "ScreenConnect"], [/^supremo/i, "Supremo"], [/^parsecd/i, "Parsec"], [/^dwagent/i, "DWService"], [/^getscreen/i, "Getscreen"],
  [/^screensharingd$/i, "Общий экран Mac"], [/^screensharingagent$/i, "Общий экран Mac"],
];
export async function remoteSigns(allow: string[]): Promise<string[]> {
  const names = PLATFORM === "win"
    ? (await run("tasklist", ["/fo", "csv", "/nh"])).split(/\r?\n/).map(l => l.match(/^"([^"]+)"/)?.[1] || "")
    : (await run("/bin/ps", ["-axo", "comm="])).split("\n").map(l => basename(l.trim()));
  const hit = new Set<string>();
  for (const n of names) for (const [re, name] of REMOTE) if (re.test(n) && !allowed(name, n, allow)) hit.add(name);
  if (PLATFORM === "win" && winRemoteSession()) hit.add("Удалённый рабочий стол Windows");
  return [...hit];
}
let vmCache: string | null | undefined;
export async function virtualMachine(): Promise<string | null> {
  if (vmCache !== undefined) return vmCache;
  if (PLATFORM === "mac") vmCache = (await run("/usr/sbin/sysctl", ["-n", "kern.hv_vmm_present"])).trim() === "1" ? "macOS в виртуальной машине" : null;
  else if (PLATFORM === "win") {
    const out = await run("reg", ["query", "HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS"]);
    vmCache = out.match(/VMware|VirtualBox|innotek|QEMU|KVM|Xen|Parallels|Virtual Machine|Bochs/i)?.[0] || null;
  } else vmCache = null;
  return vmCache;
}
