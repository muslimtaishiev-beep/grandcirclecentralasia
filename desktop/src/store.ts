import { app } from "electron";
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { KEY, type StoredWork } from "./env";

/**
 * Копия работы на компьютере. Зашифрована ключом программы: ученик не
 * прочитает и не поправит файл руками. Системная связка ключей не
 * используется — на Mac она показала бы окно с паролем посреди теста.
 */
const file = () => join(app.getPath("userData"), "work.bin");
const keyOf = (salt: Buffer) => createHmac("sha256", KEY).update(salt).digest();
let queue: Promise<unknown> = Promise.resolve();

export function saveWork(w: StoredWork | null): Promise<void> {
  const run = queue.then(async () => {
    if (!w) { await fs.rm(file(), { force: true }); return; }
    const salt = randomBytes(16), iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", keyOf(salt), iv);
    const body = Buffer.concat([c.update(JSON.stringify(w), "utf8"), c.final()]);
    // Сначала рядом, потом замена: выключение посреди записи не портит прежнюю копию.
    await fs.writeFile(file() + ".new", Buffer.concat([salt, iv, c.getAuthTag(), body]), { mode: 0o600 });
    await fs.rename(file() + ".new", file());
  });
  queue = run.catch(() => {});
  return run;
}
export async function loadWork(): Promise<StoredWork | null> {
  await queue;
  try {
    const b = await fs.readFile(file());
    const d = createDecipheriv("aes-256-gcm", keyOf(b.subarray(0, 16)), b.subarray(16, 28)); d.setAuthTag(b.subarray(28, 44));
    return JSON.parse(Buffer.concat([d.update(b.subarray(44)), d.final()]).toString("utf8")) as StoredWork;
  } catch { return null; }
}
