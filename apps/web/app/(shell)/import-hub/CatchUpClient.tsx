"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../../../lib/api-fetch";
import type { Review } from "../../../lib/imports/review";
import type { BalanceChange } from "../../../lib/imports/balances";
import type { Missing } from "../../../lib/imports/missing";
import { PROGRESS_TYPE, readProgress, type ImportProgress, type Report } from "../../../lib/imports/progress";
import { applyRowEdits, approvedContent, mergeRowChanges, type RowEdit } from "../../../lib/imports/row-edits";
import { isImageFile, shrinkImage } from "../../../lib/imports/shrink-image";
import type { ColumnMapping } from "../../../lib/imports/types";
import CatchUpFile, { type FileChange } from "./CatchUpFile";
import CatchUpProgress from "./CatchUpProgress";
import CatchUpMissing from "./CatchUpMissing";
import CatchUpScreenshot from "./CatchUpScreenshot";

type ReviewData = Review & { accounts: string[]; categories: string[] };
type Upload = { key: number; file: File; status: "waiting" | "reading" | "error"; error?: string; progress?: ImportProgress };
type Saved = { draftId: string; what: string; hasTransactions: boolean; undone: boolean };

const PARALLEL_UPLOADS = 3;
const JSON_HEADERS = { "Content-Type": "application/json" };

/** The server understood the request and said no, so sending it again cannot help. */
class Refused extends Error {}
const REFUSED = [400, 404, 409];

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(url, { cache: "no-store", ...init });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new (REFUSED.includes(response.status) ? Refused : Error)(payload?.error ?? "Something went wrong. Try again.");
  }
  return payload as T;
}

/** The server gives up at 60 seconds, so silence past this means the connection is gone. */
const PROGRESS_TIMEOUT_MS = 90_000;

