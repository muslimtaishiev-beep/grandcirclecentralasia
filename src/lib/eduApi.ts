import { auth } from "./firebase";

/** Запрос к API кабинета с токеном входа; ошибка — текст сервера. */
export async function apiCall<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : "";
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.success === false) throw Object.assign(new Error(j.error || `Ошибка ${res.status}`), { status: res.status, data: j }) as ApiError;
  return j as T;
}
/** Ошибка API: текст для человека, код ответа и тело (например { lost: true }). */
export type ApiError = Error & { status: number; data: Record<string, any> };
export const post = <T = any>(path: string, body?: unknown) => apiCall<T>(path, { method: "POST", body: JSON.stringify(body ?? {}) });
export const put = <T = any>(path: string, body?: unknown) => apiCall<T>(path, { method: "PUT", body: JSON.stringify(body ?? {}) });
export const del = <T = any>(path: string) => apiCall<T>(path, { method: "DELETE" });
