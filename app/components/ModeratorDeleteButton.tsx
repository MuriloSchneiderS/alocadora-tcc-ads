"use client";

import { signOut } from "firebase/auth";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { auth } from "../../lib/firebase";
import { useAuth } from "../providers";

type TargetType = "publication" | "catalog" | "channel";

type ModeratorDeleteButtonProps = {
  targetType: TargetType;
  targetId: string;
  targetName: string;
  returnTo: string;
};

export default function ModeratorDeleteButton({
  targetType,
  targetId,
  targetName,
  returnTo,
}: ModeratorDeleteButtonProps) {
  const router = useRouter();
  const { user, isLoading } = useAuth();
  const [moderatorUid, setModeratorUid] = useState<string | null>(null);//uid do moderador autenticado (firebase auth), ou null se não for moderador
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (isLoading) return;
    if (!user) return;

    const authenticatedUser = user;
    let isCurrent = true;
    async function checkModerator() {
      try {
        const response = await fetch("/api/moderation", {
          headers: { Authorization: `Bearer ${await authenticatedUser.getIdToken()}` },
          cache: "no-store",
        });
        const result: unknown = await response.json();
        const moderator = typeof result === "object" && result !== null
          && "isModerator" in result && result.isModerator === true;
        if (isCurrent) setModeratorUid(response.ok && moderator ? authenticatedUser.uid : null);
      } catch {
        if (isCurrent) setModeratorUid(null);
      }
    }

    void checkModerator();
    return () => { isCurrent = false; };
  }, [isLoading, user]);

  async function handleDelete() {
    if (!user || isDeleting) return;
    const targetDescription = targetType === "channel"
      ? "o canal e a conta, incluindo todas as publicações, catálogos e dados associados"
      : targetType === "catalog" ? "o catálogo" : "a publicação e os arquivos associados";
    if (!window.confirm(`Excluir permanentemente ${targetDescription} "${targetName}"? Esta ação não pode ser desfeita.`))
      return;

    setIsDeleting(true);
    setError("");
    try {
      const response = await fetch("/api/moderation", {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${await user.getIdToken()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ targetType, targetId }),
      });
      const result: unknown = await response.json().catch(() => null);
      if (!response.ok)
        throw new Error(typeof result === "object" && result !== null && "error" in result
          && typeof result.error === "string" ? result.error : "moderation-delete-failed");
      if (targetType === "channel" && targetId === user.uid)
        await signOut(auth);
      router.replace(returnTo);
    } catch (caught) {
      setError(caught instanceof Error && caught.message === "forbidden"
        ? "Sua conta não tem mais permissão para moderar."
        : "Não foi possível concluir a exclusão. Tente novamente.");
      setIsDeleting(false);
    }
  }

  if (!user || moderatorUid !== user.uid) return null;

  return <div className="flex flex-col items-end gap-1">
    <button
      type="button"
      onClick={() => void handleDelete()}
      disabled={isDeleting}
      className="border border-red bg-panel-muted px-3 py-2 text-xs font-bold text-red hover:bg-red hover:text-white disabled:cursor-wait disabled:opacity-60"
    >{isDeleting ? "EXCLUINDO..." : "EXCLUIR COMO MODERADOR"}</button>
    {error && <p role="alert" className="max-w-64 text-right text-xs text-red">{error}</p>}
  </div>;
}
