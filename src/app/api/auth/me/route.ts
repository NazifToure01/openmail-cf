import { cookies } from "next/headers";
import { SESSION_COOKIE, SESSION_DAYS, createSessionToken, hashPassword, passwordProblem, verifyPassword } from "@/lib/auth";
import { HttpError, handler, readJson } from "@/lib/server";
import { currentUser, publicUser } from "@/lib/session";
import { users, type User } from "@/lib/store";

/** Profil de l'utilisateur connecté (accessible avec un mot de passe provisoire, pour proposer de le changer) */
export const GET = handler(async () => Response.json({ user: currentUser() }), { allowPendingPassword: true });

/**
 * Modifier son nom ou son mot de passe : { name?, currentPassword?, newPassword? }
 * Un nouveau mot de passe déconnecte les autres appareils ; celui-ci reçoit un nouveau jeton (cookie pour
 * le web, `token` pour l'appli mobile) et le mot de passe provisoire est levé.
 */
export const PATCH = handler(
  async (request: Request) => {
    const me = currentUser();
    const body = await readJson<{ name?: string; currentPassword?: string; newPassword?: string }>(request);
    const set: Partial<User> = { updatedAt: new Date().toISOString() };
    const inc: { tokenVersion?: number } = {};
    if (typeof body.name === "string" && body.name.trim()) set.name = body.name.trim().slice(0, 120);
    if (body.newPassword !== undefined) {
      const full = await users.get(me.id);
      if (!full || !(await verifyPassword(String(body.currentPassword ?? ""), full.passwordHash))) {
        throw new HttpError(400, "Mot de passe actuel incorrect");
      }
      const problem = passwordProblem(String(body.newPassword));
      if (problem) throw new HttpError(400, problem);
      if (String(body.newPassword) === String(body.currentPassword)) throw new HttpError(400, "Choisissez un mot de passe différent de l'actuel");
      set.passwordHash = await hashPassword(String(body.newPassword));
      set.mustChangePassword = false;
      // Les autres appareils sont déconnectés
      inc.tokenVersion = 1;
    } else if (me.mustChangePassword) {
      throw new HttpError(403, "Choisissez votre mot de passe pour continuer", "password_change_required");
    }
    const user = await users.update(me.id, { set, inc });
    if (!user || !inc.tokenVersion) return Response.json({ user: user ? publicUser(user) : null, reauth: false });

    const token = await createSessionToken(user.id, user.tokenVersion);
    (await cookies()).set(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: SESSION_DAYS * 24 * 60 * 60,
    });
    return Response.json({ user: publicUser(user), token, reauth: true });
  },
  { allowPendingPassword: true },
);
