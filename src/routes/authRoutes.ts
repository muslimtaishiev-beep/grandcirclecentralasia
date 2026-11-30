import { Router } from "express";
import { sanitizePlacement } from "../shared/staffPlacement.js";
import { hasFullAccess, isPermissionKey } from "../shared/permissions.js";
import admin from "firebase-admin";
import { sendStaffInviteEmail } from "../../emailService.js";
import { accessChangeDenied, callerPermissions, existingMembership, rolePermissions } from "../server/access.js";
import { appUrl } from "../server/emailEvents.js";
import { randomBytes } from "crypto";
import { syncClaims } from "../server/claims.js";
import { verifySession } from "../server/session.js";
import { recordLogin, deviceOf, ipOf } from "../server/loginAlerts.js";
import { actorOf, writeAudit } from "../server/audit.js";
import { resolveWorkspaceConfig } from "../shared/workspaceConfig.js";
import { neverSignedIn, redeemPasswordLink, sendPasswordSetup } from "../server/passwordLink.js";

const router = Router();

// Middleware to verify Firebase Auth token
export const requireFirebaseAuth = async (req: any, res: any, next: any) => {
  const authHeader = req.headers["authorization"] || "";
  const token = authHeader.replace("Bearer ", "").trim();

  if (!token) {
    return res.status(401).json({ error: "Unauthorized: Missing token" });
  }

  try {
    const decodedToken = await verifySession(token);
    req.user = decodedToken;
    next();
  } catch (error: any) {
    // «Выйти везде» или «Это не я» — клиент выходит и просит войти заново.
    if (error?.code === "SESSION_REVOKED") return res.status(401).json({ error: error.message, code: "SESSION_REVOKED" });
    // NOTE: a "fail-safe" fallback used to decode the JWT payload WITHOUT
    // verifying its signature and accept any uid/sub/email it contained — an
    // authentication bypass for every endpoint behind this middleware
    // (/api/auth/me, staff invites). Signature verification is now mandatory.
    return res.status(401).json({ error: "Unauthorized: Invalid token" });
  }
};

