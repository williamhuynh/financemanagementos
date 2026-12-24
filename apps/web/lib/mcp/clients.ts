import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { SHARED_ID } from "./shared-id";

/**
 * Apps that may ask to connect. Any app can register, and nothing is saved when
 * it does: its client ID carries its name and callback addresses, signed so they
 * cannot be changed. Registering gives no access. Only the user's approval does.
 */

/** Claude's fixed ID, from when it was the only app. Its connections still use it. */
export const CLAUDE_ID = "claude";

const NAME_LENGTH = 40;
const MAX_REGISTRATION = 2000;

export type McpClient = { id: string; name: string; redirectUris: string[] };

/* ── Callback addresses ─────────────────────────────────── */

const isLoopback = (url: URL) => url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

/** Schemes a browser runs or handles itself, so they can never be an app's own. */
const UNSAFE_SCHEMES = new Set([
  "http:", "javascript:", "vbscript:", "data:", "blob:", "file:", "filesystem:", "about:",
  "view-source:", "ftp:", "ws:", "wss:", "intent:", "chrome:", "resource:",
]);

/** Accepts https, this computer, and an installed app's own scheme (`cursor://`). */
export function isSafeCallback(uri: string): boolean {
  if (uri.length > 400 || !/^[a-z][a-z0-9+.-]*:\/\/[\x21-\x7e]+$/i.test(uri) || /[#\\]/.test(uri)) return false;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  return url.protocol === "https:" || isLoopback(url) || !UNSAFE_SCHEMES.has(url.protocol);
}

/** Where the user is sent back to, in words. The app's name is only its own claim; this is not. */
export function describeCallback(uri: string): { place: string; onDevice: boolean } {
  const url = new URL(uri);
  if (url.protocol === "https:") return { place: url.host, onDevice: false };
  return { place: isLoopback(url) ? "this computer" : `the ${url.protocol.slice(0, -1)} app on this device`, onDevice: true };
}

function nameFromCallback(uri: string): string {
  const url = new URL(uri);
  if (isLoopback(url)) return "An app on this computer";
  return (url.protocol === "https:" ? url.host : url.protocol.slice(0, -1)).slice(-NAME_LENGTH);
}

const isClaudeWeb = (uri: string) =>
  uri === "https://claude.ai/api/mcp/auth_callback" || uri === "https://claude.com/api/mcp/auth_callback";
// Claude Code listens on the user's own computer, on a different port each time.
const isClaudeCode = (uri: string) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/callback$/.test(uri);

/** An app on this computer may use a different port each time. Everything else must match exactly. */
function matches(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  const [a, b] = [new URL(registered), new URL(asked)];
  if (!isLoopback(a) || !isLoopback(b)) return false;
  a.port = b.port = "";
  return a.href === b.href;
}

/* ── Registering ────────────────────────────────────────── */

function sign(body: string): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set");
  return createHmac("sha256", secret).update(`mcp-client:${body}`).digest();
}

/** Drops invisible and direction-changing characters, which could disguise a name. */
const cleanName = (name: string) =>
  Array.from(name.replace(/[\p{C}\p{Z}\s]+/gu, " ").trim()).slice(0, NAME_LENGTH).join("").slice(0, NAME_LENGTH).trim();

/** Null when a callback address is not acceptable. */
export function registerClient(name: string, redirectUris: string[]): McpClient | null {
  if (!redirectUris.length || !redirectUris.every(isSafeCallback)) return null;
  if (redirectUris.every(isClaudeWeb)) return { id: CLAUDE_ID, name: "Claude", redirectUris };
  const shownName = cleanName(name) || "An app";
  const body = Buffer.from(JSON.stringify([shownName, redirectUris])).toString("base64url");
  if (body.length > MAX_REGISTRATION) return null;
  return { id: `${body}.${sign(body).toString("base64url")}`, name: shownName, redirectUris };
}

/** The app behind a client ID, or null when we did not issue it. */
function readClient(id: string): { name: string; redirectUris: string[] } | null {
  const [body, signature, extra] = id.split(".");
  if (!body || !signature || extra !== undefined || body.length > MAX_REGISTRATION) return null;
  const given = Buffer.from(signature, "base64url");
  const expected = sign(body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const [name, redirectUris] = JSON.parse(Buffer.from(body, "base64url").toString()) as [string, string[]];
  return { name, redirectUris };
}

export const isKnownClient = (id: string) => id === CLAUDE_ID || id === SHARED_ID || readClient(id) !== null;

/** The name to show for a client using this callback, or null when it may not use it. */
export function appFor(clientId: string, redirectUri: string): string | null {
  if (clientId === CLAUDE_ID) return isClaudeWeb(redirectUri) ? "Claude" : isClaudeCode(redirectUri) ? "Claude Code" : null;
  if (!isSafeCallback(redirectUri)) return null;
  if (clientId === SHARED_ID) return nameFromCallback(redirectUri);
  const client = readClient(clientId);
  if (!client) return null;
  return client.redirectUris.some((uri) => matches(uri, redirectUri)) ? client.name : null;
}

/** Short form kept with a token, so only the app it was issued to can use it. */
export const clientKey = (id: string) =>
  id === CLAUDE_ID ? CLAUDE_ID : createHash("sha256").update(id).digest("base64url");
