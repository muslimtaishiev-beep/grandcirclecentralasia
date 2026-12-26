import type { Severity } from "../../../shared/examSecurity";

/** Мост к программе для Mac и Windows (desktop/preload). В обычном браузере его нет. */
export interface RunningApp { id: string; name: string }
export interface MachineCheck { apps: RunningApp[]; displays: number; remote: string[]; vm: string | null }
export interface LockOptions { closeApps: boolean; allowApps: string[]; capture: boolean; singleDisplay: boolean; remote: boolean }
export interface AppEvent { t: string; s?: Severity; d?: string; ms?: number }
export interface OfflineProof { salt: string; iter: number; hash: string }
/** Что программа хранит у себя (зашифрованно), чтобы продолжить и сохранить работу в файл без связи. */
export interface StoredWork { code: string; token: string; shortId: string; title: string; name: string; at: number; answers: Record<string, string>; offline: OfflineProof | null; running: boolean }
export interface ExamBridge {
  version: string;
  platform: "mac" | "win" | "linux";
  check(o: { allowApps: string[] }): Promise<MachineCheck>;
  /** Закрыть программы: обычным образом, через 10 секунд — принудительно. Возвращает не закрывшиеся. */
  closeApps(o: { allowApps: string[] }): Promise<{ closed: RunningApp[]; stuck: RunningApp[] }>;
  lock(o: LockOptions): Promise<{ ok: boolean }>;
  unlock(): Promise<void>;
  save(work: StoredWork | null): Promise<void>;
  load(): Promise<StoredWork | null>;
  saveFile(name: string, text: string): Promise<boolean>;
  openExternal(url: string): Promise<void>;
  staff(path: string): Promise<void>;
  reload(): Promise<void>;
  quit(): Promise<void>;
  onEvent(cb: (e: AppEvent) => void): () => void;
  /** Проктор удержал экстренное сочетание. */
  onEmergency(cb: () => void): () => void;
}
declare global { interface Window { examApp?: ExamBridge } }
export const bridge = (): ExamBridge | null => (typeof window !== "undefined" && window.examApp) || null;
