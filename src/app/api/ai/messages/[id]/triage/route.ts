import { requireFeature } from "@/lib/ai";
import { editTriage, triageMessage, type TriageEdit } from "@/lib/ai-mail";
import { HttpError, handler, readJson } from "@/lib/server";
import { currentUser } from "@/lib/session";
import { visibleMessage } from "../message";

/** Relance le tri d'un message reçu (catégorie, priorité, hameçonnage, événements) */
export const POST = handler(async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  await requireFeature("triage");
  const message = await visibleMessage(params);
  if (message.direction !== "in") throw new HttpError(400, "Le tri concerne les messages reçus");
  return Response.json({ ai: await triageMessage(message, currentUser().id) });
});

/** Corrige le tri à la main : { category?, priority?, needsReply?, suspect? } (sans appel au service d'IA) */
export const PATCH = handler(async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const message = await visibleMessage(params);
  if (message.direction !== "in") throw new HttpError(400, "Le tri concerne les messages reçus");
  return Response.json({ ai: await editTriage(message, await readJson<TriageEdit>(request)) });
});
