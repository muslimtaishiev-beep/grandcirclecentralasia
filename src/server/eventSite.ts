import admin from "firebase-admin";
import { sanitizeEventSite, type EventSite } from "../shared/eventSite.js";

/** Сайт мероприятия: чьё содержимое показывает главная страница и где оно лежит. */
const db = () => admin.firestore();
export const siteRef = (t: string) => db().collection("tenants").doc(t).collection("site").doc("main");

let mainCache: { at: number; id: string } | null = null;
/** Организация, чей сайт открывается на главной (platform_config/main_site); пусто — не назначена. */
export async function mainSiteTenant(): Promise<string> {
  if (mainCache && Date.now() - mainCache.at < 60_000) return mainCache.id;
  const id = String((await db().collection("platform_config").doc("main_site").get()).data()?.tenantId || "");
  mainCache = { at: Date.now(), id };
  return id;
}

/** Содержимое сайта; null — ещё не заполняли. */
export async function loadSite(t: string): Promise<EventSite | null> {
  if (!t) return null;
  const d = (await siteRef(t).get()).data();
  return d ? sanitizeEventSite(d) : null;
}
