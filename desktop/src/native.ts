import koffi from "koffi";

/** Вызовы системы, которых нет в Electron: окна и клавиши Windows, вежливое закрытие программ на Mac. */

// ── Windows ─────────────────────────────────────────────────────────────

export interface WinWindow { hwnd: bigint; pid: number; exe: string; title: string; cls: string }
type Fn = (...a: any[]) => any;
let win: null | {
  EnumWindows: Fn; IsWindowVisible: Fn; GetWindowTextW: Fn; GetClassNameW: Fn; GetWindowThreadProcessId: Fn; GetWindowLongW: Fn; PostMessageW: Fn; GetSystemMetrics: Fn;
  OpenProcess: Fn; QueryFullProcessImageNameW: Fn; CloseHandle: Fn; DwmGetWindowAttribute: Fn;
  SetWindowsHookExW: Fn; UnhookWindowsHookEx: Fn; CallNextHookEx: Fn; GetModuleHandleW: Fn; GetAsyncKeyState: Fn; enumProto: any; hookProto: any;
} = null;
function w32() {
  if (win) return win;
  const user = koffi.load("user32.dll"), kernel = koffi.load("kernel32.dll"), dwm = koffi.load("dwmapi.dll");
  const enumProto = koffi.proto("int __stdcall SffEnum(intptr_t hwnd, intptr_t lparam)");
  koffi.struct("SffKey", { vkCode: "uint32", scanCode: "uint32", flags: "uint32", time: "uint32", extra: "uintptr_t" });
  const hookProto = koffi.proto("intptr_t __stdcall SffHook(int code, uintptr_t wparam, SffKey *lparam)");
  win = {
    enumProto, hookProto,
    EnumWindows: user.func("int __stdcall EnumWindows(SffEnum *cb, intptr_t lparam)"),
    IsWindowVisible: user.func("int __stdcall IsWindowVisible(intptr_t h)"),
    GetWindowTextW: user.func("int __stdcall GetWindowTextW(intptr_t h, _Out_ uint16_t *buf, int n)"),
    GetClassNameW: user.func("int __stdcall GetClassNameW(intptr_t h, _Out_ uint16_t *buf, int n)"),
    GetWindowThreadProcessId: user.func("uint32 __stdcall GetWindowThreadProcessId(intptr_t h, _Out_ uint32 *pid)"),
    GetWindowLongW: user.func("int __stdcall GetWindowLongW(intptr_t h, int i)"),
    PostMessageW: user.func("int __stdcall PostMessageW(intptr_t h, uint32 msg, uintptr_t w, intptr_t l)"),
    GetSystemMetrics: user.func("int __stdcall GetSystemMetrics(int i)"),
    OpenProcess: kernel.func("intptr_t __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)"),
    QueryFullProcessImageNameW: kernel.func("int __stdcall QueryFullProcessImageNameW(intptr_t h, uint32 flags, _Out_ uint16_t *buf, _Inout_ uint32 *n)"),
    CloseHandle: kernel.func("int __stdcall CloseHandle(intptr_t h)"),
    DwmGetWindowAttribute: dwm.func("int __stdcall DwmGetWindowAttribute(intptr_t h, uint32 a, _Out_ uint32 *v, uint32 n)"),
    SetWindowsHookExW: user.func("intptr_t __stdcall SetWindowsHookExW(int id, SffHook *cb, intptr_t mod, uint32 thread)"),
    UnhookWindowsHookEx: user.func("int __stdcall UnhookWindowsHookEx(intptr_t h)"),
    CallNextHookEx: user.func("intptr_t __stdcall CallNextHookEx(intptr_t h, int code, uintptr_t w, SffKey *l)"),
    GetModuleHandleW: kernel.func("intptr_t __stdcall GetModuleHandleW(void *name)"),
    GetAsyncKeyState: user.func("int16 __stdcall GetAsyncKeyState(int vk)"),
  };
  return win;
}
const text = (b: Uint16Array, n: number) => String.fromCharCode(...b.subarray(0, Math.max(0, n)));

/** Видимые окна программ — то, что человек видит на панели задач. */
export function winWindows(): WinWindow[] {
  const w = w32(); const out: WinWindow[] = []; const exes = new Map<number, string>();
  const handles: bigint[] = [];
  w.EnumWindows((h: number | bigint) => { handles.push(BigInt(h)); return 1; }, 0);
  for (const h of handles) {
    if (!w.IsWindowVisible(h)) continue;
    const t = new Uint16Array(260), n = w.GetWindowTextW(h, t, 260); if (!n) continue;
    if (w.GetWindowLongW(h, -20) & 0x80) continue; // служебное окно (WS_EX_TOOLWINDOW)
    const cloak = [0]; if (w.DwmGetWindowAttribute(h, 14, cloak, 4) === 0 && cloak[0]) continue; // спрятано системой
    const pid = [0]; w.GetWindowThreadProcessId(h, pid);
    if (!exes.has(pid[0])) {
      const p = w.OpenProcess(0x1000, 0, pid[0]); let exe = "";
      if (p) { const b = new Uint16Array(520), len = [520]; if (w.QueryFullProcessImageNameW(p, 0, b, len)) exe = text(b, len[0]); w.CloseHandle(p); }
      exes.set(pid[0], exe);
    }
    const c = new Uint16Array(128), cn = w.GetClassNameW(h, c, 128);
    out.push({ hwnd: h, pid: pid[0], exe: exes.get(pid[0])!, title: text(t, n), cls: text(c, cn) });
  }
  return out;
}
export const winClose = (hwnd: bigint) => { w32().PostMessageW(hwnd, 0x0010, 0, 0); };
export const winRemoteSession = () => w32().GetSystemMetrics(0x1000) !== 0;

