"use client";

import { useState } from "react";
import { apiFetch } from "../../../lib/api-fetch";

type Props = {
  app: string;
  isClaude: boolean;
  /** Where the user is sent back to. */
  place: string;
  onDevice: boolean;
  workspaceId: string;
  workspaceName: string;
  email: string;
  canWrite: boolean;
  canDelete: boolean;
  canManage: boolean;
  /** The parameters the app sent, checked again when the user allows access. */
  query: string;
  cancelUrl: string;
};

export default function AuthorizeClient({
  app, isClaude, place, onDevice, workspaceId, workspaceName, email, canWrite, canDelete, canManage, query, cancelUrl,
}: Props) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  const allow = async () => {
    setWorking(true);
    setError("");
    try {
      const response = await apiFetch("/api/oauth/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, workspaceId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      window.location.assign(body.redirectTo);
    } catch (problem) {
      setError((problem instanceof Error && problem.message) || "Could not connect. Try again.");
      setWorking(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="card auth-card">
        <div className="eyebrow">Tandemly</div>
        <h1 className="auth-title">Connect {app}?</h1>
        <p className="auth-sub">
          {app} will have access to <strong>{workspaceName}</strong> as {email}.
        </p>
        <p className="auth-sub">
          You will go back to <strong>{place}</strong>. Only allow this if you just started it from there
          {onDevice ? " yourself." : " and you trust that site."}
        </p>
        <ul className="connect-list">
          <li>See transactions, spending, accounts and asset values</li>
          {canWrite ? <li>Add and change transactions, assets, values and imports</li> : null}
          {canDelete ? <li>Delete transactions, assets, values and imports</li> : null}
          {canManage ? <li>Manage categories, close months and save cash notes</li> : null}
        </ul>
        <p className="auth-hint">
          What {app} reads is sent to {isClaude ? "Anthropic" : "the company that runs it, under its own privacy terms"}. It is asked to check with you before
          deleting anything. You can disconnect at any time in Settings.
        </p>
        <div className="connect-actions">
          <a className="ghost-btn" href={cancelUrl}>Cancel</a>
          <button className="primary-btn" type="button" onClick={allow} disabled={working}>
            {working ? "Connecting..." : "Allow"}
          </button>
        </div>
        {error ? <p className="auth-error" role="alert">{error}</p> : null}
      </div>
    </div>
  );
}
