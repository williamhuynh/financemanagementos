"use client";

import { useEffect, useState } from "react";
import { Card } from "@tandemly/ui";
import { apiFetch } from "../../../lib/api-fetch";
import { formatDate } from "../../../lib/format-date";
import { SHARED_ID } from "../../../lib/mcp/shared-id";
import type { Connection } from "../../../lib/mcp/oauth";

/** Shows how to connect an AI app, and what is connected now. */
export default function ConnectedApps({ connectorUrl }: { connectorUrl: string }) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    apiFetch("/api/mcp/connections")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setConnections((await response.json()).connections);
      })
      .catch(() => setError("Connected apps could not be loaded. Reload the page."));
  }, []);

  const disconnect = async (id: string) => {
    setError("");
    try {
      const response = await apiFetch(`/api/mcp/connections?id=${id}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error();
      setConnections((current) => current.filter((connection) => connection.id !== id));
    } catch {
      setError("Could not disconnect. Try again.");
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(connectorUrl);
      setCopied(true);
    } catch {
      setError("Could not copy. Select the address and copy it.");
    }
  };

  return (
    <Card title="Connected apps">
      <div className="list-row">
        <div>
          <div className="row-title">Connect an AI app</div>
          <div className="row-sub">In Claude, Muse or another app that supports MCP, add a custom connector with this address:</div>
          <div className="row-sub connect-url">{connectorUrl}</div>
          <div className="row-sub">
            If it asks for a client ID, enter <span className="connect-url">{SHARED_ID}</span>. Leave any client secret empty.
          </div>
        </div>
        <button className="ghost-btn" type="button" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </div>
      {connections.map((connection) => (
        <div className="list-row" key={connection.id}>
          <div>
            <div className="row-title">{connection.app}</div>
            <div className="row-sub">
              Connected {formatDate(connection.connectedAt)}, last used {formatDate(connection.lastUsedAt)}
            </div>
          </div>
          <button className="ghost-btn danger-btn" type="button" onClick={() => disconnect(connection.id)}>
            Disconnect
          </button>
        </div>
      ))}
      {connections.length ? <div className="row-sub">Disconnecting an app ends its access straight away.</div> : null}
      {error ? <div className="row-sub" role="alert">{error}</div> : null}
    </Card>
  );
}
