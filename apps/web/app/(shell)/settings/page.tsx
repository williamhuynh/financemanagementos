import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, SectionHead } from "@tandemly/ui";
import { getApiContext } from "../../../lib/api-auth";
import { MCP_PATH, originOf } from "../../../lib/mcp/oauth";
import ConnectedApps from "./ConnectedApps";
import MembersSection from "./MembersSection";

export default async function SettingsPage() {
  const ctx = await getApiContext();

  if (!ctx) {
    redirect("/login");
  }

  return (
    <>
      <SectionHead
        title="Workspace"
      />
      <MembersSection
        workspaceId={ctx.workspaceId}
        currentUserId={ctx.user.$id}
        userRole={ctx.role}
      />
      <ConnectedApps connectorUrl={`${originOf(await headers())}${MCP_PATH}`} />
      <Card title="Plan & Billing">
        <div className="list-row">
          <div>
            <div className="row-title">Subscription</div>
            <div className="row-sub">View your plan, usage, and billing</div>
          </div>
          <Link className="ghost-btn" href="/settings/billing">
            Manage
          </Link>
        </div>
      </Card>
      <Card title="System">
        <div className="list-row">
          <div>
            <div className="row-title">Health</div>
            <div className="row-sub">Connectivity and service checks</div>
          </div>
          <Link className="ghost-btn" href="/health">
            View
          </Link>
        </div>
      </Card>
    </>
  );
}
