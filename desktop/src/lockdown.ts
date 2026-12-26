import { app, BrowserWindow, powerMonitor, powerSaveBlocker, screen } from "electron";
import { PLATFORM, type AppEvent, type LockOptions } from "./env";
import { closeApps, listApps, remoteSigns, virtualMachine } from "./apps";
import { macKiosk, winBlockKeys } from "./native";

/**
 * Блокировка на время теста: одно окно на весь экран поверх остальных,
 * посторонние программы закрываются, попытки уйти записываются.
 */
type Emit = (e: AppEvent) => void;
export class Lockdown {
  on = false;
  opts: LockOptions | null = null;
  private covers: BrowserWindow[] = [];
  private stops: (() => void)[] = [];
  private known = new Set<string>();
  private closing = false;
  constructor(private win: () => BrowserWindow | null, private emit: Emit) {}

  async start(o: LockOptions): Promise<void> {
    if (this.on) { this.opts = o; this.hold(); return; }
    const w = this.win(); if (!w) throw new Error("Окно закрыто");
    this.on = true; this.opts = o; this.known.clear();
    if (o.capture) w.setContentProtection(true);
    w.setMinimizable(false); w.setClosable(false);
    // Показывать и поверх чужих полноэкранных пространств: для этого macOS на время убирает значок из Dock.
    // Окно, показанное до этого, к чужим пространствам не присоединяется — показываем заново.
    if (PLATFORM === "mac") { app.dock?.hide(); w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); w.hide(); w.show(); }
    this.hold(); this.cover();

    const blocker = powerSaveBlocker.start("prevent-display-sleep"); this.stops.push(() => powerSaveBlocker.stop(blocker));
    if (PLATFORM === "win") {
      try {
        const last = new Map<string, number>();
        this.stops.push(winBlockKeys(k => { const t = Date.now(); if (t - (last.get(k) || 0) > 5000) { last.set(k, t); this.emit({ t: "KEY_BLOCKED", d: k }); } }));
      } catch (e) { console.error("клавиши:", e); }
    }
    // Фокус ушёл — возвращаем. Само событие и его длительность запишет страница теста.
    const blur = () => { for (const ms of [0, 60, 400, 1500]) setTimeout(() => this.hold(), ms); };
    w.on("blur", blur); this.stops.push(() => { if (!w.isDestroyed()) w.off("blur", blur); });
    const keep = setInterval(() => { if (!w.isDestroyed() && (!w.isFocused() || !this.full(w))) this.hold(); }, 1000); this.stops.push(() => clearInterval(keep));

    // До начала теста второй монитор не пропустит проверка; здесь — продолжение начатой работы.
    if (o.singleDisplay && screen.getAllDisplays().length > 1) this.emit({ t: "DISPLAY" });
    const added = () => { this.cover(); if (o.singleDisplay) this.emit({ t: "DISPLAY" }); };
    const moved = () => { this.cover(); this.hold(); };
    screen.on("display-added", added); screen.on("display-removed", moved); screen.on("display-metrics-changed", moved);
    this.stops.push(() => { screen.off("display-added", added); screen.off("display-removed", moved); screen.off("display-metrics-changed", moved); });

    let slept = 0; const sleep = () => { slept ||= Date.now(); }, wake = () => { if (slept) { this.emit({ t: "SLEEP", ms: Date.now() - slept }); slept = 0; this.hold(); } };
    const secure = () => { if (PLATFORM === "win") this.emit({ t: "SECURE_SCREEN" }); sleep(); };
    powerMonitor.on("suspend", sleep); powerMonitor.on("resume", wake); powerMonitor.on("lock-screen", secure); powerMonitor.on("unlock-screen", wake);
    this.stops.push(() => { powerMonitor.off("suspend", sleep); powerMonitor.off("resume", wake); powerMonitor.off("lock-screen", secure); powerMonitor.off("unlock-screen", wake); });

