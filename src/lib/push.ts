import "server-only";
import { canSeeMessage, publicUser } from "./session";
import { devices, users, type Device } from "./store";
import type { Message } from "./types";

/**
 * Notifications de l'appli mobile moviPay Mail, par le service push d'Expo (qui relaie vers Apple et
 * Google). Seuls l'expéditeur et l'objet partent, jamais le contenu de l'e-mail. Chaque personne n'est
 * prévenue que pour les boîtes qu'elle peut consulter. EXPO_ACCESS_TOKEN (facultatif) : à définir si
 * l'envoi sécurisé est activé dans le projet Expo.
 */

const PUSH_URL = () => process.env.EXPO_PUSH_URL?.trim() || "https://exp.host/--/api/v2/push/send";
/** Au-delà, une seule notification « N nouveaux e-mails » par personne */
const MAX_DETAILED = 3;
const BATCH = 100;

type PushMessage = {
  to: string;
  title: string;
  body: string;
  sound: "default";
  priority: "high";
  channelId: "mail";
  data: Record<string, string>;
};

type Ticket = { status: "ok" | "error"; details?: { error?: string } };

const TEXT = {
  fr: { noSubject: "(sans objet)", many: (n: number) => `${n} nouveaux e-mails`, from: (names: string) => `De ${names}` },
  en: { noSubject: "(no subject)", many: (n: number) => `${n} new emails`, from: (names: string) => `From ${names}` },
};

/** Messages à envoyer : un par e-mail (au plus 3), sinon un récapitulatif. Exporté pour les tests. */
export function buildPushes(device: Pick<Device, "id" | "locale">, mine: Message[]): PushMessage[] {
  const t = TEXT[device.locale] ?? TEXT.fr;
  const base = { to: device.id, sound: "default", priority: "high", channelId: "mail" } as const;
  if (mine.length <= MAX_DETAILED) {
    return mine.map((m) => ({
      ...base,
      title: (m.from.name || m.from.address).slice(0, 80),
      body: (m.subject || t.noSubject).slice(0, 160),
      data: { messageId: m.id, ...(m.deliveredTo ? { mailbox: m.deliveredTo } : {}) },
    }));
  }
  const names = [...new Set(mine.map((m) => m.from.name || m.from.address))].slice(0, 3).join(", ");
  return [{ ...base, title: t.many(mine.length), body: t.from(names).slice(0, 160), data: { folder: "inbox" } }];
}

/** Prévient les téléphones concernés après l'import de nouveaux e-mails (n'échoue jamais) */
export async function notifyNewMail(imported: Message[]): Promise<void> {
  try {
    const incoming = imported.filter((m) => m.direction === "in" && m.folder === "inbox");
    if (!incoming.length) return;
    const all = await devices.find();
    if (!all.length) return;
    const accounts = new Map((await users.find()).filter((u) => !u.disabled).map((u) => [u.id, u]));

    const queue: PushMessage[] = [];
    for (const device of all) {
      const user = accounts.get(device.userId);
      // Compte supprimé, désactivé ou session révoquée depuis l'enregistrement du téléphone
      if (!user || user.tokenVersion !== device.tokenVersion) continue;
      const visible = publicUser(user);
      const mine = incoming.filter((m) => canSeeMessage(visible, m));
      if (mine.length) queue.push(...buildPushes(device, mine));
    }
    for (let i = 0; i < queue.length; i += BATCH) await sendBatch(queue.slice(i, i + BATCH));
  } catch (err) {
    console.error("Notifications push impossibles", (err as Error).message);
  }
}

async function sendBatch(batch: PushMessage[]) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  const token = process.env.EXPO_ACCESS_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(PUSH_URL(), { method: "POST", headers, body: JSON.stringify(batch), cache: "no-store" });
  if (!res.ok) {
    console.error("Service push : HTTP", res.status);
    return;
  }
  const json = (await res.json().catch(() => null)) as { data?: Ticket[] } | null;
  // Application désinstallée ou notifications retirées : le téléphone est oublié
  const gone = new Set<string>();
  json?.data?.forEach((ticket, i) => {
    if (ticket.status === "error" && ticket.details?.error === "DeviceNotRegistered") gone.add(batch[i].to);
  });
  for (const id of gone) await devices.remove(id);
}
