import { redirect } from "next/navigation";
import { Card, SectionHead } from "@tandemly/ui";
import ImportHubClient from "./ImportHubClient";
import { getWorkspaceOwnerOptions } from "../../../lib/data";
import { getApiContext } from "../../../lib/api-auth";

export default async function ImportHubPage() {
  const context = await getApiContext();
  if (!context) {
    redirect("/login");
  }

  const ownerOptions = await getWorkspaceOwnerOptions(context.workspaceId);

  return (
    <>
      <SectionHead
        title="Catch Up"
      />
      <div className="import-grid">
        <Card title="Bank Exports and Balances">
          <ImportHubClient ownerOptions={ownerOptions} />
        </Card>
        <Card title="How It Works">
          <ol className="steps">
            <li>Export each account from your bank, any date range</li>
            <li>Screenshot the balances of your super, loans and investments</li>
            <li>Drop everything in at once</li>
            <li>Answer anything the app is unsure about</li>
            <li>Check what is new and save</li>
          </ol>
        </Card>
      </div>
    </>
  );
}
