import { createHash, randomBytes } from "node:crypto";
import { ID, Query, type Databases } from "node-appwrite";
import { COLLECTIONS } from "../collection-names";
import { isAppwriteError, listAll, type Document } from "../imports/store";
import type { ApiConfig } from "../workspace-types";

/**
 * Sign-in for the Claude connector: OAuth 2.1 with PKCE.
 *
 * Only Claude's own callback addresses are accepted, so there is one public
 * client and nothing to store when an app registers. Tokens are random, and
 * the database holds only their hashes. Deleting a connection ends access.
 */

export const MCP_PATH = "/api/mcp";
export const CLIENT_ID = "claude";
export const SCOPE = "tandemly";

const MINUTE = 60 * 1000;
const CODE_LIFE = 5 * MINUTE;
export const ACCESS_LIFE = 60 * MINUTE;
const REFRESH_LIFE = 60 * 24 * 60 * MINUTE;
/** A retry after a lost response may reuse a refresh token this soon after its first use. */
const REUSE_GRACE = MINUTE;
/** Used refresh tokens are kept this long, to notice a stolen copy. */
const USED_LIFE = 24 * 60 * MINUTE;

type Store = { databases: Databases; config: Pick<ApiConfig, "databaseId"> };
type Owner = { userId: string; workspaceId: string };

/* ── Addresses and metadata ─────────────────────────────── */

/** The address the caller used, because the tokens and metadata must match it. */
export function originOf(headers: Headers): string {
  const first = (name: string) => headers.get(name)?.split(",")[0].trim();
  const host = first("x-forwarded-host") ?? first("host") ?? "localhost:3000";
  const isLocal = /^(localhost|127\.0\.0\.1)(:|$)/.test(host);
  return `${first("x-forwarded-proto") ?? (isLocal ? "http" : "https")}://${host}`;
}

export const resourceMetadata = (origin: string) => ({
  resource: `${origin}${MCP_PATH}`,
  authorization_servers: [origin],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ["header"],
  resource_name: "Tandemly",
});

