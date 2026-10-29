import { requireFeature } from "@/lib/ai";
import { translateMessage } from "@/lib/ai-mail";
import { handler, readJson } from "@/lib/server";
import { currentUser } from "@/lib/session";
import { visibleMessage } from "../message";

/** Traduction du message : { language?: "anglais" | …, refresh?: true } (dernière traduction mise en cache) */
export const POST = handler(async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  await requireFeature("summary");
  const message = await visibleMessage(params);
  const body = await readJson<{ language?: string; refresh?: boolean }>(request).catch(() => ({}) as { language?: string; refresh?: boolean });
  return Response.json(await translateMessage(message, currentUser(), body.language ?? "français", body.refresh === true));
});
