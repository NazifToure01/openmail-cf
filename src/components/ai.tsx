"use client";

import type { Editor } from "@tiptap/react";
import { AlertTriangle, CalendarPlus, Languages as TranslateIcon, ChevronDown, Flag, Languages, Loader2, MessageSquareReply, Pencil, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { createContext, useContext, useState } from "react";
import { api } from "@/lib/api";
import { AI_CATEGORIES, type AiCategory, type AiStatus, type Message, type MessageAi, type MessageSummary, type MessageTranslation } from "@/lib/types";
import { Button, Field, Modal, cn, inputClass, useToast } from "./ui";

/* ---------- Contexte ---------- */

const AiContext = createContext<AiStatus>({ enabled: false });
export const AiProvider = AiContext.Provider;

/** Fonctionnalité IA utilisable dans l'interface */
export function useAiFeature(feature: "compose" | "summary" | "triage" | "search"): boolean {
  const status = useContext(AiContext);
  return status.enabled && status.features[feature];
}

/* ---------- Badges du tri ---------- */

export const CATEGORY_LABELS: Record<AiCategory, string> = {
  personnel: "Personnel",
  client: "Client",
  facture: "Facture",
  commande: "Commande",
  "rendez-vous": "Rendez-vous",
  newsletter: "Newsletter",
  notification: "Notification",
  promotion: "Promotion",
  autre: "Autre",
};

/** Filtres proposés au-dessus de la boîte de réception */
export const AI_FILTERS: { id: string; label: string }[] = [
  { id: "", label: "Tous" },
  { id: "priority", label: "Prioritaires" },
  { id: "reply", label: "À répondre" },
  { id: "client", label: "Clients" },
  { id: "facture", label: "Factures" },
  { id: "rendez-vous", label: "Rendez-vous" },
  { id: "newsletter", label: "Newsletters" },
  { id: "notification", label: "Notifications" },
];

const chip = "inline-flex shrink-0 items-center gap-1 rounded px-1.5 text-[11px] font-medium";

export function AiBadges({ ai, compact }: { ai: MessageSummary["ai"]; compact?: boolean }) {
  if (!ai) return null;
  return (
    <>
      {ai.phishing && ai.phishing.risk !== "low" && (
        <span className={cn(chip, "bg-danger-soft text-danger")} title={ai.phishing.reasons.join("\n")}>
          <AlertTriangle size={11} /> {compact ? "Suspect" : "Hameçonnage possible"}
        </span>
      )}
      {ai.priority === "high" && (
        <span className={cn(chip, "bg-warning-soft text-warning")}>
          <Flag size={11} /> Prioritaire
        </span>
      )}
      {ai.needsReply && <span className={cn(chip, "bg-accent-soft text-accent")}>À répondre</span>}
      {ai.category && ai.category !== "autre" && <span className={cn(chip, "bg-surface-2 text-muted")}>{CATEGORY_LABELS[ai.category]}</span>}
    </>
  );
}

/* ---------- Panneau IA d'un message reçu ---------- */

/** Section repliable, état mémorisé dans le navigateur (le même pour tous les messages) */
function useCollapsed(key: string): [boolean, () => void] {
  const storageKey = `openmail.collapsed.${key}`;
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(storageKey, c ? "0" : "1");
      } catch {}
      return !c;
    });
  return [collapsed, toggle];
}

function CollapseButton({ collapsed, onClick, className }: { collapsed: boolean; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={collapsed ? "Déplier" : "Replier"}
      aria-label={collapsed ? "Déplier" : "Replier"}
      aria-expanded={!collapsed}
      className={cn("rounded p-1", className)}
    >
      <ChevronDown size={15} className={cn("transition-transform", collapsed && "-rotate-90")} />
    </button>
  );
}

type TriageEdit = { category?: AiCategory; priority?: "high" | "normal" | "low"; needsReply?: boolean; suspect?: boolean };

