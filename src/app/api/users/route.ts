import { hashPassword, passwordProblem } from "@/lib/auth";
import { isValidEmail } from "@/lib/addresses";
import { listDomains } from "@/lib/domains";
import { HttpError, handler, readJson } from "@/lib/server";
import { publicUser, requireAdmin } from "@/lib/session";
import { DuplicateError } from "@/lib/db";
import { generatePassword, sendCredentials } from "@/lib/onboarding";
import { devices, users, type User } from "@/lib/store";
import { cleanAccess, cleanContactEmail } from "@/lib/user-input";

/** Liste des comptes (administrateurs uniquement) */
export const GET = handler(async () => {
  requireAdmin();
  const list = await users.find(undefined, [], "ORDER BY name");
  return Response.json({ users: list.map(publicUser) });
});

/**
 * Création : { email, name, role, access, contactEmail? } puis
 * - { password } : mot de passe choisi par l'administrateur ;
 * - { sendCredentials: true } : mot de passe provisoire généré, envoyé à contactEmail, à changer à la
 *   première connexion. Si l'envoi échoue, le compte n'est pas créé.
 */
export const POST = handler(async (request: Request) => {
  requireAdmin();
  const body = await readJson<Partial<User> & { password?: string; sendCredentials?: boolean }>(request);
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!isValidEmail(email)) throw new HttpError(400, "Adresse e-mail invalide");
  const contactEmail = cleanContactEmail(body.contactEmail, email);
  const generated = body.sendCredentials === true;
  if (generated && !contactEmail) throw new HttpError(400, "Indiquez l'adresse personnelle qui recevra les identifiants");
  const password = generated ? generatePassword() : String(body.password ?? "");
  const problem = passwordProblem(password);
  if (problem) throw new HttpError(400, problem);

  const now = new Date().toISOString();
  const user: User = {
    id: email,
    email,
    name: String(body.name ?? "").trim().slice(0, 120) || email,
    passwordHash: await hashPassword(password),
    role: body.role === "admin" ? "admin" : "member",
    access: cleanAccess(body.access, (await listDomains()).map((d) => d.name)),
    tokenVersion: 1,
    contactEmail,
    ...(generated ? { mustChangePassword: true, credentialsSentAt: now } : {}),
    createdAt: now,
    updatedAt: now,
  };
  try {
    await users.insert(user);
  } catch (err) {
    if (err instanceof DuplicateError) throw new HttpError(409, "Un compte existe déjà avec cet e-mail");
    throw err;
  }
  if (generated && contactEmail) {
    try {
      await sendCredentials(user, password, contactEmail);
    } catch (err) {
      // Personne n'a reçu le mot de passe : le compte ne doit pas rester
      await users.remove(user.id);
      await devices.removeWhere("user_id = ?", [user.id]);
      throw err;
    }
  }
  return Response.json({ user: publicUser(user) });
});

