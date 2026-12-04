import { authenticateFirebaseRequest } from "@/lib/firebase-auth-server";
import { getAdminFirestore, getAdminStorageBucket } from "@/lib/firebase-admin";
import { deleteCatalog, deleteChannel, deletePublication } from "@/lib/moderation-cleanup";

export const runtime = "nodejs";

type DeleteRequest = {
  targetType: "publication" | "catalog" | "channel";
  targetId: string;
};

function isDeleteRequest(value: unknown): value is DeleteRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const request = value as Record<string, unknown>;
  if ((request.targetType !== "publication" && request.targetType !== "catalog" && request.targetType !== "channel")
    || typeof request.targetId !== "string") return false;
  if (request.targetType === "channel")
    return request.targetId.length > 0 && request.targetId.length <= 128 && !request.targetId.includes("/");
  return /^[0-9a-f-]{36}$/i.test(request.targetId);
}

function noStoreJson(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {//retorna se o usuário autenticado é moderador, sem expor dados do perfil público
  const authentication = await authenticateFirebaseRequest(request);
  if (!authentication.ok)
    return noStoreJson({ error: authentication.error }, authentication.status);

  try {
    const database = getAdminFirestore(authentication.user.projectId);
    const moderator = await database.collection("moderadores").doc(authentication.user.uid).get();
    return noStoreJson({ isModerator: moderator.get("ativo") === true });
  } catch (error) {
    console.error("Moderator status could not be checked", {
      userId: authentication.user.uid,
      error: error instanceof Error ? error.message : "unknown",
    });
    return noStoreJson({ error: "moderator-status-unavailable" }, 503);
  }
}

export async function DELETE(request: Request) {//exclui publicação, catálogo ou canal, se o usuário autenticado for moderador
  const authentication = await authenticateFirebaseRequest(request);
  if (!authentication.ok)
    return noStoreJson({ error: authentication.error }, authentication.status);

  const body: unknown = await request.json().catch(() => null);
  if (!isDeleteRequest(body))
    return noStoreJson({ error: "invalid-moderation-target" }, 400);

  try {
    const database = getAdminFirestore(authentication.user.projectId);
    const moderator = await database.collection("moderadores").doc(authentication.user.uid).get();
    if (moderator.get("ativo") !== true)
      return noStoreJson({ error: "forbidden" }, 403);

    if (body.targetType === "publication") {
      const publication = await database.collection("publicacao").doc(body.targetId).get();
      if (!publication.exists)
        return noStoreJson({ error: "target-not-found" }, 404);
      const creatorId = publication.get("criador");
      if (typeof creatorId !== "string" || !creatorId || creatorId.includes("/") || creatorId.length > 128)
        return noStoreJson({ error: "target-data-invalid" }, 409);
      await deletePublication(database, getAdminStorageBucket(authentication.user.projectId), body.targetId, creatorId);
    } else if (body.targetType === "catalog") {
      const catalog = await database.collection("catalogo").doc(body.targetId).get();
      if (!catalog.exists)
        return noStoreJson({ error: "target-not-found" }, 404);
      await deleteCatalog(database, body.targetId);
    } else {
      await deleteChannel(database, getAdminStorageBucket(authentication.user.projectId), body.targetId, authentication.user.projectId);
    }

    return noStoreJson({ deleted: true });
  } catch (error) {
    console.error("Moderator deletion failed", {
      moderatorId: authentication.user.uid,
      targetType: body.targetType,
      targetId: body.targetId,
      error: error instanceof Error ? error.message : "unknown",
    });
    return noStoreJson({ error: "moderation-delete-failed" }, 503);
  }
}