// GET /api/auth/me - Get current user profile and memberships
router.get("/me", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const uid = req.user.uid;
    const db = admin.firestore();

    // Get user profile
    const userDoc = await db.collection("users").doc(uid).get();
    let userData = userDoc.data();

    // This endpoint runs on every page render, so a log line per call would
    // bury the audit trail in noise. Only a genuinely new session is recorded:
    // a first-ever profile, or a gap of more than 30 minutes since the last
    // seen request. That gives one row per sign-in, which is what an audit
    // reader actually wants.
    const SESSION_GAP_MS = 30 * 60 * 1000;
    let isNewSession = false;

    if (!userDoc.exists) {
      isNewSession = true;
      userData = {
        id: uid,
        email: req.user.email,
        displayName: req.user.name || req.user.email?.split("@")[0] || "User",
        avatarUrl: req.user.picture || null,
        globalRole: "user",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        lastLoginAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      await db.collection("users").doc(uid).set(userData);
    } else {
      const prev = userData?.lastLoginAt;
      const prevMs = prev?.toMillis ? prev.toMillis() : (prev ? Date.parse(prev) : 0);
      isNewSession = !prevMs || (Date.now() - prevMs) > SESSION_GAP_MS;
      await db.collection("users").doc(uid).update({
        lastLoginAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      userData.lastLoginAt = new Date().toISOString();
    }

    // Каждый новый вход (новый auth_time) — в журнал входов и оповещение в Telegram.
    await recordLogin(req, uid, userData || {}).catch(e => console.error("[login] record:", e?.message));

    if (isNewSession) {
      db.collection("audit_logs").add({
        timestamp: admin.firestore.Timestamp.now(),
        createdAt: new Date().toISOString(),
        action: "LOGIN_SUCCESS",
        tenantId: userData?.defaultTenantId || "unknown",
        actorUid: uid,
        actorEmail: req.user.email || "",
        actorName: userData?.displayName || "",
        ip: (req.headers["x-forwarded-for"] || "").toString().split(",")[0].trim() || req.ip || "",
        userAgent: (req.headers["user-agent"] || "").toString().slice(0, 200),
      }).catch(() => {});
    }

    // Get all memberships for user
    const membershipsSnapshot = await db
      .collection("memberships")
      .where("userId", "==", uid)
      .get();

    let memberships = membershipsSnapshot.docs.map((doc) => doc.data());

    // Link orphaned memberships: TenantProvisioningService.provisionNewTenant creates
    // the owner's membership by email BEFORE that person necessarily has a Firebase
    // Auth account, so it's written with no userId. Without this, that membership is
    // permanently invisible to the userId-keyed query above even after the owner signs
    // up/logs in with the matching email — they'd never see their own organization.
    //
    // Только при ПОДТВЕРЖДЁННОЙ почте: иначе достаточно зарегистрироваться с
    // чужим адресом, чтобы забрать чужое членство владельца.
    if (req.user.email && req.user.email_verified === true) {
      const emailRaw = String(req.user.email);
      const emailLc = emailRaw.toLowerCase();
      const seen = new Set<string>();
      const snaps = await Promise.all(
        [...new Set([emailRaw, emailLc])].map(e => db.collection("memberships").where("email", "==", e).get())
      );
      const orphanedDocs = snaps.flatMap(sn => sn.docs).filter(d => (seen.has(d.id) ? false : (seen.add(d.id), true)));
      const linkable = orphanedDocs.filter(d => !d.data().userId);
      if (linkable.length > 0) {
        await Promise.all(linkable.map(d => d.ref.update({ userId: uid, status: d.data().status || 'active' })));
        const relinked = linkable.map(d => ({ ...d.data(), userId: uid, status: d.data().status || 'active' }));
        memberships = [...memberships, ...relinked];
      }
    }

    // Членство по users.defaultTenantId здесь больше НЕ создаётся: это поле
    // пользователь мог записать себе сам и войти в любую организацию.
    // Членства заводят только приглашение и провижининг — на сервере.

    // Sync Firebase Auth custom claims with active tenant memberships so that
    // firestore.rules can enforce real tenant isolation (resource.data.tenantId
    // in request.auth.token.tenantIds) instead of just "is authenticated", AND
    // per-tenant admin authority (tenantAdminIds) instead of any member being
    // able to rewrite roles/permissions in their own tenant.
    const activeMemberships = memberships.filter((m: any) => m.status === 'active');
    const activeTenantIds = Array.from(new Set(activeMemberships.map((m: any) => m.tenantId).filter(Boolean)));
    // Claims считаются из прав (должность + личные), а не из названия роли.
    const claimsChanged = await syncClaims(db, uid, req.user);

    // Вход — в журнал каждой организации, один раз за сеанс (id по auth_time).
    const authTime = Number(req.user?.auth_time) || 0;
    if (authTime) {
      const ua = String(req.headers?.["user-agent"] || "").slice(0, 300);
      await Promise.all(activeTenantIds.map((t: any) => writeAudit(db, String(t), {
        actor: actorOf(req.user), action: "login", section: "security",
        target: { kind: "member", id: uid, name: String(req.user?.name || req.user?.email || "") },
        detail: `${deviceOf(ua)} · IP ${ipOf(req) || "—"}`,
      }, `login_${uid}_${authTime}`)));
    }

    return res.json({
      success: true,
      user: userData,
      memberships,
      tenantIds: activeTenantIds,
      claimsRefreshed: claimsChanged,
    });
  } catch (error: any) {
    console.error("[Auth/Me] Error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * Техническая причина отказа почты → понятная фраза для руководителя.
 *
 * «Microsoft 365: Access denied» ничего не говорит человеку, который
 * добавляет сотрудника: ему нужно знать, что делать дальше.
 */
function emailInviteHint(reason?: string): string {
  const raw = String(reason || "");
  if (/not configured|не настроена/i.test(raw)) return "Отправка писем не настроена.";
  if (/domain|verif/i.test(raw)) return "Домен отправителя не подтверждён у почтового сервиса.";
  if (/invalid recipient|recipient|Нет адреса/i.test(raw)) return "Адрес почты записан с ошибкой.";
  if (/rate|limit|quota/i.test(raw)) return "Почтовый сервис временно ограничил отправку — попробуйте позже.";
  return raw ? `Почтовый сервис отказал: ${raw}` : "Письмо отправить не удалось.";
}

// GET /api/auth/password-link/:token — ссылка из письма «установить пароль»:
// выпускаем свежую ссылку Firebase (её срок — час) и перенаправляем.
router.get("/password-link/:token", async (req: any, res: any) => {
  try {
    const link = await redeemPasswordLink(String(req.params.token || ""));
    if (link) return res.redirect(302, link);
    return res.redirect(302, `${await appUrl()}/login?linkExpired=1`);
  } catch (e: any) {
    console.error("[Auth/PasswordLink]", e?.message);
    return res.redirect(302, `${await appUrl()}/login?linkExpired=1`);
  }
});

// POST /api/auth/send-employee-invite - Create user and send invite email
router.post("/send-employee-invite", requireFirebaseAuth, async (req: any, res: any) => {
  try {
    const { email, fullName, tenantName, tenantId, permissions, role, customRoleId } = req.body;
    if (!email) return res.status(400).json({ error: "Missing email" });
    // Организация обязательна. Раньше без неё подставлялась Академия — и
    // приглашение из любой другой компании уходило туда.
    if (!tenantId) return res.status(400).json({ success: false, error: "Не указана организация" });

    const db = admin.firestore();
    const targetTenantId = String(tenantId);
    const targetTenantDoc = await db.collection("tenants").doc(targetTenantId).get();
    if (!targetTenantDoc.exists) return res.status(404).json({ success: false, error: "Организация не найдена" });
    // Название организации — из её документа, а не из тела запроса и не
    // «Академия» по умолчанию: письмо приглашённому должно быть от его компании.
    const orgName = String(targetTenantDoc.data()?.name || tenantName || "Организация").trim();

    // SECURITY: only a tenant admin/owner (or platform superadmin) may invite staff
    // into a tenant. Without this check, any authenticated member of ANY tenant
    // could grant arbitrary permissions (including canManageOrganization) to a
    // brand new membership in a tenant they merely belong to.
    // Приглашать может тот, у кого есть право «Управление сотрудниками»
    // (или суперадмин) — считается из должности и личных прав.
    const isSuperadminDoc = await db.collection("superadmins").doc(req.user.uid).get();
    const callerIsSA = req.user?.isSuperadmin === true || isSuperadminDoc.exists;
    const mine = await callerPermissions(db, req.user.uid, targetTenantId, { ...req.user, isSuperadmin: callerIsSA });
    if (!callerIsSA && !mine.has("team:manage")) {
      return res.status(403).json({
        success: false,
        error: "Нужно право «Управление сотрудниками», чтобы приглашать людей в организацию.",
      });
    }
    // Системные роли (владелец, администратор) этим путём не выдаются.
    if (hasFullAccess(role)) {
      return res.status(400).json({ success: false, error: "Системную роль назначает владелец в разделе «Роли и доступы»" });
    }
    // Доступ проверяется ДО создания учётной записи: отказ не должен оставлять
    // пустой аккаунт. Должность и личные права — не шире прав приглашающего.
    const invitedRole = customRoleId ? await rolePermissions(db, targetTenantId, String(customRoleId)) : null;
    if (customRoleId && !invitedRole) return res.status(400).json({ success: false, error: "Должность не найдена в этой организации" });
    const invitedPerms = invitedRole ? [...invitedRole.perms] : (Array.isArray(permissions) ? permissions : []).filter(isPermissionKey);
    const deniedInvite = await accessChangeDenied(db, { uid: req.user.uid, isSuperadmin: callerIsSA }, targetTenantId, null, invitedPerms);
    if (deniedInvite) return res.status(403).json({ success: false, error: deniedInvite });
    // Уже сотрудник — повторное приглашение меняет его доступ: те же правила,
    // что при смене должности. Членство ищем по паре «пользователь +
    // организация»: у старых организаций id не mem_<uid>_<org>, и поиск по
    // номеру не видел владельца — появлялся дубль «Работник».
    let known: any = null;
    try { known = await admin.auth().getUserByEmail(email); }
    catch (e: any) { if (e?.code !== "auth/user-not-found") throw e; }
    const was = known ? await existingMembership(db, known.uid, targetTenantId) : null;
    if (was) {
      if (hasFullAccess(was.role) && !callerIsSA) {
        return res.status(403).json({ success: false, error: "Этот сотрудник — владелец или администратор организации" });
      }
      const deniedExisting = await accessChangeDenied(db, { uid: req.user.uid, isSuperadmin: callerIsSA }, targetTenantId, was, invitedPerms);
      if (deniedExisting) return res.status(403).json({ success: false, error: deniedExisting });
    }

    // 1. Create or get user in Firebase Auth. createdNow — аккаунт заведён
    // этим запросом: только тогда допустима ссылка «установить пароль».
    let userRecord: any = known;
    let createdNow = false;
    if (userRecord) {
      if (fullName && !userRecord.displayName) {
        await admin.auth().updateUser(userRecord.uid, { displayName: fullName });
      }
    } else {
      userRecord = await admin.auth().createUser({
        email,
        displayName: fullName,
        password: `${randomBytes(18).toString("base64url")}aA1!`,
      });
      createdNow = true;
    }

    const uid = userRecord.uid;

    // 2. Профиль users — только для нового аккаунта: чужой существующий
    // профиль (имя, организация по умолчанию) приглашение не переписывает.
    if (createdNow) await db.collection("users").doc(uid).set({
      id: uid,
      email: email.trim().toLowerCase(),
      displayName: fullName || email.split("@")[0],
      defaultTenantId: targetTenantId,
      globalRole: "user",
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

    // 3. Create or Update active membership record linking user to tenant
    //
    // Единая модель доступа: если передана должность (customRoleId), доступ
    // идёт от неё, а личные permissions не проставляются — иначе новичок
    // получал легаси-набор булевых прав в обход должности, и два экрана
    // показывали разное. Название роли берём из документа должности, чтобы в
    // карточке сотрудника сразу читалось «Волонтёр», а не «Работник».
    const resolvedRole = String(role || "Работник").trim().slice(0, 40);
    // Одно членство на человека в организации: повторное приглашение правит
    // существующий документ (каким бы ни был его id), а не создаёт второй.
    const membershipId = was?.id || `mem_${uid}_${targetTenantId}`;
    const membershipDoc: Record<string, any> = {
      id: membershipId,
      userId: uid,
      tenantId: targetTenantId,
      displayName: fullName || email.split("@")[0],
      email: email.trim().toLowerCase(),
      status: "active",
      invitedBy: req.user?.uid || "admin",
      joinedAt: admin.firestore.FieldValue.serverTimestamp()
    };
    if (invitedRole) {
      // Должность этой же организации (проверено выше) — доступ идёт от неё.
      membershipDoc.customRoleId = String(customRoleId);
      membershipDoc.role = invitedRole.name || resolvedRole;
      membershipDoc.permissions = [];
    } else {
      membershipDoc.role = resolvedRole;
      // Права — ровно отмеченные галочками (проверены выше).
      membershipDoc.permissions = invitedPerms;
    }
    // Где работает (классы, предметы, группы) — сразу при приглашении, если указали.
    if (req.body?.placement) { const p = sanitizePlacement(req.body.placement); Object.assign(membershipDoc, { grades: p.grades, classes: p.classes, levels: p.levels, subjects: p.subjects, groups: p.groups }); }
    await db.collection("memberships").doc(membershipId).set(membershipDoc, { merge: true });
    await writeAudit(db, targetTenantId, { actor: actorOf(req.user), action: was ? "role.change" : "invite", section: was ? "access" : "staff", target: { kind: "member", id: uid, name: String(membershipDoc.displayName || "") }, detail: `${String(email || "")} · ${String(membershipDoc.role || "")}` });

    // Claims приглашённого — из его прав, чтобы правила Firestore применились
    // после первого обновления токена.
    let claimsSynced = true;
    try { await syncClaims(db, uid); }
    catch (e: any) {
      claimsSynced = false;
      console.error("[Auth/Invite] пересчёт прав не удался:", e?.message);
    }

    // 4. Send a branded Russian invite email (via Microsoft 365) carrying a real Firebase
    // password-reset link — replaces the old sendOobCode call, which only fires
    // Firebase's default (unbranded, English-first) template with no control over
    // content or language.
    // Новый аккаунт или тот, кто так и не вошёл, — письмо «установить пароль»
    // (ссылка живёт неделю). Входивший раньше — «вас добавили» со ссылкой на вход.
    const needsPassword = createdNow || neverSignedIn(userRecord);
    let emailResult: { sent: boolean; reason?: string } = { sent: false, reason: "not attempted" };
    let resetLink = "";
    try {
      if (needsPassword) {
        const r = await sendPasswordSetup({ tenantId: targetTenantId, user: userRecord, fullName: fullName || undefined, role: membershipDoc.role || resolvedRole, kind: "invite" });
        emailResult = r; resetLink = r.link;
      } else {
        emailResult = await sendStaffInviteEmail({
          tenantId,
          email: resolveWorkspaceConfig(targetTenantDoc.data()?.workspaceConfig).email,
          to: email,
          fullName: fullName || email.split("@")[0],
          tenantName: orgName,
          role: membershipDoc.role || resolvedRole,
          resetLink: `${await appUrl()}/login`,
          mode: "existing",
        });
      }
      if (!emailResult.sent) console.warn("[Auth/Invite] Branded invite email not sent:", emailResult.reason);
    } catch (mailErr: any) {
      console.warn("[Auth/Invite] Failed to generate/send invite email:", mailErr.message);
    }

    return res.json({
      success: true,
      uid: userRecord.uid,
      tenantId: targetTenantId,
      emailSent: emailResult.sent,
      // Причина отказа и запасная ссылка — наружу, а не только в журнал
      // сервера: без них пригласивший видел «письмо не ушло» и не мог ни
      // понять почему, ни дать сотруднику войти.
      emailError: emailResult.sent ? null : emailInviteHint(emailResult.reason),
      // Ссылка «установить пароль» — только для аккаунта, созданного сейчас.
      inviteLink: !emailResult.sent && needsPassword ? (resetLink || null) : null,
      existingAccount: !needsPassword,
      claimsSynced,
    });
  } catch (error: any) {
    console.error("[Auth/Invite] Error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
