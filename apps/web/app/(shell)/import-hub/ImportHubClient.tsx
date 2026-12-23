"use client";

import CatchUpClient from "./CatchUpClient";
import ImportClient from "./ImportClient";

type ImportHubClientProps = {
  ownerOptions: string[];
};

export default function ImportHubClient({ ownerOptions }: ImportHubClientProps) {
  return (
    <>
      <CatchUpClient ownerOptions={ownerOptions} />
      <details className="catch-up-manual">
        <summary>Import one file manually, or see past imports</summary>
        <ImportClient ownerOptions={ownerOptions} />
      </details>
    </>
  );
}
