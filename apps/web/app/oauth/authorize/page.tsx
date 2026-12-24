import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getApiContext } from "../../../lib/api-auth";
import { COLLECTIONS } from "../../../lib/collection-names";
import { CLAUDE_ID, describeCallback } from "../../../lib/mcp/clients";
import { answerUrl, originOf, readAccessRequest } from "../../../lib/mcp/oauth";
import { hasPermission } from "../../../lib/workspace-permissions";
import AuthorizeClient from "./AuthorizeClient";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Where an app sends the user to ask for access. */
export default async function AuthorizePage({ searchParams }: Props) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === "string") query.set(key, value);
  }
  const ctx = await getApiContext();
  if (!ctx) redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${query}`)}`);

  const origin = originOf(await headers());
  const access = readAccessRequest(query, origin);
  if (!access) {
    return (
      <div className="auth-page">
        <div className="card auth-card">
          <div className="eyebrow">Tandemly</div>
          <h1 className="auth-title">This link is not valid</h1>
          <p className="auth-sub">Go back to the app and connect Tandemly again.</p>
        </div>
      </div>
    );
  }

  const workspace = await ctx.databases.getDocument(ctx.config.databaseId, COLLECTIONS.WORKSPACES, ctx.workspaceId);
  return (
    <AuthorizeClient
      app={access.app}
      isClaude={access.clientId === CLAUDE_ID}
      {...describeCallback(access.redirectUri)}
      workspaceId={ctx.workspaceId}
      workspaceName={String(workspace.name)}
      email={ctx.user.email}
      canWrite={hasPermission(ctx.role, "write")}
      canDelete={hasPermission(ctx.role, "delete")}
      canManage={hasPermission(ctx.role, "admin")}
      query={query.toString()}
      cancelUrl={answerUrl(access, origin, { error: "access_denied" })}
    />
  );
}
