import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Client, admin, deliver, inboxHook, mockLog, waitFor } from "./helpers.mjs";

/**
 * Appli mobile moviPay Mail : identifiants envoyés par e-mail, mot de passe provisoire à changer,
 * téléphones enregistrés et notifications des nouveaux e-mails (boîtes autorisées seulement).
 */

let a;
before(async () => {
  a = await admin();
  // Adresse d'envoi des identifiants (créée par 01-core, recréée si ce fichier tourne seul)
  await a.post("/api/identities", { address: "contact@example.com", name: "Contact" });
});

/** Dernier e-mail d'identifiants envoyé à `to`, et le mot de passe qu'il contient */
async function credentialsSentTo(to, after = 0) {
  const sent = await waitFor(
    async () => (await mockLog()).slice(after).filter((e) => e.type === "send" && e.body.to.includes(to)).pop(),
    { label: `identifiants pour ${to}` },
  );
  const password = sent.body.text.match(/[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}/)?.[0];
  assert.ok(password, "mot de passe dans l'e-mail");
  return { sent, password };
}

const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

test("identifiants : adresse personnelle obligatoire, différente de l'identifiant", async () => {
  const base = { email: "sans-adresse@example.com", name: "Sans", role: "member", access: [], sendCredentials: true };
  assert.equal((await a.post("/api/users", base)).status, 400);
  assert.equal((await a.post("/api/users", { ...base, contactEmail: "sans-adresse@example.com" })).status, 400);
  assert.equal((await a.post("/api/users", { ...base, contactEmail: "pas-une-adresse" })).status, 400);
});

let awa;
let token;
test("identifiants : mot de passe généré, envoyé, à changer avant d'utiliser l'API", async () => {
  const before = (await mockLog()).length;
  const r = await a.post("/api/users", {
    email: "awa@example.com",
    name: "Awa",
    role: "member",
    access: [{ domain: "example.com", mailboxes: ["contact@example.com"] }],
    contactEmail: "awa.perso@gmail.test",
    sendCredentials: true,
    password: "ignore-quand-genere",
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.mustChangePassword, true);
  assert.equal(r.data.user.contactEmail, "awa.perso@gmail.test");
  assert.equal(r.data.user.passwordHash, undefined);

  const { sent, password } = await credentialsSentTo("awa.perso@gmail.test", before);
  assert.match(sent.body.html, /awa@example\.com/);
  assert.match(sent.body.from.address ?? sent.body.from, /@example\.com/);
  assert.equal((await new Client().post("/api/auth/login", { email: "awa@example.com", password: "ignore-quand-genere" })).status, 401);

  awa = new Client();
  const login = await awa.post("/api/auth/login", { email: "awa@example.com", password });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.mustChangePassword, true);

  // Tout est bloqué sauf le profil et le changement de mot de passe
  const blocked = await awa.get("/api/messages?folder=inbox");
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, "password_change_required");
  assert.equal((await awa.get("/api/auth/me")).status, 200);
  assert.equal((await awa.patch("/api/auth/me", { name: "Awa D." })).status, 403);
  assert.equal((await awa.patch("/api/auth/me", { currentPassword: password, newPassword: password })).status, 400);

  const changed = await awa.patch("/api/auth/me", { currentPassword: password, newPassword: "mon-nouveau-mdp-123" });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal(changed.data.user.mustChangePassword, false);
  token = changed.data.token;
  assert.ok(token);
  // L'ancien jeton (session de connexion) est révoqué, le nouveau (cookie et Bearer) fonctionne
  assert.equal((await new Client().get("/api/messages?folder=inbox", bearer(login.data.token))).status, 401);
  assert.equal((await new Client().get("/api/messages?folder=inbox", bearer(token))).status, 200);
  assert.equal((await awa.get("/api/messages?folder=inbox")).status, 200);
});

test("identifiants : renvoi d'un nouveau mot de passe provisoire", async () => {
  const id = encodeURIComponent("awa@example.com");
  const before = (await mockLog()).length;
  const r = await a.post(`/api/users/${id}/credentials`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.mustChangePassword, true);
  const { password } = await credentialsSentTo("awa.perso@gmail.test", before);
  // Déconnectée partout, l'ancien mot de passe ne marche plus
  assert.equal((await new Client().get("/api/messages?folder=inbox", bearer(token))).status, 401);
  assert.equal((await new Client().post("/api/auth/login", { email: "awa@example.com", password: "mon-nouveau-mdp-123" })).status, 401);

  awa = new Client();
  await awa.login("awa@example.com", password);
  const changed = await awa.patch("/api/auth/me", { currentPassword: password, newPassword: "encore-un-mdp-456" });
  assert.equal(changed.status, 200);
  token = changed.data.token;
  // Réservé aux administrateurs
  assert.equal((await awa.post(`/api/users/${encodeURIComponent("admin@example.com")}/credentials`, {})).status, 403);
});