/** As request, for slow work: calls `report` as it goes. */
async function requestWithProgress<T>(url: string, init: RequestInit, report: Report): Promise<T> {
  try {
    const response = await apiFetch(url, {
      cache: "no-store", ...init, signal: AbortSignal.timeout(PROGRESS_TIMEOUT_MS),
      headers: { ...init.headers, Accept: PROGRESS_TYPE },
    });
    const streamed = response.headers.get("content-type")?.includes(PROGRESS_TYPE);
    const { status, body } = streamed
      ? await readProgress(response, report)
      : { status: response.status, body: await response.json().catch(() => null) };
    if (status >= 400) throw new Error((body as { error?: string } | null)?.error ?? "Something went wrong. Try again.");
    return body as T;
  } catch (error) {
    // The browser's own wording for these means nothing to a person.
    if (error instanceof TypeError) throw new Error("The connection dropped. Try again, nothing will be added twice.");
    if (error instanceof DOMException) throw new Error("This took too long. Try again, nothing will be added twice.");
    throw error;
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong. Try again.";
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const describe = ({ saveCount, balanceCount }: Pick<Review, "saveCount" | "balanceCount">) =>
  [saveCount || !balanceCount ? plural(saveCount, "transaction") : "", balanceCount ? plural(balanceCount, "balance") : ""]
    .filter(Boolean).join(" and ");
/** Today where the user is, as YYYY-MM-DD. */
const localToday = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

export default function CatchUpClient({ ownerOptions }: { ownerOptions: string[] }) {
  const [data, setData] = useState<ReviewData | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [busy, setBusy] = useState<"saving" | "undoing" | "updating" | null>(null);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState<Missing | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [saving, setSaving] = useState<ImportProgress>({ step: "saving" });
  const [isDragActive, setIsDragActive] = useState(false);
  const draftId = useRef<string | null>(null);
  const starting = useRef<Promise<string> | null>(null);
  const nextKey = useRef(0);
  const latestLoad = useRef(0);
  /** Row choices already on screen that the last loaded review does not include, oldest first. */
  const edits = useRef<(RowEdit & { sent: boolean })[]>([]);
  const sending = useRef<Promise<void> | null>(null);
  /** Dropped files by draft file ID, so columns can be corrected without dropping again. */
  const originals = useRef(new Map<string, File>());
  /** Screenshots by draft file ID, shown from this browser because they are never stored. */
  const [previews, setPreviews] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!draftId.current) return;
    const turn = ++latestLoad.current;
    const included = new Set(edits.current.filter((edit) => edit.sent));
    const review = await request<ReviewData>(`/api/import-drafts/${draftId.current}`);
    // A slower, older response must not replace a newer one.
    if (turn !== latestLoad.current) return;
    edits.current = edits.current.filter((edit) => !included.has(edit));
    const current = applyRowEdits(review, edits.current);
    setData(current);
    return current;
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (edits.current.some((edit) => !edit.sent)) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const loadMissing = useCallback(() => {
    // Only a reminder, so a failure here should not get in the way.
    request<Missing>("/api/import-drafts/missing").then(setMissing).catch(() => setMissing(null));
  }, []);
  useEffect(loadMissing, [loadMissing]);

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

  const sendFile = async (original: File, fields: Record<string, string> = {}, report: Report = () => {}) => {
    const file = isImageFile(original) ? await shrinkImage(original) : original;
    const id = await ensureDraft();
    const form = new FormData();
    form.append("file", file);
    form.append("today", localToday());
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    const created = await requestWithProgress<{ id: string }>(`/api/import-drafts/${id}/files`, { method: "POST", body: form }, report);
    if (isImageFile(file)) setPreviews((all) => ({ ...all, [created.id]: URL.createObjectURL(file) }));
    else originals.current.set(created.id, file);
  };

  const readFiles = async (items: Upload[]) => {
    const queue = [...items];
    const patch = (key: number, change: Partial<Upload>) =>
      setUploads((all) => all.map((item) => (item.key === key ? { ...item, ...change } : item)));
    const work = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const { key, file } = item;
        patch(key, { status: "reading", error: undefined, progress: { step: "sending" } });
        try {
          await sendFile(file, {}, (progress) => patch(key, { progress }));
          patch(key, { progress: { step: "checking" } });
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

  /**
   * Send row choices one request at a time, because the server rewrites the whole
   * file for each. Choices made during a request go together in the next one.
   */
  const sendEdits = () => {
    const work = async () => {
      for (let next = edits.current.find((edit) => !edit.sent); next; next = edits.current.find((edit) => !edit.sent)) {
        const { fileId } = next;
        const batch = edits.current.filter((edit) => !edit.sent && edit.fileId === fileId);
        try {
          await request(`/api/import-drafts/${draftId.current}`, {
            method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ fileId, rows: mergeRowChanges(batch) }),
          });
        } catch (reason) {
          if (!(reason instanceof Refused)) {
            throw new Error("Your last changes are not saved yet. They will be sent again with your next change, or when you save.");
          }
          // The next review loaded replaces these on screen, and saving waits for one.
          batch.forEach((edit) => { edit.sent = true; });
          await load().catch(() => {});
          throw reason;
        }
        batch.forEach((edit) => { edit.sent = true; });
      }
    };
    sending.current ??= work().finally(() => { sending.current = null; });
    return sending.current;
  };

  /** Show a row choice straight away and save it in the background. */
  const editRows = (fileId: string, rows: RowEdit["rows"]) => {
    const edit = { fileId, rows, sent: false };
    edits.current.push(edit);
    setData((current) => current && applyRowEdits(current, [edit]));
    setError("");
    sendEdits().catch((reason) => setError(messageOf(reason)));
  };

  /** Run one change at a time, then show the server's view of the result. */
  const change = async (action: () => Promise<unknown>) => {
    setBusy("updating");
    setError("");
    try {
      await sendEdits();
      await action();
    } catch (reason) {
      setError(messageOf(reason));
    }
    await load().catch((reason) => setError(messageOf(reason)));
    setBusy(null);
  };

  const updateFile = (fileId: string, body: FileChange | { balances: BalanceChange[] }) => change(() =>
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
    edits.current = [];
    draftId.current = null;
    originals.current.clear();
    Object.values(previews).forEach((url) => URL.revokeObjectURL(url));
    setPreviews({});
    setData(null);
    setUploads([]);
  };

  const discard = async () => {
    if (!window.confirm("Discard these files? Nothing has been saved yet.")) return;
    setBusy("updating");
    setError("");
    try {
      // Unsent choices no longer matter, but a request on its way must finish first.
      edits.current.forEach((edit) => { edit.sent = true; });
      await sending.current?.catch(() => {});
      await request(`/api/import-drafts/${draftId.current}`, { method: "DELETE" });
      reset();
    } catch (reason) {
      setError(messageOf(reason));
    }
    setBusy(null);
  };

  /** Long jobs answer `done: false` before the server's time limit; keep going. */
  const runUntilDone = async (url: string, body: unknown, report: Report = () => {}) => {
    let done = false;
    while (!done) {
      ({ done } = await requestWithProgress<{ done: boolean }>(url, {
        method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body),
      }, report));
    }
  };

  const save = async () => {
    const id = draftId.current;
    if (!data || !id) return;
    setBusy("saving");
    setSaving({ step: "saving", total: data.saveCount });
    setError("");
    try {
      await sendEdits();
      let { approval } = data;
      if (edits.current.length > 0) {
        // The approval is for the review before these choices, so get one for what is on screen.
        const latest = await load();
        if (!latest || approvedContent(latest) !== approvedContent(data)) {
          throw new Error("Something changed since you reviewed this. Check it again.");
        }
        approval = latest.approval;
      }
      await runUntilDone(`/api/import-drafts/${id}/commit`, { approval }, setSaving);
      reset();
      setSaved({ draftId: id, what: describe(data), hasTransactions: data.saveCount > 0, undone: false });
      loadMissing();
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
      loadMissing();
    } catch (reason) {
      setError(messageOf(reason));
    }
    setBusy(null);
  };

  const files = data?.files ?? [];
  const reading = uploads.some((item) => item.status !== "error");
  const screenshots = data?.screenshots ?? [];
  const nothingNew = !data || data.saveCount + data.balanceCount === 0;
  const covered = {
    accounts: new Set(files.map((file) => file.account)),
    assets: new Set(screenshots.flatMap((shot) => shot.balances.map((balance) => balance.assetId))),
  };
  const questionCount = [...files, ...screenshots].filter((file) => file.questions.length > 0).length;
  const isResuming = data?.draft.status === "committing";
  // Files that need an answer come first.
  const questionsFirst = <T extends { questions: unknown[] }>(items: T[]) =>
    [...items].sort((a, b) => Number(b.questions.length > 0) - Number(a.questions.length > 0));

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
            // No `accept`: some phones label CSV files differently and grey them out.
            aria-label="Add bank exports and screenshots"
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <span className="upload-icon">+</span>
          <span className="row-title">{files.length + screenshots.length ? "Add more files" : "Drop bank exports and screenshots here"}</span>
          <span className="row-sub">CSV, Excel or PDF for transactions. Screenshots for asset balances.</span>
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
                item.status === "reading"
                  ? <CatchUpProgress progress={item.progress} />
                  : <span className="row-sub">Waiting for the other files</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {questionsFirst(files).map((file) => (
        <CatchUpFile
          key={file.id}
          file={file}
          accounts={data?.accounts ?? []}
          categories={data?.categories ?? []}
          ownerOptions={ownerOptions}
          disabled={busy !== null || isResuming}
          canFixColumns={originals.current.has(file.id)}
          onChange={({ rows, ...body }) => (rows ? editRows(file.id, rows) : void updateFile(file.id, body))}
          onRemove={() => void removeFile(file.id)}
          onFixColumns={(columns) => void fixColumns(file.id, columns)}
        />
      ))}

      {questionsFirst(screenshots).map((shot) => (
        <CatchUpScreenshot
          key={shot.id}
          shot={shot}
          assets={data?.assets ?? []}
          imageUrl={previews[shot.id]}
          disabled={busy !== null || isResuming}
          onChange={(balances) => void updateFile(shot.id, { balances })}
          onRemove={() => void removeFile(shot.id)}
        />
      ))}

      {error ? <div className="catch-up-warning" role="alert">{error}</div> : null}

      {data && files.length + screenshots.length > 0 ? (
        <div className="catch-up-save">
          <button
            className="primary-btn"
            type="button"
            disabled={busy !== null || reading || questionCount > 0 || (nothingNew && !isResuming)}
            onClick={() => void save()}
          >
            {busy === "saving" ? "Saving..."
              : isResuming ? "Finish saving"
              : nothingNew && questionCount === 0 ? "Nothing new to save"
              : `Save ${describe(data)}`}
          </button>
          {!isResuming ? (
            <button className="ghost-btn" type="button" disabled={busy !== null || reading} onClick={() => void discard()}>
              Discard
            </button>
          ) : null}
          {busy === "saving" ? <CatchUpProgress progress={saving} /> : null}
          <span className="row-sub" role="status">
            {busy === "saving" ? "Keep this page open until it finishes."
              : busy === "updating" ? "Updating..."
              : reading ? "Still reading files."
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
              ? `Removed ${saved.what}.`
              : `Saved ${saved.what}.`}
          </span>
          {!saved.undone ? (
            <>
              <a className="ghost-btn" href={saved.hasTransactions ? "/review" : "/assets"}>
                {saved.hasTransactions ? "Review" : "See assets"}
              </a>
              <button className="ghost-btn" type="button" disabled={busy !== null} onClick={() => void undo()}>
                {busy === "undoing" ? "Undoing..." : "Undo"}
              </button>
            </>
          ) : null}
          {busy === "undoing" ? <CatchUpProgress label="Undoing" /> : null}
        </div>
      ) : null}

      {missing ? <CatchUpMissing missing={missing} covered={covered} /> : null}
    </div>
  );
}