    if (o.closeApps) { const t = setInterval(() => void this.sweep(), 4000); this.stops.push(() => clearInterval(t)); void this.sweep(); }
    if (o.remote) {
      const seen = new Set<string>();
      const look = async () => { for (const r of await remoteSigns(o.allowApps)) if (this.on && !seen.has(r)) { seen.add(r); this.emit({ t: "REMOTE", d: r }); } };
      const t = setInterval(() => void look(), 30_000); this.stops.push(() => clearInterval(t)); void look();
      void virtualMachine().then(v => { if (v && this.on) this.emit({ t: "VM", d: v }); });
    }
  }
  private full = (w: BrowserWindow) => (PLATFORM === "mac" ? w.isSimpleFullScreen() : w.isKiosk());
  /** Окно на месте, сверху и в фокусе. */
  hold() {
    const w = this.win(); if (!this.on || !w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    // На Mac — не «полный экран» системы: тот живёт в отдельном пространстве, из него уводят жест и
    // уведомление, а сверху выезжает полоса с кнопками окна. Здесь окно просто закрывает весь экран.
    if (!this.full(w)) { if (PLATFORM === "mac") w.setSimpleFullScreen(true); else w.setKiosk(true); }
    if (PLATFORM === "mac") macKiosk(true);
    w.setAlwaysOnTop(true, "screen-saver"); w.show(); w.moveTop();
    if (PLATFORM === "mac") app.focus({ steal: true });
    w.focus(); if (!w.webContents.isFocused()) w.webContents.focus();
  }
  /** Остальные экраны закрыты пустыми окнами. */
  private cover() {
    for (const c of this.covers) if (!c.isDestroyed()) c.destroy();
    this.covers = [];
    const w = this.win(); if (!this.on || !w) return;
    const mine = screen.getDisplayMatching(w.getBounds()).id;
    for (const d of screen.getAllDisplays()) {
      if (d.id === mine) continue;
      const c = new BrowserWindow({ ...d.bounds, frame: false, focusable: false, movable: false, resizable: false, skipTaskbar: true, backgroundColor: "#111111", enableLargerThanScreen: true, show: false });
      c.setAlwaysOnTop(true, "screen-saver"); c.setBounds(d.bounds); c.showInactive(); this.covers.push(c);
    }
  }
  /** Программа, открытая во время теста: записать и закрыть. */
  private async sweep() {
    if (this.closing || !this.on || !this.opts) return;
    this.closing = true;
    try {
      const allow = this.opts.allowApps;
      const now = await listApps(allow); if (!now.length || !this.on) { this.known.clear(); return; }
      for (const a of now) if (!this.known.has(a.name)) { this.known.add(a.name); this.emit({ t: "APP_OPENED", d: a.name }); }
      const r = await closeApps(allow);
      for (const a of r.closed) this.known.delete(a.name);
      for (const a of r.stuck) if (!this.known.has(`!${a.name}`)) { this.known.add(`!${a.name}`); this.emit({ t: "APP_STUCK", d: a.name }); }
      this.hold();
    } catch (e) { console.error("программы:", e); } finally { this.closing = false; }
  }
  stop() {
    if (!this.on) return;
    this.on = false; this.opts = null;
    for (const s of this.stops.splice(0)) { try { s(); } catch (e) { console.error(e); } }
    for (const c of this.covers) if (!c.isDestroyed()) c.destroy(); this.covers = [];
    const w = this.win(); if (!w || w.isDestroyed()) return;
    w.setAlwaysOnTop(false); if (PLATFORM === "mac") { w.setSimpleFullScreen(false); macKiosk(false); } else w.setKiosk(false); w.setClosable(true); w.setMinimizable(true); w.setContentProtection(false);
    if (PLATFORM === "mac") { w.setVisibleOnAllWorkspaces(false, { skipTransformProcessType: true }); void app.dock?.show(); }
  }
}
