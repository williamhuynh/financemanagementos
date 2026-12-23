"use client";

import { useEffect, useState } from "react";
import { progressLabel, progressPercent, type ImportProgress } from "../../../lib/imports/progress";

const SHOW_SECONDS_AFTER = 3;
const REASSURE_AFTER = 20;

/** A bar that keeps moving, with a clock, so slow never looks the same as stuck. */
export default function CatchUpProgress({ progress, label }: { progress?: ImportProgress; label?: string }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  const text = label ?? (progress ? progressLabel(progress) : "Working");
  const percent = progress ? progressPercent(progress) : undefined;

  return (
    <div className="catch-up-progress">
      <div className="catch-up-progress-text">
        <span>{text}</span>
        {seconds >= SHOW_SECONDS_AFTER ? <span className="row-sub" aria-hidden="true">{seconds}s</span> : null}
      </div>
      <div
        className="catch-up-track" role="progressbar" aria-label={text}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
      >
        <div className="catch-up-fill" style={{ width: `${percent ?? 100}%` }} />
      </div>
      {seconds >= REASSURE_AFTER ? <div className="row-sub">Still working. Big files can take up to a minute.</div> : null}
    </div>
  );
}
