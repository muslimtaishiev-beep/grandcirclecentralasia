import admin from "firebase-admin";
import { randomBytes } from "crypto";
import { appUrl } from "./emailEvents.js";
import { sendStaffInviteEmail } from "../../emailService.js";
import { resolveWorkspaceConfig } from "../shared/workspaceConfig.js";

/**
 * Ссылка «установить пароль», которая живёт неделю. Ссылка Firebase сгорает
 * через час — сотрудник открывал письмо на следующий день и не мог войти.
 * Поэтому в письме — наш адрес; при открытии он выпускает свежую ссылку
 * Firebase и перенаправляет на неё.
 */
export const PASSWORD_LINK_DAYS = 7;
const COLL = "password_links";

export async function issuePasswordLink(uid: string, email: string): Promise<string> {
  const token = randomBytes(24).toString("base64url");
  await admin.firestore().collection(COLL).doc(token).set({ uid, email: email.trim().toLowerCase(), at: Date.now(), exp: Date.now() + PASSWORD_LINK_DAYS * 86_400_000 });
  return `${await appUrl()}/api/auth/password-link/${token}`;
}

/** Свежая ссылка Firebase по нашей; null — ссылка неизвестна или срок вышел. */
export async function redeemPasswordLink(token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const d = (await admin.firestore().collection(COLL).doc(token).get()).data();
  if (!d || Number(d.exp) < Date.now()) return null;
  // Почта учётной записи могла смениться — берём текущую.
  const u = await admin.auth().getUser(String(d.uid)).catch(() => null);
  if (!u?.email) return null;
  const fb = new URL(await admin.auth().generatePasswordResetLink(u.email));
  const code = fb.searchParams.get("oobCode");
  // Своё окно «новый пароль» на странице входа — на русском и в оформлении
  // платформы; без кода — страница Firebase как есть.
  return code ? `${await appUrl()}/login?mode=resetPassword&oobCode=${encodeURIComponent(code)}` : fb.toString();
}

/** Человек ещё ни разу не входил — ему нужна ссылка установки пароля, а не «войти». */
export const neverSignedIn = (u: admin.auth.UserRecord) => !u.metadata.lastSignInTime;

/**
 * Одно письмо на все случаи: приглашение нового сотрудника, повторное
 * приглашение того, кто так и не вошёл, и сброс пароля из карточки.
 * Письмо — от организации, через её почту, с записью в журнал.
 */
export async function sendPasswordSetup(p: {
  tenantId: string; user: admin.auth.UserRecord; fullName?: string; role?: string; kind: "invite" | "reset";
}): Promise<{ sent: boolean; reason?: string; link: string }> {
  const email = p.user.email || "";
  if (!email) return { sent: false, reason: "У учётной записи нет почты", link: "" };
  const t = (await admin.firestore().collection("tenants").doc(p.tenantId).get()).data() || {};
  const link = await issuePasswordLink(p.user.uid, email);
  const r = await sendStaffInviteEmail({
    tenantId: p.tenantId,
    email: resolveWorkspaceConfig(t.workspaceConfig).email,
    to: email,
    fullName: p.fullName || p.user.displayName || email.split("@")[0],
    tenantName: String(t.name || "Организация"),
    role: p.role || "",
    resetLink: link,
    mode: p.kind === "reset" ? "reset" : "invite",
  });
  return { ...r, link };
}
