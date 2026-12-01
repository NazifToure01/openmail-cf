import { hashPassword } from "@/lib/auth";
import { HttpError, handler, readJson } from "@/lib/server";
import { generatePassword, sendCredentials } from "@/lib/onboarding";
import { publicUser, requireAdmin } from "@/lib/session";
import { users } from "@/lib/store";
import { cleanContactEmail } from "@/lib/user-input";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Nouveau mot de passe provisoire envoyé par e-mail : { contactEmail? } (sinon l'adresse personnelle
 * enregistrée). Le compte est déconnecté partout et devra choisir un mot de passe à la connexion.
 * L'e-mail part avant l'enregistrement : en cas d'échec, l'ancien mot de passe reste valable.
 */
export const POST = handler(async (request: Request, { params }: Ctx) => {
  const admin = requireAdmin();
  const { id } = await params;
  if (id === admin.id) throw new HttpError(400, "Changez votre propre mot de passe dans Mon compte");
  const current = await users.get(id);
  if (!current) throw new HttpError(404, "Compte introuvable");
  const body = await readJson<{ contactEmail?: string }>(request);
  const contactEmail = cleanContactEmail(body.contactEmail, current.email) ?? current.contactEmail ?? null;
  if (!contactEmail) throw new HttpError(400, "Indiquez l'adresse personnelle qui recevra les identifiants");

  const password = generatePassword();
  const passwordHash = await hashPassword(password);
  await sendCredentials(current, password, contactEmail);
  const now = new Date().toISOString();
  const user = await users.update(id, {
    set: { passwordHash, contactEmail, mustChangePassword: true, credentialsSentAt: now, updatedAt: now },
    inc: { tokenVersion: 1 },
  });
  return Response.json({ user: user ? publicUser(user) : null });
});
