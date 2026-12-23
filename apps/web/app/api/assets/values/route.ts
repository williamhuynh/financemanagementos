import { NextResponse } from "next/server";
import { ID } from "node-appwrite";
import { getApiContext } from "../../../../lib/api-auth";
import { requireWorkspacePermission } from "../../../../lib/workspace-guard";
import { getWorkspaceById } from "../../../../lib/workspace-service";
import { rateLimit, DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { validateBody, AssetValuesCreateSchema } from "../../../../lib/validations";
import { writeAuditLog, getClientIp } from "../../../../lib/audit";
import { fetchHomeCurrencyRate } from "../../../../lib/fx";

export async function POST(request: Request) {
  try {
    const blocked = await rateLimit(request, DATA_RATE_LIMITS.write);
    if (blocked) return blocked;

    const ctx = await getApiContext();
    if (!ctx) {
      return NextResponse.json(
        { error: "Unauthorized or missing configuration." },
        { status: 401 }
      );
    }

    const { databases, config, workspaceId, user } = ctx;

    // Check write permission
    await requireWorkspacePermission(workspaceId, user.$id, 'write');

    const body = await request.json();
    const parsed = validateBody(AssetValuesCreateSchema, body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    const { items, recordedAt: rawRecordedAt } = parsed.data;

    const recordedAt = rawRecordedAt?.trim() || new Date().toISOString();

    // Fetch workspace to determine home currency
    const workspace = await getWorkspaceById(workspaceId);
    const homeCurrency = workspace?.currency ?? "AUD";

    // Collect the distinct currencies needed across all valid items
    const validItems = items.filter(
      (item) => item.assetName && Number.isFinite(item.value)
    );
    const distinctCurrencies = [
      ...new Set(validItems.map((item) => (item.currency ?? homeCurrency).toUpperCase()))
    ];

    // Pre-fetch ALL FX rates before any writes — fail early if any rate is unavailable
    const rateCache = new Map<string, { rate: number; source: string }>();
    for (const currency of distinctCurrencies) {
      try {
        const rate = await fetchHomeCurrencyRate(currency, homeCurrency);
        rateCache.set(currency, rate);
      } catch (error) {
        return NextResponse.json(
          {
            error:
              error instanceof Error
                ? error.message
                : `Unable to fetch FX rate for ${currency}.`
          },
          { status: 502 }
        );
      }
    }

    // All rates available — now write all documents
    let created = 0;
    for (const item of validItems) {
      const currency = (item.currency ?? homeCurrency).toUpperCase();
      const rate = rateCache.get(currency)!;
      const homeValue = item.value * rate.rate;
      await databases.createDocument(config.databaseId, "asset_values", ID.unique(), {
        workspace_id: workspaceId,
        asset_id: item.assetId ?? "",
        asset_name: item.assetName,
        asset_type: item.assetType,
        value: String(item.value),
        currency,
        original_value: String(item.value),
        original_currency: currency,
        value_aud: String(homeValue),
        fx_rate: String(rate.rate),
        fx_source: rate.source,
        recorded_at: recordedAt,
        source: item.source ?? "manual",
        notes: item.notes ?? ""
      });
      created += 1;
    }

    if (created === 0) {
      return NextResponse.json(
        { error: "No valid asset values provided." },
        { status: 400 }
      );
    }

    // Fire-and-forget audit log
    writeAuditLog(databases, config.databaseId, {
      workspace_id: workspaceId,
      user_id: user.$id,
      action: "create",
      resource_type: "asset_value",
      resource_id: workspaceId,
      summary: `Created ${created} asset value(s)`,
      metadata: { count: created, recordedAt },
      ip_address: getClientIp(request),
    });

    return NextResponse.json({ ok: true, created });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message.includes('not member')) {
        return NextResponse.json({ error: 'Access denied' }, { status: 403 });
      }
      if (error.message.includes('Insufficient permission')) {
        return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
      }
    }
    console.error('Asset values POST error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
