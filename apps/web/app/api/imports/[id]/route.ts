import { NextResponse } from "next/server";
import { Query } from "node-appwrite";
import { getApiContext } from "../../../../lib/api-auth";
import { requireWorkspacePermission } from "../../../../lib/workspace-guard";
import { rateLimit, DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { writeAuditLog, getClientIp } from "../../../../lib/audit";
import { deleteImport } from "../../../../lib/imports/delete-import";

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const blocked = await rateLimit(request, DATA_RATE_LIMITS.delete);
  if (blocked) return blocked;

  try {
    const ctx = await getApiContext();
    if (!ctx) {
      return NextResponse.json(
        { error: "Unauthorized or missing configuration." },
        { status: 401 }
      );
    }

    const { databases, config, workspaceId, user } = ctx;
    const { id } = await params;

    // Check delete permission
    await requireWorkspacePermission(workspaceId, user.$id, 'delete');

    // Verify the import exists and belongs to the user's workspace before deleting its associated data
    const existingImports = await databases.listDocuments(
      config.databaseId,
      "imports",
      [Query.equal("$id", id), Query.equal("workspace_id", workspaceId), Query.limit(1)]
    );

    if (existingImports.documents.length === 0) {
      return NextResponse.json(
        { error: "Import not found or access denied." },
        { status: 404 }
      );
    }

    const counts = { transactions: 0, transferPairs: 0 };
    await deleteImport(databases, config.databaseId, workspaceId, id, { counts });
    const { transactions: deletedTransactions, transferPairs: deletedTransferPairs } = counts;

    writeAuditLog(databases, config.databaseId, {
      workspace_id: workspaceId,
      user_id: user.$id,
      action: "delete",
      resource_type: "import",
      resource_id: id,
      summary: `Deleted import ${id} (${deletedTransactions} transactions, ${deletedTransferPairs} transfer pairs)`,
      ip_address: getClientIp(request),
    });

    return NextResponse.json({
      ok: true,
      deletedTransactions,
      deletedTransferPairs
    });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message.includes('not member')) {
        return NextResponse.json({ error: 'Access denied' }, { status: 403 });
      }
      if (error.message.includes('Insufficient permission')) {
        return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
      }
    }
    console.error('Import DELETE error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
