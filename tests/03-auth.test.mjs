import assert from "node:assert/strict";
import { before, test } from "node:test";
import { admin, deliver, inboxHook, waitFor } from "./helpers.mjs";

/**
 * Authentification des e-mails reçus : lecture de l'en-tête Authentication-Results ajouté par
 * Cloudflare Email Routing (mx.cloudflare.net), sans se laisser tromper par un faux en-tête.
 */

let a;
const CF = "mx.cloudflare.net";
const received = "Received: from out.example.net (out.example.net [192.0.2.10]) by mx.cloudflare.net (Postfix) with ESMTPS id ABC; Wed, 28 Oct 2026 21:20:00 +0000\r\n";

before(async () => {
  a = await admin();
  const mails = [
    {
      subject: "Auth DMARC ok",
      from: "bridge@cases.withpersona.com",
      headers:
        `ARC-Authentication-Results: i=1; ${CF};\r\n dkim=pass header.d=withpersona.com header.s=s1 header.b=abc;\r\n` +
        ` dmarc=pass header.from=cases.withpersona.com policy.dmarc=quarantine;\r\n spf=pass (${CF}: domain of bounce@withpersona.com designates 192.0.2.10 as permitted sender) smtp.mailfrom=bounce@withpersona.com\r\n` +
        received,
    },
    {
      subject: "Auth DMARC échec",
      from: "securite@banque.test",
      headers: `Authentication-Results: ${CF}; dkim=none; dmarc=fail header.from=banque.test policy.dmarc=none; spf=softfail smtp.mailfrom=x@pirate.test\r\n` + received,
    },
    {
      // Faux résultat écrit par l'expéditeur : sous le Received ajouté par Cloudflare, il est ignoré
      subject: "Auth falsifiée",
      from: "pdg@entreprise.test",
      headers: received + `Authentication-Results: ${CF}; dkim=pass header.d=entreprise.test; dmarc=pass header.from=entreprise.test\r\n`,
    },
    {
      // Sans DMARC : DKIM aligné suffit
      subject: "Auth DKIM aligné",
      from: "factures@fournisseur.test",
      headers: `Authentication-Results: ${CF}; dkim=pass header.d=fournisseur.test; spf=none\r\n` + received,
    },
    {
      subject: "Auth autre serveur",
      from: "info@ailleurs.test",
      headers: `Authentication-Results: mail.ailleurs.test; dmarc=pass header.from=ailleurs.test\r\n` + received,
    },
  ];
  for (const m of mails) await deliver({ ...m, to: "contact@example.com", text: "Bonjour" });
  await inboxHook();
});

async function authOf(subject) {
  const m = await waitFor(
    async () => (await a.get("/api/messages?folder=inbox")).data.messages.find((x) => x.subject === subject),
    { label: subject },
  );
  return (await a.get(`/api/messages/${m.id}`)).data.message.auth;
}

test("authentification : DMARC réussi, expéditeur vérifié", async () => {
  assert.deepEqual(await authOf("Auth DMARC ok"), {
    status: "verified",
    by: CF,
    spf: "pass",
    spfDomain: "withpersona.com",
    dkim: "pass",
    dkimDomains: ["withpersona.com"],
    dmarc: "pass",
    dmarcPolicy: "quarantine",
  });
});

test("authentification : DMARC en échec, alerte d'hameçonnage même si l'IA ne voit rien", async () => {
  const auth = await authOf("Auth DMARC échec");
  assert.equal(auth.status, "failed");
  assert.equal(auth.dmarc, "fail");
  const m = await waitFor(
    async () => (await a.get("/api/messages?folder=inbox")).data.messages.find((x) => x.subject === "Auth DMARC échec" && x.ai),
    { label: "tri" },
  );
  assert.equal(m.ai.phishing.risk, "medium");
});

test("authentification : un faux en-tête de l'expéditeur est ignoré", async () => {
  assert.deepEqual(await authOf("Auth falsifiée"), { status: "unknown" });
  assert.deepEqual(await authOf("Auth autre serveur"), { status: "unknown" });
});

test("authentification : sans DMARC, DKIM aligné avec l'adresse affichée", async () => {
  const auth = await authOf("Auth DKIM aligné");
  assert.equal(auth.status, "verified");
  assert.deepEqual(auth.dkimDomains, ["fournisseur.test"]);
});
