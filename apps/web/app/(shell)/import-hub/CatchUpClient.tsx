"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../../../lib/api-fetch";
import type { Review } from "../../../lib/imports/review";
import type { ColumnMapping } from "../../../lib/imports/types";
import CatchUpFile, { type FileChange } from "./CatchUpFile";

type ReviewData = Review & { accounts: string[]; categories: string[] };
type Upload = { key: number; file: File; status: "waiting" | "reading" | "error"; error?: string };
type Saved = { draftId: string; count: number; undone: boolean };

const PARALLEL_UPLOADS = 3;
const JSON_HEADERS = { "Content-Type": "application/json" };

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(url, { cache: "no-store", ...init });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload?.error ?? "Something went wrong. Try again.");
  return payload as T;
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong. Try again.";
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export default function CatchUpClient({ ownerOptions }: { ownerOptions: string[] }) {
  const [data, setData] = useState<ReviewData | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [busy, setBusy] = useState<"saving" | "undoing" | "updating" | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Saved | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const draftId = useRef<string | null>(null);
  const starting = useRef<Promise<string> | null>(null);
  const nextKey = useRef(0);
  const latestLoad = useRef(0);
  /** Dropped files by draft file ID, so columns can be corrected without dropping again. */
  const originals = useRef(new Map<string, File>());

  const load = useCallback(async () => {
    if (!draftId.current) return;
    const turn = ++latestLoad.current;
    const review = await request<ReviewData>(`/api/import-drafts/${draftId.current}`);
    // A slower, older response must not replace a newer one.
    if (turn === latestLoad.current) setData(review);
  }, []);

  useEffect(() => {
    request<{ draft: { id: string } | null }>("/api/import-drafts")
      .then(({ draft }) => {
        if (!draft || draftId.current) return undefined;
        draftId.current = draft.id;
        return load();
      })
      .catch((reason) => setError(messageOf(reason)));
  }, [load]);

  const ensureDraft = () => {
    if (draftId.current) return Promise.resolve(draftId.current);
    starting.current ??= request<{ draft: { id: string } }>("/api/import-drafts", {
      method: "POST", headers: JSON_HEADERS, body: "{}",
    }).then(({ draft }) => (draftId.current = draft.id)).finally(() => { starting.current = null; });
    return starting.current;
  };

  const sendFile = async (file: File, fields: Record<string, string> = {}) => {
    const id = await ensureDraft();
    const form = new FormData();
    form.append("file", file);
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    const created = await request<{ id: string }>(`/api/import-drafts/${id}/files`, { method: "POST", body: form });
    originals.current.set(created.id, file);
  };

  const readFiles = async (items: Upload[]) => {
    const queue = [...items];
    const patch = (key: number, change: Partial<Upload>) =>
      setUploads((all) => all.map((item) => (item.key === key ? { ...item, ...change } : item)));
    const work = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const { key, file } = item;
        patch(key, { status: "reading", error: undefined });
        try {
          await sendFile(file);
          await load();
          setUploads((all) => all.filter((other) => other.key !== key));
        } catch (reason) {
          patch(key, { status: "error", error: messageOf(reason) });
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, work));
  };

  const addFiles = (files: File[]) => {
    if (files.length === 0) return;
    setSaved(null);
    setError("");
    const items = files.map((file): Upload => ({ key: nextKey.current++, file, status: "waiting" }));
    setUploads((all) => [...all, ...items]);
    void readFiles(items);
  };

  /** Run one change at a time, then show the server's view of the result. */
  const change = async (action: () => Promise<unknown>) => {
    setBusy("updating");
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(messageOf(reason));
    }
    await load().catch((reason) => setError(messageOf(reason)));
    setBusy(null);
  };

  const updateFile = (fileId: string, body: FileChange) => change(() =>
    request(`/api/import-drafts/${draftId.current}`, {
      method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ fileId, ...body }),
    }));

  const removeFile = (fileId: string) => change(() =>
    request(`/api/import-drafts/${draftId.current}?file=${fileId}`, { method: "DELETE" }));

  const fixColumns = (fileId: string, columns: ColumnMapping["columns"]) => change(async () => {
    const file = originals.current.get(fileId);
    if (!file) throw new Error("Remove this file and add it again to change its columns.");
    await sendFile(file, { columns: JSON.stringify(columns), replace: fileId });
  });

  const reset = () => {
    latestLoad.current += 1;
    draftId.current = null;
    originals.current.clear();
    setData(null);
    setUploads([]);
  };

  const discard = async () => {
    if (!window.confirm("Discard these files? Nothing has been saved yet.")) return;
    setBusy("updating");
    setError("");
    try {
      await request(`/api/import-drafts/${draftId.current}`, { method: "DELETE" });
      reset();
    } catch (reason) {
      setError(messageOf(reason));
    }
    setBusy(null);
  };

  /** Long jobs answer `done: false` before the server's time limit; keep going. */
  const runUntilDone = async (url: string, body: unknown) => {
    let done = false;
    while (!done) {
      ({ done } = await request<{ done: boolean }>(url, {
        method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body),
      }));
    }
  };

  const save = async () => {
    const id = draftId.current;
    if (!data || !id) return;
    setBusy("saving");
    setError("");
    try {
      await runUntilDone(`/api/import-drafts/${id}/commit`, { approval: data.approval });
      reset();
      setSaved({ draftId: id, count: data.saveCount, undone: false });
    } catch (reason) {
      await load().catch(() => {});
      setError(messageOf(reason));
    }
    setBusy(null);
  };

  const undo = async () => {
    if (!saved) return;
    setBusy("undoing");
    setError("");
    try {
      await runUntilDone(`/api/import-drafts/${saved.draftId}/undo`, {});
      setSaved({ ...saved, undone: true });
    } catch (reason) {
      setError(messageOf(reason));
    }
    setBusy(null);
  };

  const files = data?.files ?? [];
  const reading = uploads.some((item) => item.status !== "error");
  const questionCount = files.filter((file) => file.questions.length > 0).length;
  const isResuming = data?.draft.status === "committing";
  // Files that need an answer come first.
  const ordered = [...files].sort((a, b) => Number(b.questions.length > 0) - Number(a.questions.length > 0));

  return (
    <div className="import-flow catch-up">
      {!isResuming ? (
        <label
          className={`upload-area upload-input catch-up-drop${isDragActive ? " drag-active" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragActive(true);
          }}
          onDragLeave={() => setIsDragActive(false)}
          onDrop={(event) => {
            event.preventDefault();
            setIsDragActive(false);
            addFiles(Array.from(event.dataTransfer.files));
          }}
        >
          <input
            type="file"
            multiple
            accept=".csv,.xlsx,.pdf"
            aria-label="Add bank exports"
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <span className="upload-icon">+</span>
          <span className="row-title">{files.length ? "Add more files" : "Drop all your bank exports here"}</span>
          <span className="row-sub">CSV, Excel or PDF. Overlapping dates are fine.</span>
        </label>
      ) : null}

      {uploads.length > 0 ? (
        <ul className="catch-up-uploads" aria-label="Files being read">
          {uploads.map((item) => (
            <li key={item.key}>
              <span className="catch-up-name">{item.file.name}</span>
              {item.status === "error" ? (
                <>
                  <span className="catch-up-warning">{item.error}</span>
                  <button className="ghost-btn" type="button" onClick={() => void readFiles([item])}>Try again</button>
                  <button
                    className="ghost-btn"
                    type="button"
                    onClick={() => setUploads((all) => all.filter((other) => other.key !== item.key))}
                  >
                    Dismiss
                  </button>
                </>
              ) : (
                <span className="row-sub">{item.status === "reading" ? "Reading..." : "Waiting..."}</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {ordered.map((file) => (
        <CatchUpFile
          key={file.id}
          file={file}
          accounts={data?.accounts ?? []}
          categories={data?.categories ?? []}
          ownerOptions={ownerOptions}
          disabled={busy !== null || isResuming}
          canFixColumns={originals.current.has(file.id)}
          onChange={(body) => void updateFile(file.id, body)}
          onRemove={() => void removeFile(file.id)}
          onFixColumns={(columns) => void fixColumns(file.id, columns)}
        />
      ))}

      {error ? <div className="catch-up-warning" role="alert">{error}</div> : null}

      {data && files.length > 0 ? (
        <div className="catch-up-save">
          <button
            className="primary-btn"
            type="button"
            disabled={busy !== null || reading || questionCount > 0 || (data.saveCount === 0 && !isResuming)}
            onClick={() => void save()}
          >
            {busy === "saving" ? "Saving..."
              : isResuming ? "Finish saving"
              : data.saveCount === 0 && questionCount === 0 ? "Nothing new to save"
              : `Save ${plural(data.saveCount, "transaction")}`}
          </button>
          {!isResuming ? (
            <button className="ghost-btn" type="button" disabled={busy !== null || reading} onClick={() => void discard()}>
              Discard
            </button>
          ) : null}
          <span className="row-sub" role="status">
            {reading ? "Still reading files."
              : questionCount > 0 ? `${plural(questionCount, "file")} ${questionCount === 1 ? "needs" : "need"} an answer first.`
              : isResuming ? "This import was interrupted. Nothing will be saved twice."
              : ""}
          </span>
        </div>
      ) : null}

      {saved ? (
        <div className="catch-up-done" role="status">
          <span>
            {saved.undone
              ? `Removed ${plural(saved.count, "transaction")}.`
              : `Saved ${plural(saved.count, "transaction")}.`}
          </span>
          {!saved.undone ? (
            <>
              <a className="ghost-btn" href="/review">Review</a>
              <button className="ghost-btn" type="button" disabled={busy !== null} onClick={() => void undo()}>
                {busy === "undoing" ? "Undoing..." : "Undo"}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