const VK = { TAB: 0x09, ESC: 0x1b, F4: 0x73, F11: 0x7a, SNAP: 0x2c, LWIN: 0x5b, RWIN: 0x5c, APPS: 0x5d, SPACE: 0x20, CTRL: 0x11, SHIFT: 0x10 };
let hook: number | bigint = 0, cb: any = null, timer: NodeJS.Timeout | null = null;
/**
 * Клавиши, которыми выходят из окна: Win, Alt+Tab, Alt+Esc, Alt+F4, Alt+Пробел,
 * Ctrl+Esc, Ctrl+Shift+Esc, PrintScreen. Ctrl+Alt+Del система перехватить не даёт.
 */
export function winBlockKeys(onBlocked: (name: string) => void): () => void {
  const w = w32();
  cb = koffi.register((code: number, wp: number | bigint, lp: any) => {
    if (code === 0) {
      const k = koffi.decode(lp, "SffKey") as { vkCode: number; flags: number };
      const alt = !!(k.flags & 0x20), vk = k.vkCode;
      const ctrl = !!(w.GetAsyncKeyState(VK.CTRL) & 0x8000);
      const name = vk === VK.LWIN || vk === VK.RWIN ? "Win" : vk === VK.APPS ? "Menu" : vk === VK.SNAP ? "PrintScreen" : alt && vk === VK.TAB ? "Alt+Tab" : alt && vk === VK.ESC ? "Alt+Esc" : alt && vk === VK.F4 ? "Alt+F4"
        : alt && vk === VK.SPACE ? "Alt+Space" : ctrl && vk === VK.ESC ? "Ctrl+Esc" : "";
      if (name) { if (Number(wp) === 0x100 || Number(wp) === 0x104) setImmediate(onBlocked, name); return 1; }
    }
    return w.CallNextHookEx(0, code, wp, lp);
  }, koffi.pointer(w.hookProto));
  const put = () => { const old = hook; hook = w.SetWindowsHookExW(13, cb, w.GetModuleHandleW(null), 0); if (old) w.UnhookWindowsHookEx(old); };
  put();
  // Если программа задумалась дольше 0,3 с, Windows молча снимает перехват — ставим заново.
  timer = setInterval(put, 4000);
  return () => { if (timer) clearInterval(timer); timer = null; if (hook) w.UnhookWindowsHookEx(hook); hook = 0; if (cb) koffi.unregister(cb); cb = null; };
}

// ── Mac ─────────────────────────────────────────────────────────────────

let objc: null | { cls: Fn; sel: Fn; byPid: Fn; send: Fn; get: Fn; setOpt: Fn } = null;
function appkit() {
  if (objc) return objc;
  const l = koffi.load("/usr/lib/libobjc.A.dylib"); koffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
  return objc = {
    cls: l.func("void *objc_getClass(const char *n)"), sel: l.func("void *sel_registerName(const char *n)"),
    byPid: l.func("objc_msgSend", "void *", ["void *", "void *", "int"]), send: l.func("objc_msgSend", "bool", ["void *", "void *"]),
    get: l.func("objc_msgSend", "void *", ["void *", "void *"]), setOpt: l.func("objc_msgSend", "void", ["void *", "void *", "uint64"]),
  };
}
/**
 * Убрать строку меню и Dock, отключить Cmd+Tab, Mission Control, принудительное
 * завершение, выход из системы и «Скрыть». Действует, пока программа впереди.
 */
export function macKiosk(on: boolean) {
  const o = appkit();
  // HideDock, HideMenuBar, DisableAppleMenu, ProcessSwitching, ForceQuit, SessionTermination, HideApplication
  o.setOpt(o.get(o.cls("NSApplication"), o.sel("sharedApplication")), o.sel("setPresentationOptions:"), on ? 2 | 8 | 16 | 32 | 64 | 128 | 256 : 0);
}
/** Обычное «Завершить»: программа сама предложит сохранить файлы. Разрешений не требует. */
export function macQuit(pid: number): boolean {
  const o = appkit();
  const a = o.byPid(o.cls("NSRunningApplication"), o.sel("runningApplicationWithProcessIdentifier:"), pid);
  return a ? !!o.send(a, o.sel("terminate")) : false;
}
