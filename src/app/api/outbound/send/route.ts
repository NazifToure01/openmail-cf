import { createHash, timingSafeEqual } from "node:crypto";
import { MAX_MESSAGE_BYTES } from "@/lib/addresses";
import { storeAttachment } from "@/lib/attachments";
import { CloudflareError, sendWithCloudflare, toCloudflareAddress } from "@/lib/cloudflare";
import { instanceDomain } from "@/lib/domains";
import { buildEmailHtml, htmlToText } from "@/lib/email-html";
import { HttpError, normalizeCompose, publicHandler, readJson, rememberContacts, summarize } from "@/lib/server";
import { identities, messages, signatures } from "@/lib/store";
import type { AttachmentMeta, Message } from "@/lib/types";

const digest = (v: string) => createHash("sha256").update(v).digest();

/**
 * Envoi par une application de confiance (ex. back-office d'une société du domaine), sans session :
 * authentifié par OUTBOUND_SECRET. L'expéditeur doit être une adresse déjà créée dans Réglages → Adresses ;
 * son nom et sa signature par défaut sont repris, et le message est rangé dans « Envoyés » comme un envoi
 * fait depuis l'interface. Un seul destinataire, sans copie : relances individuelles. Pièces jointes
 * facultatives (3 au plus, en base64), ex. la preuve d'un remboursement envoyée par le support.
 * Route désactivée tant que OUTBOUND_SECRET n'est pas défini.
 */
export const POST = publicHandler(async (request: Request) => {
  const secret = process.env.OUTBOUND_SECRET;
  if (!secret) throw new HttpError(404, "Envoi externe désactivé");
  const auth = request.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!timingSafeEqual(digest(token), digest(secret))) throw new HttpError(401, "Non autorisé");

  // Pas de session ici : le domaine de l'instance, sans contrôle d'accès utilisateur.
  const domain = instanceDomain()?.name;
  if (!domain) throw new HttpError(500, "MAIL_DOMAIN n'est pas configuré sur le serveur");
  const raw = (await readJson(request)) as Record<string, unknown>;
  const fromAddress = typeof raw?.from === "string" ? raw.from.trim().toLowerCase() : "";
  const identity = fromAddress ? await identities.first("domain = ? AND lower(address) = ?", [domain, fromAddress]) : null;
  if (!identity) throw new HttpError(400, "Expéditeur inconnu : créez d'abord l'adresse dans Réglages → Adresses");

  const input = normalizeCompose(
    {
      from: { address: identity.address, name: identity.name },
      to: raw.to ? [raw.to] : [],
      subject: raw.subject,
      bodyHtml: raw.bodyHtml,
    },
    true,
    domain,
  );
  if (input.to.length !== 1) throw new HttpError(400, "Un seul destinataire");
  if (!input.subject.trim()) throw new HttpError(400, "Objet manquant");

  const files = readOutboundAttachments(raw.attachments);
  const signature = identity.signatureId ? await signatures.get(identity.signatureId) : null;
  const html = buildEmailHtml({ bodyHtml: input.bodyHtml, signatureHtml: signature?.html ?? null, quotedHtml: null });
  const text = htmlToText(html);
  const size = Buffer.byteLength(html) + Buffer.byteLength(text) + files.reduce((s, f) => s + f.content.length, 0);
  if (size > MAX_MESSAGE_BYTES) {
    throw new HttpError(413, "Message trop volumineux");
  }

  const now = new Date().toISOString();
  const message: Message = {
    id: crypto.randomUUID(),
    folder: "sent",
    domain,
    from: input.from,
    to: input.to,
    cc: [],
    bcc: [],
    replyTo: null,
    subject: input.subject,
    bodyHtml: input.bodyHtml,
    signatureId: signature?.id ?? null,
    quotedHtml: null,
    html,
    text,
    attachments: [] as AttachmentMeta[],
    starred: false,
    createdAt: now,
    updatedAt: now,
  };
  try {
    message.result = await sendWithCloudflare({
      from: toCloudflareAddress(input.from),
      to: input.to.map(toCloudflareAddress),
      subject: input.subject,
      html,
      text,
      attachments: files.length ? files : undefined,
    });
    message.messageId = message.result.message_id;
  } catch (err) {
    if (err instanceof CloudflareError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  }
  message.sentAt = new Date().toISOString();
  // Fichiers gardés avec le message, visibles dans « Envoyés » comme pour un envoi depuis l'interface.
  for (const f of files) {
    message.attachments.push(
      await storeAttachment(Buffer.from(f.content, "base64"), { filename: f.filename, type: f.type }),
    );
  }
  await messages.insert(message);
  await rememberContacts(input.to);
  return Response.json({ message: summarize(message) });
});

const MAX_OUTBOUND_ATTACHMENTS = 3;

/** Pièces jointes reçues : `[{ filename, type, content (base64) }]`, 3 au plus. */
function readOutboundAttachments(value: unknown) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_OUTBOUND_ATTACHMENTS) {
    throw new HttpError(400, `Pièces jointes : ${MAX_OUTBOUND_ATTACHMENTS} au plus`);
  }
  return value.map((a: unknown) => {
    const o = (a ?? {}) as Record<string, unknown>;
    const filename = typeof o.filename === "string" ? o.filename.replace(/[\\/\r\n"]/g, "").trim().slice(0, 120) : "";
    const type = typeof o.type === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(o.type) ? o.type : "";
    const content = typeof o.content === "string" ? o.content.replace(/\s/g, "") : "";
    if (!filename || !type || !content || !/^[A-Za-z0-9+/]+={0,2}$/.test(content)) {
      throw new HttpError(400, "Pièce jointe invalide");
    }
    return { filename, type, content, disposition: "attachment" as const };
  });
}