export const serverMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/api/oauth/token`,
  registration_endpoint: `${origin}/api/oauth/register`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  scopes_supported: [SCOPE, "offline_access"],
  authorization_response_iss_parameter_supported: true,
});

/** The app behind a callback address, or null when it is not one of Claude's. */
export function appFor(redirectUri: string): "Claude" | "Claude Code" | null {
  if (redirectUri === "https://claude.ai/api/mcp/auth_callback" || redirectUri === "https://claude.com/api/mcp/auth_callback") {
    return "Claude";
  }
  // Claude Code listens on the user's own computer, on a different port each time.
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/callback$/.test(redirectUri) ? "Claude Code" : null;
}

/* ── Asking for access ──────────────────────────────────── */

export type AccessRequest = { redirectUri: string; challenge: string; state: string; app: "Claude" | "Claude Code" };

/** Check the parameters Claude sends to the sign-in page. Null when anything is wrong. */
export function readAccessRequest(params: URLSearchParams, origin: string): AccessRequest | null {
  const redirectUri = params.get("redirect_uri") ?? "";
  const challenge = params.get("code_challenge") ?? "";
  const resource = params.get("resource");
  const app = appFor(redirectUri);
  const valid = app
    && params.get("client_id") === CLIENT_ID
    && params.get("response_type") === "code"
    && params.get("code_challenge_method") === "S256"
    && /^[A-Za-z0-9_-]{43}$/.test(challenge)
    && (resource === null || isOwnResource(resource, origin));
  return valid ? { redirectUri, challenge, state: params.get("state") ?? "", app } : null;
}

export const isOwnResource = (resource: string, origin: string) =>
  resource.replace(/\/$/, "") === `${origin}${MCP_PATH}`;

/** Where to send the browser once the user has decided. */
export function answerUrl({ redirectUri, state }: AccessRequest, origin: string, answer: { code: string } | { error: string }) {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(answer)) url.searchParams.set(key, value);
  if (state) url.searchParams.set("state", state);
  url.searchParams.set("iss", origin);
  return url.toString();
}

/* ── Tokens ─────────────────────────────────────────────── */

const sha256 = (value: string) => createHash("sha256").update(value);
/** Appwrite IDs hold 36 characters, which is 144 bits of the hash. */
const tokenId = (token: string) => sha256(token).digest("hex").slice(0, 36);
const after = (ms: number) => new Date(Date.now() + ms).toISOString();
const isExpired = (doc: Document) => !(Date.parse(String(doc.expires_at)) > Date.now());

async function find({ databases, config }: Store, collection: string, id: string): Promise<Document | null> {
  try {
    return (await databases.getDocument(config.databaseId, collection, id)) as Document;
  } catch (error) {
    if (isAppwriteError(error, 404)) return null;
    throw error;
  }
}

/** Returns false when it was already gone, so only one caller can use up a code. */
async function remove({ databases, config }: Store, collection: string, id: string): Promise<boolean> {
  try {
    await databases.deleteDocument(config.databaseId, collection, id);
    return true;
  } catch (error) {
    if (isAppwriteError(error, 404)) return false;
    throw error;
  }
}

async function removeTokens(store: Store, query: string[]) {
  const docs = await listAll(store.databases, store.config.databaseId, COLLECTIONS.MCP_TOKENS, query);
  await Promise.all(docs.map((doc) => remove(store, COLLECTIONS.MCP_TOKENS, doc.$id)));
}

async function addToken(
  store: Store, kind: "code" | "access" | "refresh", life: number, userId: string, data: Record<string, unknown>
) {
  const token = randomBytes(32).toString("base64url");
  await store.databases.createDocument(store.config.databaseId, COLLECTIONS.MCP_TOKENS, tokenId(token), {
    user_id: userId, kind, expires_at: after(life), ...data,
  });
  return token;
}

/** Record the user's approval as a code that Claude can swap for tokens once. */
export async function createCode(store: Store, { userId, workspaceId }: Owner, { redirectUri, challenge, app }: AccessRequest) {
  await removeTokens(store, [Query.equal("user_id", userId), Query.lessThanEqual("expires_at", after(0))]);
  return addToken(store, "code", CODE_LIFE, userId, {
    details: JSON.stringify({ workspaceId, redirectUri, challenge, app }),
  });
}

export type Tokens = { access_token: string; refresh_token: string; token_type: "Bearer"; expires_in: number; scope: string };

async function issueTokens(store: Store, userId: string, connectionId: string): Promise<Tokens> {
  const data = { connection_id: connectionId };
  const [access_token, refresh_token] = await Promise.all([
    addToken(store, "access", ACCESS_LIFE, userId, data),
    addToken(store, "refresh", REFRESH_LIFE, userId, data),
  ]);
  return { access_token, refresh_token, token_type: "Bearer", expires_in: ACCESS_LIFE / 1000, scope: SCOPE };
}

/** Swap a code for tokens. Null when the code is unknown, used, expired or not this caller's. */
export async function exchangeCode(store: Store, code: string, redirectUri: string, verifier: string): Promise<Tokens | null> {
  const doc = await find(store, COLLECTIONS.MCP_TOKENS, tokenId(code));
  if (doc?.kind !== "code") return null;
  if (!(await remove(store, COLLECTIONS.MCP_TOKENS, doc.$id)) || isExpired(doc)) return null;
  const saved = JSON.parse(String(doc.details)) as { workspaceId: string; redirectUri: string; challenge: string; app: string };
  if (saved.redirectUri !== redirectUri || sha256(verifier).digest("base64url") !== saved.challenge) return null;

  const userId = String(doc.user_id);
  const connection = await store.databases.createDocument(store.config.databaseId, COLLECTIONS.MCP_CONNECTIONS, ID.unique(), {
    workspace_id: saved.workspaceId, user_id: userId, app: saved.app, last_used_at: after(0),
  });
  return issueTokens(store, userId, connection.$id);
}

/** Swap a refresh token for new tokens. A token used twice may be stolen, so that ends the connection. */
export async function refreshTokens(store: Store, token: string): Promise<Tokens | null> {
  const doc = await find(store, COLLECTIONS.MCP_TOKENS, tokenId(token));
  if (doc?.kind !== "refresh" || isExpired(doc)) return null;
  const connectionId = String(doc.connection_id);
  const userId = String(doc.user_id);
  if (doc.used_at && Date.now() - Date.parse(String(doc.used_at)) > REUSE_GRACE) {
    await removeConnection(store, userId, connectionId);
    return null;
  }
  if (!(await find(store, COLLECTIONS.MCP_CONNECTIONS, connectionId))) return null;

  const { databases, config } = store;
  if (!doc.used_at) {
    await databases.updateDocument(config.databaseId, COLLECTIONS.MCP_TOKENS, doc.$id, {
      used_at: after(0), expires_at: after(USED_LIFE),
    });
  }
  await databases.updateDocument(config.databaseId, COLLECTIONS.MCP_CONNECTIONS, connectionId, { last_used_at: after(0) });
  await removeTokens(store, [Query.equal("user_id", userId), Query.lessThanEqual("expires_at", after(0))]);
  return issueTokens(store, userId, connectionId);
}

/** Who an access token belongs to. Null when it is unknown, expired or disconnected. */
export async function readAccessToken(store: Store, token: string): Promise<Owner | null> {
  const doc = await find(store, COLLECTIONS.MCP_TOKENS, tokenId(token));
  if (doc?.kind !== "access" || isExpired(doc)) return null;
  const connection = await find(store, COLLECTIONS.MCP_CONNECTIONS, String(doc.connection_id));
  return connection && { userId: String(connection.user_id), workspaceId: String(connection.workspace_id) };
}

/* ── Connections ────────────────────────────────────────── */

export type Connection = { id: string; app: string; connectedAt: string; lastUsedAt: string };

const listConnectionDocs = ({ databases, config }: Store, userId: string) =>
  listAll(databases, config.databaseId, COLLECTIONS.MCP_CONNECTIONS, [
    Query.equal("user_id", userId), Query.orderDesc("$createdAt"),
  ]);

/** The user's own connections to one workspace. */
export async function listConnections(store: Store, { userId, workspaceId }: Owner): Promise<Connection[]> {
  return (await listConnectionDocs(store, userId))
    .filter((doc) => doc.workspace_id === workspaceId)
    .map((doc) => ({ id: doc.$id, app: String(doc.app), connectedAt: doc.$createdAt, lastUsedAt: String(doc.last_used_at) }));
}

/** End one of the user's connections. False when they have no such connection. */
export async function removeConnection(store: Store, userId: string, id: string): Promise<boolean> {
  const connection = await find(store, COLLECTIONS.MCP_CONNECTIONS, id);
  if (connection?.user_id !== userId) return false;
  // First, because access ends as soon as this is gone.
  await remove(store, COLLECTIONS.MCP_CONNECTIONS, id);
  await removeTokens(store, [Query.equal("user_id", userId), Query.equal("connection_id", id)]);
  return true;
}

/** End every connection a user has, for a new password or a deleted account. */
export async function removeUserConnections(databases: Databases, databaseId: string, userId: string) {
  const store = { databases, config: { databaseId } };
  const connections = await listConnectionDocs(store, userId);
  await Promise.all(connections.map((doc) => remove(store, COLLECTIONS.MCP_CONNECTIONS, doc.$id)));
  await removeTokens(store, [Query.equal("user_id", userId)]);
}
