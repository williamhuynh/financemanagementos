import { Query, type Databases } from "node-appwrite";
import { COLLECTIONS } from "../collection-names";

type Counts = { transactions: number; transferPairs: number };

/**
 * Delete an import with its transactions and their transfer pairs. The import
 * record goes last, so an interrupted delete can be run again. Returns false
 * when `deadline` passed before it finished.
 */
export async function deleteImport(
  databases: Databases, databaseId: string, workspaceId: string, importId: string,
  { deadline = Infinity, counts = { transactions: 0, transferPairs: 0 } }: { deadline?: number; counts?: Counts } = {}
): Promise<boolean> {
  const remove = (collection: string, id: string) =>
    databases.deleteDocument(databaseId, collection, id).catch((error) => {
      if (error?.code !== 404) throw error;
    });

  while (true) {
    if (Date.now() > deadline) return false;
    const { documents } = await databases.listDocuments(databaseId, COLLECTIONS.TRANSACTIONS, [
      Query.equal("workspace_id", workspaceId), Query.equal("import_id", importId), Query.limit(25),
    ]);
    if (documents.length === 0) break;
    const ids = documents.map((doc) => doc.$id);

    for (const side of ["from_transaction_id", "to_transaction_id"]) {
      while (true) {
        const pairs = await databases.listDocuments(databaseId, COLLECTIONS.TRANSFER_PAIRS, [
          Query.equal("workspace_id", workspaceId), Query.equal(side, ids), Query.limit(100),
        ]);
        if (pairs.documents.length === 0) break;
        await Promise.all(pairs.documents.map((pair) => remove(COLLECTIONS.TRANSFER_PAIRS, pair.$id)));
        counts.transferPairs += pairs.documents.length;
      }
    }
    await Promise.all(ids.map((id) => remove(COLLECTIONS.TRANSACTIONS, id)));
    counts.transactions += ids.length;
  }

  await remove(COLLECTIONS.IMPORTS, importId);
  return true;
}
