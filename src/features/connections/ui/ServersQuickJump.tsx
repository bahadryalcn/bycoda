import { useEffect, useState } from "react";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Modal } from "../../../shared/ui/Modal";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { ShortcutKeys } from "../../../shared/ui/ShortcutKbd";
import { Text } from "../../../shared/ui/Text";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import type { ServerRecord } from "../model/serverInventory";
import { machineAddress } from "./serverActionFeedback";

export function serverAddress(server: ServerRecord) {
  const endpoint = server.effectiveSshEndpoint ?? server.sshEndpoint;
  return server.machine
    ? machineAddress(server.machine)
    : `${endpoint?.user ? `${endpoint.user}@` : ""}${endpoint?.host ?? ""}`;
}
export function matchesServer(server: ServerRecord, query: string) {
  const endpoint = server.effectiveSshEndpoint ?? server.sshEndpoint;
  const port = endpoint?.port ?? server.machine?.ssh?.port;
  const destination = serverAddress(server);
  return [
    server.name,
    port ? `${destination}:${port}` : destination,
    server.machine?.ssh?.alternate,
    endpoint?.host,
    endpoint?.user,

    server.metadata.group,
    ...server.metadata.tags,
  ]
    .join(" ")
    .toLocaleLowerCase()
    .includes(query.trim().toLocaleLowerCase());
}
export function ServersQuickJump({
  servers,
  visible,
  canConnect,
  onInspect,
  onConnect,
  onQuick,
}: {
  servers: ServerRecord[];
  visible: boolean;
  canConnect: (server: ServerRecord) => boolean;
  onInspect: (server: ServerRecord) => void;
  onConnect: (server: ServerRecord) => void;
  onQuick?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const show = () => {
    setQuery("");
    setOpen(true);
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Bind Mod+K only while the catalog owns navigation.
  useEffect(() => {
    if (!visible || open) return;
    function jump(event: KeyboardEvent) {
      if (
        document.hidden ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k"
      )
        return;
      const blocked =
        'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],.xterm,[data-server-terminal-actions]';
      if (
        (event.target instanceof Element && event.target.closest(blocked)) ||
        document.activeElement?.closest(blocked) ||
        document.querySelector(
          '[role="dialog"]:not([hidden]),[role="alertdialog"]:not([hidden]),dialog[open]',
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setOpen(true);
    }
    window.addEventListener("keydown", jump, true);
    return () => window.removeEventListener("keydown", jump, true);
  }, [visible, open]);
  const results = open ? servers.filter((server) => matchesServer(server, query)) : [];
  return (
    <>
      <Button variant="ghost" label={t("Quick jump")} onClick={show}>
        {t("Quick jump")}
        <ShortcutKeys shortcut="mod+k" className="shrink-0" />
      </Button>
      {open && visible ? (
        <Modal title={t("Quick jump")} onClose={() => setOpen(false)}>
          <div className="flex min-h-0 flex-col gap-3">
            <SearchInput
              autoFocus
              containerClassName="shrink-0"
              aria-label={t("Search servers")}
              placeholder={t("Search by name or address")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="flex max-h-[50dvh] min-h-0 flex-col gap-3 overflow-y-auto">
              {(["host", "ssh"] as const).map((kind) => {
                const group = results.filter((server) => server.kind === kind);
                return group.length ? (
                  <div key={kind} className="flex shrink-0 flex-col gap-2">
                    <SectionLabel>{kind === "host" ? t("Hosts") : t("Saved SSH")}</SectionLabel>
                    {group.map((server) => (
                      <div key={server.id} className="flex min-w-0 flex-wrap items-center gap-2">
                        <div className="flex min-w-0 flex-1 basis-40 flex-col">
                          <Text truncate>{server.name}</Text>
                          <Text tone="muted" size="caption" truncate>
                            {serverAddress(server)}
                          </Text>
                        </div>
                        <Button
                          variant="ghost"
                          onClick={() => {
                            setOpen(false);
                            onInspect(server);
                          }}
                        >
                          {t("Inspect")}
                        </Button>
                        {canConnect(server) ? (
                          <Button
                            onClick={() => {
                              setOpen(false);
                              onConnect(server);
                            }}
                          >
                            {t("Connect")}
                          </Button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null;
              })}
              {!results.length ? <Text tone="muted">{t("No matching servers")}</Text> : null}
            </div>
            {onQuick ? (
              <div className="shrink-0">
                <Button
                  onClick={() => {
                    setOpen(false);
                    onQuick();
                  }}
                >
                  {t("Quick Connect")}
                </Button>
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}
