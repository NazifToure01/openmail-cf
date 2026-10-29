import type { MailAuth } from "./types";

/**
 * Authentification des e-mails reçus (SPF, DKIM, DMARC). Les contrôles sont faits par le serveur
 * de réception (Cloudflare Email Routing), qui ajoute un en-tête Authentication-Results en tête
 * du message ; on se contente de le lire.
 *
 * Un expéditeur peut glisser un faux en-tête « Authentication-Results: mx.cloudflare.net; dkim=pass »
 * dans son message. Seuls comptent donc les en-têtes situés au-dessus du premier « Received » :
 * ils ont été ajoutés par le dernier serveur (Cloudflare), tout ce que l'expéditeur a écrit est en dessous.
 * Faute d'en-tête fiable, le message est « non vérifié », jamais « vérifié ».
 */

/** Serveurs de réception dont on lit les résultats (AUTH_SERV_IDS : liste séparée par des virgules) */
function trustedServers(): string[] {
  return (process.env.AUTH_SERV_IDS || "mx.cloudflare.net")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** En-têtes du message brut, dans l'ordre, lignes repliées réunies */
export function rawHeaders(raw: ArrayBuffer | Uint8Array): { name: string; value: string }[] {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const text = new TextDecoder("latin1").decode(bytes.subarray(0, 256 * 1024));
  const end = text.search(/\r?\n\r?\n/);
  const block = end === -1 ? text : text.slice(0, end);
  const headers: { name: string; value: string }[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length) {
      headers[headers.length - 1].value += " " + line.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon > 0) headers.push({ name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1).trim() });
  }
  return headers;
}

type Method = { method: string; result: string; props: Record<string, string> };

/** Analyse « authserv-id; spf=pass smtp.mailfrom=a@b.c; dkim=pass header.d=b.c; … » (RFC 8601) */
export function parseAuthResults(value: string): { server: string; methods: Method[] } {
  let v = value;
  // Commentaires entre parenthèses (éventuellement imbriqués)
  for (let i = 0; i < 5 && /\([^()]*\)/.test(v); i++) v = v.replace(/\([^()]*\)/g, " ");
  const parts = v.split(";").map((p) => p.trim()).filter(Boolean);
  // ARC-Authentication-Results commence par « i=1; »
  if (parts[0] && /^i=\d+$/i.test(parts[0])) parts.shift();
  const server = (parts.shift() ?? "").split(/\s+/)[0].toLowerCase();
  const methods: Method[] = [];
  for (const part of parts) {
    const [head, ...rest] = part.split(/\s+/);
    const m = head.match(/^([a-z0-9-]+)(?:\/\d+)?=([a-z]+)$/i);
    if (!m) continue;
    const props: Record<string, string> = {};
    for (const token of rest) {
      const p = token.match(/^([a-z0-9-]+\.[a-z0-9-]+)=(.+)$/i);
      if (p) props[p[1].toLowerCase()] = p[2].replace(/^"|"$/g, "").toLowerCase();
    }
    methods.push({ method: m[1].toLowerCase(), result: m[2].toLowerCase(), props });
  }
  return { server, methods };
}

const domainOf = (address: string) => (address.split("@").pop() ?? "").toLowerCase();

/** Alignement « souple » au sens de DMARC : même domaine, ou l'un est un sous-domaine de l'autre */
function aligned(a: string, b: string) {
  return Boolean(a && b) && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
}

export function checkAuth(raw: ArrayBuffer | Uint8Array, fromAddress: string): MailAuth {
  const headers = rawHeaders(raw);
  const firstReceived = headers.findIndex((h) => h.name === "received");
  const zone = firstReceived === -1 ? headers : headers.slice(0, firstReceived);
  const servers = trustedServers();

  const found = zone
    .filter((h) => h.name === "authentication-results" || h.name === "arc-authentication-results")
    .map((h) => parseAuthResults(h.value))
    .find((r) => servers.includes(r.server));
  if (!found) return { status: "unknown" };

  const fromDomain = domainOf(fromAddress);
  const spf = found.methods.find((m) => m.method === "spf");
  const dmarc = found.methods.find((m) => m.method === "dmarc");
  const dkims = found.methods.filter((m) => m.method === "dkim");
  const dkimPassed = dkims.filter((m) => m.result === "pass").map((m) => m.props["header.d"] ?? (m.props["header.i"] ? domainOf(m.props["header.i"]) : "")).filter(Boolean);
  const spfDomain = spf ? domainOf(spf.props["smtp.mailfrom"] ?? spf.props["smtp.helo"] ?? "") : "";

  const auth: MailAuth = {
    status: "unknown",
    by: found.server,
    ...(spf ? { spf: spf.result } : {}),
    ...(spfDomain ? { spfDomain } : {}),
    ...(dkims.length ? { dkim: dkimPassed.length ? "pass" : dkims[0].result } : {}),
    ...(dkimPassed.length ? { dkimDomains: [...new Set(dkimPassed)] } : {}),
    ...(dmarc ? { dmarc: dmarc.result } : {}),
    ...(dmarc?.props["policy.dmarc"] ? { dmarcPolicy: dmarc.props["policy.dmarc"] } : {}),
  };

  if (dmarc?.result === "pass") auth.status = "verified";
  else if (dmarc?.result === "fail") auth.status = "failed";
  // Pas de politique DMARC publiée : on refait l'alignement avec le domaine affiché
  else if (dkimPassed.some((d) => aligned(d, fromDomain)) || (spf?.result === "pass" && aligned(spfDomain, fromDomain))) auth.status = "verified";
  else if (spf?.result === "fail" && !dkimPassed.length) auth.status = "failed";
  return auth;
}

/** Résumé lisible, pour l'interface et pour l'IA */
export function describeAuth(auth: MailAuth): string {
  const parts: string[] = [];
  if (auth.spf) parts.push(`SPF ${auth.spf}${auth.spfDomain ? ` (${auth.spfDomain})` : ""}`);
  if (auth.dkim) parts.push(`DKIM ${auth.dkim}${auth.dkimDomains?.length ? ` (${auth.dkimDomains.join(", ")})` : ""}`);
  if (auth.dmarc) parts.push(`DMARC ${auth.dmarc}${auth.dmarcPolicy ? ` (politique ${auth.dmarcPolicy})` : ""}`);
  return parts.join(" · ");
}
