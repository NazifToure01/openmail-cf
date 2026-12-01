import { HttpError, handler, readJson } from "@/lib/server";
import { currentUser } from "@/lib/session";
import { devices, users, type Device } from "@/lib/store";

/** Jeton de notification Expo : ExponentPushToken[xxx] (ou ExpoPushToken[xxx]) */
const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;

function readToken(raw: unknown): string {
  const token = typeof raw === "string" ? raw.trim() : "";
  if (!EXPO_TOKEN.test(token)) throw new HttpError(400, "Jeton de notification invalide");
  return token;
}

/**
 * Appli mobile : enregistre ce téléphone pour les notifications de nouveaux e-mails.
 * { token, platform: "ios" | "android", locale?: "fr" | "en" }. Un téléphone passé à un autre compte
 * change de propriétaire (un jeton = un téléphone).
 */
export const POST = handler(async (request: Request) => {
  const me = currentUser();
  const body = await readJson<{ token?: unknown; platform?: unknown; locale?: unknown }>(request);
  const id = readToken(body.token);
  if (body.platform !== "ios" && body.platform !== "android") throw new HttpError(400, "Plateforme invalide");
  // Version du jeton relue en base : celle de la session peut dater d'avant un changement de mot de passe
  const full = await users.get(me.id);
  if (!full) throw new HttpError(401, "Session expirée");
  const existing = await devices.get(id);
  const now = new Date().toISOString();
  const device: Device = {
    id,
    userId: me.id,
    platform: body.platform,
    locale: body.locale === "en" ? "en" : "fr",
    tokenVersion: full.tokenVersion,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await devices.put(device);
  return Response.json({ ok: true });
});

/** Déconnexion de l'appli : ce téléphone ne reçoit plus rien. { token } */
export const DELETE = handler(async (request: Request) => {
  const me = currentUser();
  const body = await readJson<{ token?: unknown }>(request);
  await devices.remove(readToken(body.token), "user_id = ?", [me.id]);
  return Response.json({ ok: true });
});
