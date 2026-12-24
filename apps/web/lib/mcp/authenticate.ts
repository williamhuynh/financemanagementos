import { Client, Users } from "node-appwrite";
import { createDatabasesClient, getServerConfig, loadWorkspaceContext } from "../api-auth";
import type { ApiContext } from "../workspace-types";
import { readAccessToken } from "./oauth";

/**
 * Turn an app's access token into the same context a signed-in request has.
 * The user, their membership and their role are checked again on every call.
 */
export async function authenticate(request: Request): Promise<ApiContext | null> {
  const token = /^Bearer ([\w-]{20,200})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const config = getServerConfig();
  if (!config) throw new Error("Server configuration missing");

  const owner = await readAccessToken({ databases: createDatabasesClient(config), config }, token);
  if (!owner) return null;
  const users = new Users(new Client().setEndpoint(config.endpoint).setProject(config.projectId).setKey(config.apiKey));
  try {
    const user = await users.get(owner.userId);
    if (!user.status) return null;
    const ctx = await loadWorkspaceContext(config, user, owner.workspaceId);
    return ctx && { ...ctx, source: { app: owner.app } };
  } catch (error) {
    const gone = (error as { code?: unknown }).code === 404;
    if (gone || (error instanceof Error && error.message.includes("not member"))) return null;
    throw error;
  }
}