export function MessageAiPanel({
  message,
  onReply,
  onAiChange,
  onTranslate,
}: {
  message: Message;
  onReply: (html: string) => void;
  /** Traduction obtenue : affichée à la place du corps du message */
  onTranslate?: (translation: MessageTranslation) => void;
  /** Tri corrigé ou relancé : met à jour le message affiché et la liste */
  onAiChange?: (ai: MessageAi) => void;
}) {
  const toast = useToast();
  const canSummarize = useAiFeature("summary");
  const canTriage = useAiFeature("triage");
  const [summary, setSummary] = useState<{ id: string; text: string } | null>(
    message.ai?.summary ? { id: message.id, text: message.ai.summary } : null,
  );
  const [replies, setReplies] = useState<{ id: string; list: { text: string; html: string }[] } | null>(null);
  const [busy, setBusy] = useState<"summary" | "replies" | "triage" | "translate" | null>(null);
  const [editing, setEditing] = useState(false);
  const [alertCollapsed, toggleAlert] = useCollapsed("ai-alert");
  const [panelCollapsed, togglePanel] = useCollapsed("ai-panel");
  const ai = message.ai;
  const shownSummary = summary?.id === message.id ? summary.text : ai?.summary;
  const shownReplies = replies?.id === message.id ? replies.list : null;

  const run = async (kind: "summary" | "replies", refresh = false) => {
    setBusy(kind);
    try {
      if (kind === "summary") {
        const r = await api<{ summary: string }>(`/api/ai/messages/${message.id}/summary${refresh ? "?refresh" : ""}`, { method: "POST" });
        setSummary({ id: message.id, text: r.summary });
      } else {
        const r = await api<{ replies: { text: string; html: string }[] }>(`/api/ai/messages/${message.id}/replies`, { method: "POST" });
        setReplies({ id: message.id, list: r.replies });
      }
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const translate = async () => {
    setBusy("translate");
    try {
      onTranslate?.(await requestTranslation(message.id, "français"));
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const editTriage = async (edit: TriageEdit | null) => {
    setBusy("triage");
    try {
      const r = edit
        ? await api<{ ai: MessageAi }>(`/api/ai/messages/${message.id}/triage`, { method: "PATCH", json: edit })
        : await api<{ ai: MessageAi }>(`/api/ai/messages/${message.id}/triage`, { method: "POST" });
      onAiChange?.(r.ai);
      if (edit?.suspect === false) toast("Alerte retirée pour ce message", "success");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const risky = ai?.phishing && ai.phishing.risk !== "low";
  if (!canSummarize && !ai?.triagedAt) return null;
  const showBody = !panelCollapsed;

  return (
    <div className="mt-4 space-y-3">
      {risky && (
        <div className="flex items-start gap-2 rounded-xl bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <b className="font-semibold">{ai.phishing!.risk === "high" ? "Hameçonnage probable." : "Message suspect."}</b>
            {!alertCollapsed && (
              <>
                {" "}
                Ne cliquez sur aucun lien et ne communiquez aucun mot de passe ni coordonnée bancaire.
                {ai.phishing!.reasons.length > 0 && <span className="block text-danger/80">{ai.phishing!.reasons.join(" · ")}</span>}
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => editTriage({ suspect: false })}
            disabled={busy !== null}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[12px] font-medium hover:bg-danger/10 disabled:opacity-50"
          >
            <ShieldCheck size={13} /> Ce n&apos;est pas suspect
          </button>
          <CollapseButton collapsed={alertCollapsed} onClick={toggleAlert} className="-my-0.5 shrink-0 hover:bg-danger/10" />
        </div>
      )}

      <div className={cn("rounded-xl border border-line bg-surface px-3.5", panelCollapsed ? "py-1.5" : "py-3")}>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={togglePanel} aria-expanded={!panelCollapsed} className="inline-flex items-center gap-1.5 rounded">
            <Sparkles size={14} className="text-accent" />
            <span className="text-[13px] font-semibold">Assistant</span>
          </button>
          <AiBadges ai={ai ? { ...ai, phishing: undefined } : undefined} />
          {ai?.triagedAt && (
            <button
              type="button"
              title="Modifier le tri"
              aria-label="Modifier le tri"
              aria-pressed={editing}
              onClick={() => {
                setEditing((e) => !e);
                if (panelCollapsed) togglePanel();
              }}
              className={cn("rounded p-1 text-subtle hover:text-fg", editing && "bg-surface-2 text-fg")}
            >
              <Pencil size={12} />
            </button>
          )}
          <span className="flex-1" />
          {canSummarize && showBody && (
            <>
              {!shownSummary && (
                <Button size="sm" variant="ghost" onClick={() => run("summary")} disabled={busy !== null}>
                  {busy === "summary" ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} Résumer
                </Button>
              )}
              {onTranslate && (
                <Button size="sm" variant="ghost" onClick={translate} disabled={busy !== null}>
                  {busy === "translate" ? <Loader2 size={13} className="animate-spin" /> : <TranslateIcon size={13} />} Traduire
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => run("replies")} disabled={busy !== null}>
                {busy === "replies" ? <Loader2 size={13} className="animate-spin" /> : <MessageSquareReply size={13} />} Suggérer des réponses
              </Button>
            </>
          )}
          <CollapseButton collapsed={panelCollapsed} onClick={togglePanel} className="text-subtle hover:bg-hover hover:text-fg" />
        </div>

        {showBody && editing && ai && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 px-2.5 py-2 text-[13px]">
            <select
              className={cn(inputClass, "h-7 w-auto py-0 text-[13px]")}
              aria-label="Catégorie"
              value={ai.category ?? "autre"}
              disabled={busy !== null}
              onChange={(e) => editTriage({ category: e.target.value as AiCategory })}
            >
              {AI_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
            <select
              className={cn(inputClass, "h-7 w-auto py-0 text-[13px]")}
              aria-label="Priorité"
              value={ai.priority ?? "normal"}
              disabled={busy !== null}
              onChange={(e) => editTriage({ priority: e.target.value as "high" | "normal" | "low" })}
            >
              <option value="high">Prioritaire</option>
              <option value="normal">Priorité normale</option>
              <option value="low">Priorité basse</option>
            </select>
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={Boolean(ai.needsReply)} disabled={busy !== null} onChange={(e) => editTriage({ needsReply: e.target.checked })} />
              À répondre
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={Boolean(risky)} disabled={busy !== null} onChange={(e) => editTriage({ suspect: e.target.checked })} />
              Suspect
            </label>
            <span className="flex-1" />
            {busy === "triage" && <Loader2 size={13} className="animate-spin text-muted" />}
            {canTriage && (
              <Button size="sm" variant="ghost" onClick={() => editTriage(null)} disabled={busy !== null} title="Vos corrections sont conservées">
                <RefreshCw size={13} /> Réanalyser
              </Button>
            )}
          </div>
        )}

        {showBody &&
          (shownSummary ? (
            <div className="mt-2 flex items-start gap-2">
              <p className="flex-1 whitespace-pre-line text-[13px] leading-relaxed text-fg/90">{shownSummary}</p>
              {canSummarize && (
                <button type="button" title="Régénérer le résumé" aria-label="Régénérer le résumé" onClick={() => run("summary", true)} className="rounded p-1 text-subtle hover:text-fg">
                  <RefreshCw size={13} className={cn(busy === "summary" && "animate-spin")} />
                </button>
              )}
            </div>
          ) : (
            ai?.gist && <p className="mt-2 text-[13px] text-muted">{ai.gist}</p>
          ))}

        {showBody && ai?.events && ai.events.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {ai.events.map((e, i) => (
              <a
                key={i}
                href={`/api/ai/messages/${message.id}/event?i=${i}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-[12px] hover:bg-hover"
              >
                <CalendarPlus size={13} className="text-accent" />
                {e.title} · {formatEventDate(e.start)}
                {e.location ? ` · ${e.location}` : ""}
              </a>
            ))}
          </div>
        )}

        {showBody && shownReplies && (
          <div className="mt-3 space-y-1.5">
            <p className="text-[11px] font-medium uppercase tracking-wide text-subtle">Réponses proposées (modifiables avant envoi)</p>
            {shownReplies.map((r, i) => (
              <button
                key={i}
                type="button"
                onClick={() => onReply(r.html)}
                className="block w-full rounded-lg border border-line px-3 py-2 text-left text-[13px] hover:border-accent hover:bg-accent-soft"
              >
                {r.text}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function requestTranslation(id: string, language: string, refresh = false) {
  return api<MessageTranslation>(`/api/ai/messages/${id}/translate`, { method: "POST", json: { language, refresh } });
}

/** Bandeau au-dessus d'un message traduit : langue, autre langue, retour à l'original */
export function TranslationBar({
  messageId,
  translation,
  onChange,
  onClose,
}: {
  messageId: string;
  translation: MessageTranslation;
  onChange: (translation: MessageTranslation) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const change = async (language: string, refresh = false) => {
    setBusy(true);
    try {
      onChange(await requestTranslation(messageId, language, refresh));
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  const languages = TRANSLATE_LANGUAGES.includes(translation.language) ? TRANSLATE_LANGUAGES : [translation.language, ...TRANSLATE_LANGUAGES];
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-accent-soft px-3 py-1.5 text-[13px]">
      <TranslateIcon size={14} className="text-accent" />
      <span>
        {translation.sourceLanguage && translation.sourceLanguage !== translation.language ? `Original en ${translation.sourceLanguage} · traduit en` : "Traduit en"}
      </span>
      <select
        className={cn(inputClass, "h-7 w-auto py-0 text-[13px]")}
        aria-label="Langue de traduction"
        value={translation.language}
        disabled={busy}
        onChange={(e) => change(e.target.value)}
      >
        {languages.map((l) => (
          <option key={l}>{l}</option>
        ))}
      </select>
      {busy && <Loader2 size={13} className="animate-spin text-muted" />}
      <span className="flex-1" />
      <button type="button" title="Retraduire" aria-label="Retraduire" onClick={() => change(translation.language, true)} disabled={busy} className="rounded p-1 text-subtle hover:text-fg">
        <RefreshCw size={13} />
      </button>
      <button type="button" onClick={onClose} className="rounded px-1.5 py-0.5 font-medium text-accent hover:underline">
        Afficher l&apos;original
      </button>
    </div>
  );
}

const TRANSLATE_LANGUAGES = ["français", "anglais", "espagnol", "allemand", "italien", "portugais", "néerlandais", "arabe", "chinois"];

function formatEventDate(iso: string) {
  const [d, t] = iso.split("T");
  const date = new Date(`${d}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  return t ? `${date} à ${t.slice(0, 5).replace(":", " h ")}` : date;
}

/* ---------- Assistant de rédaction ---------- */

type WriteAction = "draft" | "fix" | "shorter" | "longer" | "formal" | "friendly" | "translate" | "custom";

const QUICK_ACTIONS: { id: WriteAction; label: string }[] = [
  { id: "fix", label: "Corriger" },
  { id: "shorter", label: "Plus court" },
  { id: "longer", label: "Plus détaillé" },
  { id: "formal", label: "Plus formel" },
  { id: "friendly", label: "Plus chaleureux" },
];

const LANGUAGES = ["anglais", "français", "espagnol", "allemand", "italien", "portugais", "néerlandais", "arabe", "chinois"];

export type AiWriteContext = { subject?: string; replyTo?: string };

/**
 * Rédige ou transforme le texte de l'éditeur. Avec une sélection, seule la sélection est
 * transformée ; sinon tout le message. Le résultat est affiché avant d'être inséré.
 */
export function AiWriteDialog({ editor, context, onClose }: { editor: Editor; context?: AiWriteContext; onClose: () => void }) {
  const toast = useToast();
  // Plage visée, mémorisée à l'ouverture (le focus part dans la boîte de dialogue)
  const [range] = useState(() => {
    const { from, to, empty } = editor.state.selection;
    if (!empty) return { from, to, text: editor.state.doc.textBetween(from, to, "\n\n"), selection: true };
    const text = editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n\n").trim();
    return { from: 0, to: editor.state.doc.content.size, text, selection: false };
  });
  const hasText = range.text.trim().length > 0;
  const [instruction, setInstruction] = useState("");
  const [custom, setCustom] = useState("");
  const [language, setLanguage] = useState("anglais");
  const [busy, setBusy] = useState<WriteAction | null>(null);
  const [result, setResult] = useState<{ text: string; html: string; action: WriteAction } | null>(null);

  const run = async (action: WriteAction) => {
    setBusy(action);
    try {
      const r = await api<{ text: string; html: string }>("/api/ai/write", {
        method: "POST",
        json: {
          action,
          text: action === "draft" ? undefined : range.text,
          instruction: action === "draft" ? instruction : action === "custom" ? custom : undefined,
          language: action === "translate" ? language : undefined,
          subject: context?.subject,
          replyTo: context?.replyTo,
        },
      });
      setResult({ ...r, action });
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const apply = () => {
    if (!result) return;
    const chain = editor.chain().focus();
    if (result.action === "draft" && !(range.selection || !hasText)) chain.insertContent(result.html).run();
    else chain.insertContentAt({ from: range.from, to: range.to }, result.html).run();
    onClose();
  };

  const spinner = (a: WriteAction) => busy === a && <Loader2 size={13} className="animate-spin" />;

  return (
    <Modal
      open
      onClose={onClose}
      title="Assistant de rédaction"
      wide
      footer={
        result ? (
          <>
            <Button onClick={() => setResult(null)}>Recommencer</Button>
            <Button variant="primary" onClick={apply}>
              {result.action === "draft" && !range.selection && hasText ? "Insérer" : "Remplacer"}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Fermer</Button>
        )
      }
    >
      {result ? (
        <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm leading-relaxed">{result.text}</div>
      ) : (
        <div className="space-y-5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (instruction.trim()) void run("draft");
            }}
          >
            <Field label="Rédiger un message" hint="Ex. : « relance cordiale pour la facture 142, paiement attendu sous 8 jours »">
              <textarea className={cn(inputClass, "h-20 py-2")} value={instruction} onChange={(e) => setInstruction(e.target.value)} autoFocus />
            </Field>
            <Button type="submit" variant="primary" size="sm" className="mt-2" disabled={!instruction.trim() || busy !== null}>
              {spinner("draft") || <Sparkles size={13} />} Rédiger
            </Button>
          </form>

          <div>
            <p className="mb-2 text-[13px] font-medium text-muted">
              {hasText ? (range.selection ? "Transformer la sélection" : "Transformer tout le message") : "Écrivez ou sélectionnez du texte pour le transformer"}
            </p>
            <div className="flex flex-wrap gap-2">
              {QUICK_ACTIONS.map((a) => (
                <Button key={a.id} size="sm" onClick={() => run(a.id)} disabled={!hasText || busy !== null}>
                  {spinner(a.id)} {a.label}
                </Button>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Languages size={15} className="text-muted" />
              <select className={cn(inputClass, "h-8 w-40")} value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Langue">
                {LANGUAGES.map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
              <Button size="sm" onClick={() => run("translate")} disabled={!hasText || busy !== null}>
                {spinner("translate")} Traduire
              </Button>
            </div>
            <div className="mt-3 flex gap-2">
              <input
                className={cn(inputClass, "h-8")}
                placeholder="Autre consigne : « ajoute une formule de politesse »…"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
              <Button size="sm" onClick={() => run("custom")} disabled={!hasText || !custom.trim() || busy !== null}>
                {spinner("custom")} Appliquer
              </Button>
            </div>
          </div>
          <p className="text-xs text-subtle">Le texte est envoyé au service d&apos;IA configuré sur ce serveur. Relisez toujours le résultat avant de l&apos;envoyer.</p>
        </div>
      )}
    </Modal>
  );
}
