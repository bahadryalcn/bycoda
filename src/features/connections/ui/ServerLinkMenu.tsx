import { lazy, Suspense, useRef, useState } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { useT } from "../../../shared/i18n";
import { Copy, ExternalLink, Share } from "../../../shared/ui/icons";
import { ExplorerMenu } from "../../files/public/ExplorerMenu";
import { presentRemoteError } from "../model/remoteFailure";
import { publicLinkSource } from "../model/workspaceUrls";

const ProjectTunnelDialog = lazy(() =>
  import("./ProjectTunnelDialog").then((module) => ({ default: module.ProjectTunnelDialog })),
);

/** Context menu of a chat link to a server on the project's other computer. */
export function ServerLinkMenu({
  x,
  y,
  cwd,
  href,
  onOpen,
  onError,
  onClose,
}: {
  x: number;
  y: number;
  cwd: string;
  href: string;
  onOpen: () => void;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  // The menu closes itself after a pick; a pending public link keeps this mounted.
  const picked = useRef(false);
  const [sharing, setSharing] = useState<string>();
  const fail = (error: unknown) => {
    onError(presentRemoteError(error, { explicit: true }));
    onClose();
  };
  const pick = (id: string) => {
    picked.current = true;
    if (id === "share") {
      setSharing("");
      return void publicLinkSource(cwd, href).then(setSharing, fail);
    }
    if (id === "open") onOpen();
    else void copyText(href).catch(fail);
    onClose();
  };
  if (sharing !== undefined)
    return sharing ? (
      <Suspense>
        <ProjectTunnelDialog cwd={cwd} localUrl={sharing} onClose={onClose} />
      </Suspense>
    ) : null;
  return (
    <ExplorerMenu
      x={x}
      y={y}
      ariaLabel={t("Link actions")}
      items={[
        {
          kind: "item",
          id: "open",
          label: t("Open"),
          icon: <ExternalLink className="icon-sm" />,
        },
        { kind: "item", id: "copy", label: t("Copy link"), icon: <Copy className="icon-sm" /> },
        {
          kind: "item",
          id: "share",
          label: t("Create public link…"),
          icon: <Share className="icon-sm" />,
        },
      ]}
      onPick={pick}
      onClose={() => {
        if (!picked.current) onClose();
      }}
    />
  );
}
