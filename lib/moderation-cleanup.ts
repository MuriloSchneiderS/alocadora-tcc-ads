import "server-only";

import type { Bucket } from "@google-cloud/storage";
import { getAdminAuth } from "@/lib/firebase-admin-auth";
import { FieldValue, type DocumentReference, type Firestore, type QueryDocumentSnapshot } from "firebase-admin/firestore";

const EMPTY_CATALOG_THUMBNAIL = "/assets/catalogo_vazio.png";

//Funções de exclusão de publicações, catálogos e canais, usadas pelo endpoint de moderação e por testes automatizados. Não expõem dados do usuário autenticado nem do conteúdo a ser excluído, apenas retornam sucesso ou falha.

async function deleteDocuments(documents: QueryDocumentSnapshot[]) {
  for (let index = 0; index < documents.length; index += 450) {
    const batch = documents[index].ref.firestore.batch();
    for (const document of documents.slice(index, index + 450))
      batch.delete(document.ref);
    await batch.commit();
  }
}

async function removePublicationFromCatalogs(database: Firestore, publicationId: string) {
  const catalogs = await database.collection("catalogo")
    .where("publicacoes", "array-contains", publicationId)
    .get();

  for (const catalog of catalogs.docs) {
    const publicationIds = catalog.get("publicacoes");
    if (!Array.isArray(publicationIds)) continue;
    const updatedIds = publicationIds.filter((id) => id !== publicationId);
    let thumbnail = EMPTY_CATALOG_THUMBNAIL;
    if (updatedIds.length > 0) {
      const firstPublication = await database.collection("publicacao").doc(String(updatedIds[0])).get();
      thumbnail = String(firstPublication.get("miniatura") || EMPTY_CATALOG_THUMBNAIL);
    }
    await catalog.ref.update({ publicacoes: updatedIds, miniatura: thumbnail });
  }
}

async function removeCatalogFromPublications(database: Firestore, catalogId: string) {
  const publications = await database.collection("publicacao")
    .where("catalogos", "array-contains", catalogId)
    .get();

  for (const publication of publications.docs) {
    const catalogIds = publication.get("catalogos");
    if (Array.isArray(catalogIds))
      await publication.ref.update({ catalogos: catalogIds.filter((id) => id !== catalogId) });
  }
}

async function removeCatalogEntitlements(database: Firestore, catalogId: string) {
  const grants = await database.collectionGroup("fontes")
    .where("origem_tipo", "==", "catalogo")
    .where("origem_id", "==", catalogId)
    .get();
  const accessDocuments = new Map<string, DocumentReference>();

  for (const grant of grants.docs) {
    const accessDocument = grant.ref.parent.parent;
    if (accessDocument) accessDocuments.set(accessDocument.path, accessDocument);
  }
  await deleteDocuments(grants.docs);

  for (const accessDocument of accessDocuments.values()) {
    const remainingGrants = await accessDocument.collection("fontes").get();
    if (remainingGrants.empty) {
      await accessDocument.delete();
      continue;
    }

    const now = Date.now();
    const activeGrants = remainingGrants.docs.filter((grant) => {
      const data = grant.data();
      if (data.ativo !== true) return false;
      if (data.expira_em == null) return data.tipo === "compra";
      const expiry = data.expira_em instanceof Date
        ? data.expira_em.getTime()
        : typeof data.expira_em?.toMillis === "function" ? data.expira_em.toMillis() : 0;
      return expiry > now;
    });
    const hasPerpetualGrant = activeGrants.some((grant) => grant.get("expira_em") == null);
    const latestExpiry = activeGrants.reduce<number | null>((latest, grant) => {
      const expiry = grant.get("expira_em");
      if (expiry == null) return latest;
      const expiryMillis = typeof expiry?.toMillis === "function" ? expiry.toMillis() : 0;
      return expiryMillis > (latest ?? 0) ? expiryMillis : latest;
    }, null);
    await accessDocument.set({
      ativo: hasPerpetualGrant || Boolean(latestExpiry && latestExpiry > now),
      expira_em: hasPerpetualGrant ? null : latestExpiry ? new Date(latestExpiry) : null,
      atualizado_em: FieldValue.serverTimestamp(),
    }, { merge: true });
  }
}

