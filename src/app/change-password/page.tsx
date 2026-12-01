"use client";

import { useState } from "react";
import { AuthCard, AuthField, AuthSubmit } from "@/components/auth-card";

/** Première connexion avec un mot de passe provisoire : la personne choisit le sien */
export default function ChangePasswordPage() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const mismatch = Boolean(confirm) && next !== confirm;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mismatch) return;
    setLoading(true);
    setError(null);
    const res = await fetch("/api/auth/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: current, newPassword: next }),
    }).catch(() => null);
    if (res?.ok) {
      // Nouveau cookie de session posé par l'API : rechargement complet volontaire
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/";
      return;
    }
    if (res?.status === 401) {
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/login";
      return;
    }
    const data = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
    setError(data?.error ?? "Modification impossible");
    setLoading(false);
  };

  return (
    <AuthCard title="Choisissez votre mot de passe" subtitle="Remplacez le mot de passe provisoire reçu par e-mail." onSubmit={submit}>
      <AuthField label="Mot de passe provisoire" type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
      <AuthField label="Nouveau mot de passe (10 caractères minimum)" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
      <AuthField label="Confirmer le nouveau mot de passe" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      {mismatch && <p className="mb-1 text-[13px] text-danger">Les deux mots de passe ne correspondent pas.</p>}
      {error && <p className="mb-1 text-[13px] text-danger">{error}</p>}
      <AuthSubmit loading={loading} disabled={!current || next.length < 10 || next !== confirm}>
        Enregistrer et continuer
      </AuthSubmit>
    </AuthCard>
  );
}
