import { contextBridge, ipcRenderer } from "electron";
declare const __ORIGIN__: string; declare const __VERSION__: string;

/** Узкий мост: только для страниц нашего сайта и своей страницы «нет связи». Вызовы проверяет главный процесс. */
const here = window.location.origin === __ORIGIN__ || window.location.protocol === "file:";
if (here && window.top === window) {
  const platform = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
  const on = (ch: string, cb: (...a: any[]) => void) => { const h = (_e: unknown, ...a: any[]) => cb(...a); ipcRenderer.on(ch, h); return () => { ipcRenderer.removeListener(ch, h); }; };
  const call = (name: string) => (...a: unknown[]) => ipcRenderer.invoke(`exam:${name}`, ...a);
  const methods = ["check", "closeApps", "lock", "unlock", "save", "load", "saveFile", "openExternal", "staff", "reload", "quit"];
  const api: Record<string, unknown> = {
    version: __VERSION__, platform,
    ...Object.fromEntries(methods.map(m => [m, call(m)])),
    // События, случившиеся до загрузки страницы, главный процесс придержал — забираем при подписке.
    onEvent: (cb: (e: unknown) => void) => { const off = on("exam:event", cb); ipcRenderer.send("exam:listen"); return off; },
    onEmergency: (cb: () => void) => on("exam:emergency", () => cb()),
  };
  if (window.location.protocol === "file:") { api.home = call("home"); api.emergencyUnlock = call("emergencyUnlock"); }
  contextBridge.exposeInMainWorld("examApp", api);
}