test("téléphones : jeton validé, notification seulement pour les boîtes autorisées", async () => {
  const phone = new Client();
  const register = (body) => phone.post("/api/devices", body, bearer(token));
  assert.equal((await register({ token: "pas-un-jeton", platform: "ios" })).status, 400);
  assert.equal((await register({ token: "ExponentPushToken[awa-iphone-0001]", platform: "web" })).status, 400);
  assert.equal((await register({ token: "ExponentPushToken[awa-iphone-0001]", platform: "ios", locale: "fr" })).status, 200);
  assert.equal((await a.post("/api/devices", { token: "ExponentPushToken[admin-android-01]", platform: "android", locale: "en" })).status, 200);
  assert.equal((await a.post("/api/devices", { token: "ExponentPushToken[admin-Gone-00001]", platform: "android" })).status, 200);

  const before = (await mockLog()).length;
  await deliver({ from: "client@externe.test", fromName: "Client Externe", to: "contact@example.com", subject: "Push pour contact", text: "Secret du corps" });
  await deliver({ from: "fournisseur@externe.test", to: "compta@example.com", subject: "Push pour compta", text: "Facture" });
  await inboxHook();

  const pushes = await waitFor(
    async () => {
      const list = (await mockLog()).slice(before).filter((e) => e.type === "push").flatMap((e) => e.body);
      return list.length >= 5 ? list : null;
    },
    { label: "notifications" },
  );
  const forAwa = pushes.filter((p) => p.to === "ExponentPushToken[awa-iphone-0001]");
  // Awa n'a accès qu'à contact@ : rien pour compta@
  assert.deepEqual(forAwa.map((p) => p.body), ["Push pour contact"]);
  assert.equal(forAwa[0].title, "Client Externe");
  assert.equal(forAwa[0].data.mailbox, "contact@example.com");
  assert.ok(forAwa[0].data.messageId);
  // Jamais le contenu de l'e-mail
  assert.ok(!JSON.stringify(pushes).includes("Secret du corps"));
  // L'administrateur voit les deux boîtes
  const forAdmin = pushes.filter((p) => p.to === "ExponentPushToken[admin-android-01]").map((p) => p.body).sort();
  assert.deepEqual(forAdmin, ["Push pour compta", "Push pour contact"]);

  // Appli désinstallée : le téléphone est oublié, plus de notification ensuite
  const next = (await mockLog()).length;
  await deliver({ from: "x@externe.test", to: "contact@example.com", subject: "Après oubli", text: "." });
  await inboxHook();
  const later = await waitFor(
    async () => {
      const list = (await mockLog()).slice(next).filter((e) => e.type === "push").flatMap((e) => e.body);
      return list.length >= 2 ? list : null;
    },
    { label: "notifications après oubli" },
  );
  assert.ok(!later.some((p) => p.to.includes("Gone")));
});

test("téléphones : session révoquée ou déconnexion, plus de notification", async () => {
  const phone = new Client();
  assert.equal((await phone.del("/api/devices", { token: "ExponentPushToken[awa-iphone-0001]" }, bearer(token))).status, 200);
  // Supprimer le téléphone d'un autre compte n'a aucun effet
  await phone.del("/api/devices", { token: "ExponentPushToken[admin-android-01]" }, bearer(token));

  // Compte désactivé : jeton refusé
  await phone.post("/api/devices", { token: "ExponentPushToken[awa-iphone-0002]", platform: "ios" }, bearer(token));
  await a.patch(`/api/users/${encodeURIComponent("awa@example.com")}`, { disabled: true });
  assert.equal((await phone.post("/api/devices", { token: "ExponentPushToken[awa-iphone-0002]", platform: "ios" }, bearer(token))).status, 401);

  const before = (await mockLog()).length;
  await deliver({ from: "y@externe.test", to: "contact@example.com", subject: "Après désactivation", text: "." });
  await inboxHook();
  const pushes = await waitFor(
    async () => {
      const list = (await mockLog()).slice(before).filter((e) => e.type === "push").flatMap((e) => e.body);
      return list.length >= 1 ? list : null;
    },
    { label: "notification admin" },
  );
  assert.deepEqual(pushes.map((p) => p.to), ["ExponentPushToken[admin-android-01]"]);
});