async function removePaymentProducts(database: Firestore, originType: "publicacao" | "catalogo", originId: string) {
  const products = await database.collection("produto_gateway")
    .where("origem_tipo", "==", originType)
    .where("origem_id", "==", originId)
    .get();
  await deleteDocuments(products.docs);
}

async function removePublicationPaymentReferences(database: Firestore, publicationId: string) {
  const [transactions, subscriptions] = await Promise.all([
    database.collection("transacao").where("publicacoes", "array-contains", publicationId).get(),
    database.collection("assinatura").where("publicacoes", "array-contains", publicationId).get(),
  ]);

  for (const transaction of transactions.docs) {
    const data = transaction.data();
    const publicationIds = Array.isArray(data.publicacoes) ? data.publicacoes : [];
    const updatedIds = publicationIds.filter((id) => id !== publicationId);
    if ((data.origem_tipo === "publicacao" && data.origem_id === publicationId) || updatedIds.length === 0)
      await database.recursiveDelete(transaction.ref);
    else
      await transaction.ref.update({ publicacoes: updatedIds });
  }

  for (const subscription of subscriptions.docs) {
    const publicationIds = subscription.get("publicacoes");
    if (!Array.isArray(publicationIds)) continue;
    const updatedIds = publicationIds.filter((id) => id !== publicationId);
    if (updatedIds.length === 0)
      await database.recursiveDelete(subscription.ref);
    else
      await subscription.ref.update({ publicacoes: updatedIds });
  }
}

async function deletePublicationAccess(
  database: Firestore,
  publicationId: string,
  transactions: QueryDocumentSnapshot[],
) {
  const transactionIds = [...new Set(transactions.map((transaction) => transaction.id))];
  const accessDocuments = new Map<string, DocumentReference>();

  for (let index = 0; index < transactionIds.length; index += 30) {
    const grants = await database.collectionGroup("fontes")
      .where("transacao", "in", transactionIds.slice(index, index + 30))
      .get();
    for (const grant of grants.docs) {
      const accessDocument = grant.ref.parent.parent;
      if (accessDocument?.id === publicationId)
        accessDocuments.set(accessDocument.path, accessDocument);
    }
  }

  for (const accessDocument of accessDocuments.values())
    await database.recursiveDelete(accessDocument);
}

async function removeCatalogPaymentReferences(database: Firestore, catalogId: string) {
  const [transactions, subscriptions] = await Promise.all([
    database.collection("transacao")
      .where("origem_tipo", "==", "catalogo")
      .where("origem_id", "==", catalogId)
      .get(),
    database.collection("assinatura").where("catalogo", "==", catalogId).get(),
  ]);
  await Promise.all([
    deleteDocuments(transactions.docs),
    deleteDocuments(subscriptions.docs),
    removeCatalogEntitlements(database, catalogId),
    removePaymentProducts(database, "catalogo", catalogId),
  ]);
}

async function deleteRatings(database: Firestore, field: "publicacao" | "catalogo", targetId: string) {
  const ratings = await database.collection("avaliacao").where(field, "==", targetId).get();
  await deleteDocuments(ratings.docs);
}

export async function deletePublication(
  database: Firestore,
  bucket: Bucket,
  publicationId: string,
  creatorId: string,
) {
  await Promise.all([
    bucket.deleteFiles({ prefix: `publicacoes/arquivos/${creatorId}/${publicationId}/`, force: true }),
    bucket.deleteFiles({ prefix: `publicacoes/miniaturas/${creatorId}/${publicationId}/`, force: true }),
  ]);
  await removePublicationFromCatalogs(database, publicationId);
  await Promise.all([
    deleteRatings(database, "publicacao", publicationId),
    removePaymentProducts(database, "publicacao", publicationId),
  ]);
  const transactions = await database.collection("transacao")
    .where("publicacoes", "array-contains", publicationId)
    .get();
  await deletePublicationAccess(database, publicationId, transactions.docs);
  await removePublicationPaymentReferences(database, publicationId);
  await database.recursiveDelete(database.collection("publicacao").doc(publicationId));
}

