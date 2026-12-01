import "server-only";
import { CloudflareError, sendWithCloudflare, toCloudflareAddress } from "./cloudflare";
import { instanceDomain } from "./domains";
import { escapeHtml, htmlToText } from "./email-html";
import { HttpError } from "./errors";
import { getBranding } from "./settings";
import { identities, type User } from "./store";

/**
 * Identifiants d'un collaborateur : mot de passe provisoire généré ici, envoyé à son adresse personnelle,
 * à changer à la première connexion (web ou appli mobile).
 */

// Sans caractères ambigus (0/O, 1/l/I) : le mot de passe peut être recopié à la main
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** 3 groupes de 4 caractères séparés par des tirets (14 caractères, ~70 bits) */
export function generatePassword(): string {
  const out: string[] = [];
  // Tirage sans biais : on écarte les octets au-delà du plus grand multiple de la taille de l'alphabet
  const limit = 256 - (256 % ALPHABET.length);
  while (out.length < 12) {
    for (const byte of crypto.getRandomValues(new Uint8Array(24))) {
      if (byte < limit && out.length < 12) out.push(ALPHABET[byte % ALPHABET.length]);
    }
  }
  return [out.slice(0, 4), out.slice(4, 8), out.slice(8, 12)].map((g) => g.join("")).join("-");
}

/** Liens de téléchargement de l'appli mobile (facultatifs, ajoutés à l'e-mail s'ils sont définis) */
function appLinks() {
  return {
    ios: process.env.MAIL_APP_IOS_URL?.trim() || "",
    android: process.env.MAIL_APP_ANDROID_URL?.trim() || "",
  };
}

export function credentialsEmail(input: { name: string; login: string; password: string; appName: string; webUrl: string }) {
  const { ios, android } = appLinks();
  const e = escapeHtml;
  const row = (k: string, v: string) =>
    `<tr><td style="padding:6px 16px 6px 0;color:#555">${e(k)}</td><td style="padding:6px 0;font-weight:bold;font-family:Menlo,Consolas,monospace">${e(v)}</td></tr>`;
  const apps = [ios && `<a href="${e(ios)}">iPhone (App Store)</a>`, android && `<a href="${e(android)}">Android (Google Play)</a>`].filter(Boolean);
  const html =
    `<div style="font:15px/1.55 Arial,Helvetica,sans-serif;color:#111;max-width:600px">` +
    `<p>Bonjour ${e(input.name)},</p>` +
    `<p>Votre messagerie ${e(input.appName)} est prête. Voici vos identifiants :</p>` +
    `<table style="border-collapse:collapse;margin:8px 0 16px">${row("Identifiant", input.login)}${row("Mot de passe provisoire", input.password)}</table>` +
    `<p>À la première connexion, vous choisirez votre propre mot de passe.</p>` +
    (apps.length ? `<p>Installez l'application mobile : ${apps.join(" · ")}</p>` : "") +
    (input.webUrl ? `<p>Ou connectez-vous depuis un navigateur : <a href="${e(input.webUrl)}">${e(input.webUrl)}</a></p>` : "") +
    `<p style="color:#888;font-size:12px">Ne transférez pas cet e-mail. Si vous ne vous attendiez pas à recevoir ce message, ignorez-le.</p></div>`;
  return { subject: `Vos accès à ${input.appName}`, html, text: htmlToText(html) };
}

/** Envoie les identifiants à l'adresse personnelle ; l'expéditeur est l'adresse par défaut du domaine */
export async function sendCredentials(user: Pick<User, "name" | "email">, password: string, contactEmail: string) {
  const domain = instanceDomain();
  if (!domain) throw new HttpError(500, "MAIL_DOMAIN n'est pas configuré sur le serveur");
  const sender = (await identities.find("domain = ?", [domain.name])).sort((a, b) => Number(b.isDefault) - Number(a.isDefault))[0];
  if (!sender) throw new HttpError(400, "Ajoutez d'abord une adresse d'envoi (Réglages → Adresses) pour envoyer les identifiants");
  const { name: appName } = await getBranding();
  const mail = credentialsEmail({
    name: user.name || user.email,
    login: user.email,
    password,
    appName,
    webUrl: process.env.PUBLIC_APP_URL || "",
  });
  try {
    await sendWithCloudflare({
      from: toCloudflareAddress({ address: sender.address, name: sender.name || appName }),
      to: [contactEmail],
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    });
  } catch (err) {
    if (err instanceof CloudflareError) throw new HttpError(502, `Envoi des identifiants impossible : ${err.message}`);
    throw err;
  }
}
