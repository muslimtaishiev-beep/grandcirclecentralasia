import { auth } from "./firebase";

/** Запрос к API кабинета с входом; ошибка — Error с текстом сервера. */
export async function orgApi<T = Record<string, unknown>>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = await auth.currentUser?.getIdToken();
  const r = await fetch(path, {
    method: init.method || "GET",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  }).catch(() => { throw new Error("Нет связи с сервером"); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) throw new Error(j.error || `Ошибка ${r.status}`);
  return j as T;
}
