declare const __ORIGIN__: string; declare const __KEY__: string; declare const __TEST__: boolean; declare const __VERSION__: string;
export const ORIGIN = __ORIGIN__, KEY = __KEY__, TEST = __TEST__, VERSION = __VERSION__;
export const PLATFORM: "mac" | "win" | "linux" = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
export interface RunningApp { id: string; name: string }
export interface MachineCheck { apps: RunningApp[]; displays: number; remote: string[]; vm: string | null }
export interface LockOptions { closeApps: boolean; allowApps: string[]; capture: boolean; singleDisplay: boolean; remote: boolean }
export interface AppEvent { t: string; s?: "INFO" | "LOW" | "MEDIUM" | "HIGH"; d?: string; ms?: number }
export interface StoredWork { code: string; token: string; shortId: string; title: string; name: string; at: number; answers: Record<string, string>; offline: { salt: string; iter: number; hash: string } | null; running: boolean }