export async function deleteCatalog(database: Firestore, catalogId: string) {
  await removeCatalogFromPublications(database, catalogId);
  await Promise.all([
    deleteRatings(database, "catalogo", catalogId),
    removeCatalogPaymentReferences(database, catalogId),
  ]);
  await database.recursiveDelete(database.collection("catalogo").doc(catalogId));
}

async function deleteUserRatings(database: Firestore, userId: string) {
  const ratings = await database.collection("avaliacao").where("usuario", "==", userId).get();
  const targets = new Map<string, { collection: "publicacao" | "catalogo"; id: string }>();
  for (const rating of ratings.docs) {
    const publicationId = rating.get("publicacao");
    const catalogId = rating.get("catalogo");
    if (typeof publicationId === "string")
      targets.set(`publicacao/${publicationId}`, { collection: "publicacao", id: publicationId });
    if (typeof catalogId === "string")
      targets.set(`catalogo/${catalogId}`, { collection: "catalogo", id: catalogId });
  }
  await deleteDocuments(ratings.docs);

  for (const target of targets.values()) {
    const targetRef = database.collection(target.collection).doc(target.id);
    const targetDocument = await targetRef.get();
    if (!targetDocument.exists) continue;
    const remainingRatings = await database.collection("avaliacao")
      .where(target.collection, "==", target.id)
      .get();
    const validRatings = remainingRatings.docs
      .map((rating) => rating.get("nota"))
      .filter((rating): rating is number => typeof rating === "number" && rating >= 1 && rating <= 5);
    const average = validRatings.length > 0
      ? Math.round(validRatings.reduce((total, rating) => total + rating, 0) / validRatings.length * 10) / 10
      : 0;
    await targetRef.update({ avaliacao: average });
  }
}

export async function deleteChannel(
  database: Firestore,
  bucket: Bucket,
  userId: string,
  projectId: string,
) {
  const [catalogs, publications] = await Promise.all([
    database.collection("catalogo").where("criador", "==", userId).get(),
    database.collection("publicacao").where("criador", "==", userId).get(),
  ]);
  const catalogIds = catalogs.docs.map((catalog) => catalog.id);

  for (const catalogId of catalogIds)
    await deleteCatalog(database, catalogId);
  for (const publication of publications.docs) {
    const creatorId = String(publication.get("criador") || userId);
    await deletePublication(database, bucket, publication.id, creatorId);
  }

  const follows = await Promise.all([
    database.collection("canal_seguindo").where("seguidor", "==", userId).get(),
    database.collection("canal_seguindo").where("canal", "==", userId).get(),
  ]);
  const followDocuments = new Map(follows.flatMap((snapshot) =>
    snapshot.docs.map((document) => [document.ref.path, document] as const),
  ));
  await Promise.all([
    bucket.deleteFiles({ prefix: `usuarios/${userId}/`, force: true }),
    deleteUserRatings(database, userId),
    deleteDocuments([...followDocuments.values()]),
  ]);

  const [purchases, sales, subscriptions, withdrawals] = await Promise.all([
    database.collection("transacao").where("comprador", "==", userId).get(),
    database.collection("transacao").where("vendedor", "==", userId).get(),
    database.collection("assinatura").where("usuario", "==", userId).get(),
    database.collection("saque").where("vendedor", "==", userId).get(),
  ]);
  const transactions = new Map([...purchases.docs, ...sales.docs].map((document) => [document.ref.path, document]));
  await Promise.all([
    deleteDocuments([...transactions.values()]),
    deleteDocuments(subscriptions.docs),
    deleteDocuments(withdrawals.docs),
    database.recursiveDelete(database.collection("acesso").doc(userId)),
    database.recursiveDelete(database.collection("usuario").doc(userId)),
    database.collection("dados_recebimento").doc(userId).delete(),
    database.collection("abacatepay_cliente").doc(userId).delete(),
  ]);
  try {
    await getAdminAuth(projectId).deleteUser(userId);
  } catch (error) {
    const userAlreadyDeleted = typeof error === "object" && error !== null
      && "code" in error && error.code === "auth/user-not-found";
    if (!userAlreadyDeleted) throw error;
  }
  await database.collection("moderadores").doc(userId).delete();
}
