import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HtmlPreview, type McpAppFramePort } from "../../files/public/HtmlPreview";
import { useLocale, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { Text } from "../../../shared/ui/Text";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { Maximize2, PanelRight, X } from "../../../shared/ui/icons";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { openExternal } from "../../../platform/tauri/openExternal";
import type {
  McpAppCallToolResult,
  McpAppReadResourceResult,
} from "../../../shared/model/host-contracts/mcp-apps";
import { sandboxedInlineVisual, type InlineVisualTheme } from "../model/inlineVisual";
import { settledInlineVisualHeight, settleInlineVisualHeight } from "../model/inlineVisualViewer";
import type { McpAppData } from "../model/mcpApp";
import {
  MCP_APP_DISPLAY_MODES,
  McpAppBridge,
  mcpAppStyleVariables,
  ownerJustActed,
  type McpAppDisplayMode,
  type McpAppHostActions,
} from "../model/mcpAppBridge";
import { useMcpAppHostRequest } from "../hooks/useMcpAppHost";
import { createInlineVisualFrameHost, moveInlineVisualFrameHost } from "./inlineVisualFrameHost";
import { TranscriptSessionId } from "./TranscriptSessionId";

export const McpAppSubmitContext = createContext<((text: string) => boolean | void) | undefined>(
  undefined,
);

type Offer = { text: string; settle: (sent: boolean) => void };
type Confirmation = {
  server: string;
  tool: string;
  /** Redacted JSON of the call's arguments; older Hosts send none. */
  argumentsPreview?: string;
  settle: (allowed: boolean) => void;
};
type Scheme = { dark: boolean; theme: InlineVisualTheme };

/** Stands in for any Host or RPC failure, whose text never reaches the frame or the card. */
const refused = () => new Error("Request failed.");

export function McpAppCard({
  app,
  visualId,
  source,
  title,
  scheme,
}: {
  app: McpAppData;
  /** The stored view's id; without one the Host cannot answer the view's requests. */
  visualId?: string;
  source: string;
  title: string;
  scheme: Scheme;
}) {
  const t = useT();
  const locale = useLocale();
  const sessionId = useContext(TranscriptSessionId);
  const submit = useContext(McpAppSubmitContext);
  const request = useMcpAppHostRequest();
  // A card that scrolled away and came back opens at the height its app asked for before.
  const heightKey = visualId ?? source;
  const [height, setHeight] = useState(() => settledInlineVisualHeight(heightKey) ?? 240);
  const [mode, setMode] = useState<McpAppDisplayMode>("inline");
  const [offer, setOffer] = useState<Offer | null>(null);
  const [confirmations, setConfirmations] = useState<Confirmation[]>([]);
  const [sendFailed, setSendFailed] = useState(false);
  // A running app keeps its document across theme changes and hears about them instead.
  const [frameScheme, setFrameScheme] = useState(scheme);
  const pendingOffer = useRef<Offer | null>(null);
  const [host] = useState(createInlineVisualFrameHost);
  const [inlineSlot, setInlineSlot] = useState<HTMLDivElement | null>(null);
  const [fullSlot, setFullSlot] = useState<HTMLDivElement | null>(null);
  const [fullToolbar, setFullToolbar] = useState<HTMLDivElement | null>(null);

  const target = (params: Record<string, unknown>) => {
    if (!visualId) throw refused();
    return { sessionId: app.sessionId, visualId, ...params };
  };
  const confirm = (asked: Omit<Confirmation, "settle">) =>
    new Promise<boolean>((settle) => {
      const item = { ...asked, settle };
      setConfirmations((list) => [...list, item]);
    });
  const actions = useStableCallback((): McpAppHostActions => ({
    context: () => ({
      theme: scheme.dark ? "dark" : "light",
      locale,
      displayMode: mode,
      availableDisplayModes: [...MCP_APP_DISPLAY_MODES],
      platform: "desktop",
      styles: { variables: mcpAppStyleVariables(scheme.theme) },
    }),
    callTool: async (name, args, requestId) => {
      const params = target({ name, arguments: args, ...(requestId ? { requestId } : {}) });
      const call = (confirmed: boolean) =>
        request<McpAppCallToolResult>("sessions.mcpApp.callTool", {
          ...params,
          ...(confirmed ? { confirmed } : {}),
        }).catch(() => {
          throw refused();
        });
      let answer = await call(false);
      // The session's mode asks: the owner decides here, outside the frame.
      if (answer.status === "confirm") {
        const { server, tool, argumentsPreview } = answer;
        if (!(await confirm({ server, tool, argumentsPreview }))) throw refused();
        answer = await call(true);
      }
      if (answer.status !== "ok") throw refused();
      return answer.result.data;
    },
    readResource: async (uri) =>
      (
        await request<McpAppReadResourceResult>(
          "sessions.mcpApp.readResource",
          target({ uri }),
        ).catch(() => {
          throw refused();
        })
      ).data,
    updateModelContext: async (value) => {
      await request("sessions.mcpApp.modelContext", target(value)).catch(() => {
        throw refused();
      });
    },
    openLink: async (url) => {
      // Only right after the owner interacted with the page: an app cannot open links unprompted.
      if (!ownerJustActed(navigator.userActivation)) throw refused();
      await openExternal(url);
    },
    message: submit
      ? (text) =>
          new Promise<void>((resolve, reject) => {
            if (pendingOffer.current) return reject(refused());
            setSendFailed(false);
            const next: Offer = {
              text,
              settle: (sent) => (sent ? resolve() : reject(refused())),
            };
            pendingOffer.current = next;
            setOffer(next);
          })
      : undefined,
    requestDisplayMode: (next) => {
      setMode(next);
      return next;
    },
    resize: (value) => {
      // Full screen lays the app out wider; its height there says nothing about the inline card.
      if (mode !== "inline") return;
      // The title row above the frame is part of the card's height.
      const titleRow = host.querySelector("iframe")?.offsetTop ?? 0;
      setHeight(settleInlineVisualHeight(heightKey, Math.min(1000, Math.ceil(value) + titleRow)));
    },
  }));
  const [bridge] = useState(() => new McpAppBridge(app, actions));

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- withdraws the open message offer when the card or its submit target goes away
  useEffect(
    () => () => {
      const open = pendingOffer.current;
      pendingOffer.current = null;
      if (open) {
        open.settle(false);
        setOffer(null);
      }
    },
    [submit, sessionId, source],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- asks the app frame to wrap up before it leaves with the card; later answers are dropped
  useEffect(() => () => bridge.teardown(), [bridge]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the app frame's host context (theme, language, display mode) in step; a page that never initialized reloads with the new theme instead
  useEffect(() => {
    if (bridge.ready) bridge.contextChanged();
    else setFrameScheme(scheme);
  }, [bridge, scheme, locale, mode]);
  const slot = mode === "fullscreen" ? fullSlot : inlineSlot;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- moves the one live frame into the slot of the current display mode before paint
  useLayoutEffect(() => {
    if (slot) moveInlineVisualFrameHost(host, slot);
  }, [host, slot]);

  if (sessionId !== app.sessionId) return null;

  const showMode = (next: McpAppDisplayMode) => {
    // The frame leaves the dialog before React removes it, so closing never reloads the app.
    if (next === "inline" && inlineSlot) moveInlineVisualFrameHost(host, inlineSlot);
    setMode(next);
  };
  const receive = (value: unknown, port: McpAppFramePort) => bridge.receive(value, port);
  const settleOffer = (approve: boolean) => {
    if (!offer || pendingOffer.current !== offer) return;
    pendingOffer.current = null;
    setOffer(null);
    if (!approve || !submit) return offer.settle(false);
    try {
      if (submit(offer.text) !== false) return offer.settle(true);
    } catch {
      // Delivery errors are shown in the card and the app receives a refusal.
    }
    setSendFailed(true);
    offer.settle(false);
  };
  const decide = (allowed: boolean) => {
    const first = confirmations[0];
    if (!first) return;
    // One answer covers every queued call of the same tool; the Host remembers an approval.
    const same = confirmations.filter(
      (item) => item.server === first.server && item.tool === first.tool,
    );
    for (const item of same) item.settle(allowed);
    setConfirmations((list) => list.filter((item) => !same.includes(item)));
  };
  const confirmation = confirmations[0];

  return (
    <section aria-label={title} className="group/visual my-2 min-w-0 overflow-hidden font-sans">
      {/* ui-drift-ignore: portal-outside-shared -- The portal keeps one app frame mounted across the inline and full-screen slots. */}
      {createPortal(
        <HtmlPreview
          path="mcp-app://view.html"
          source={sandboxedInlineVisual(source, frameScheme.dark, frameScheme.theme)}
          active
          compact
          openActions={false}
          toolbarTarget={mode === "fullscreen" ? fullToolbar : undefined}
          toolbar={
            mode === "inline" ? (
              <>
                <OverflowTooltip label={title}>
                  <Text size="caption" tone="secondary" className="min-w-0 flex-1" truncate>
                    {title}
                  </Text>
                </OverflowTooltip>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  label={t("Expand")}
                  onClick={() => showMode("fullscreen")}
                >
                  <Maximize2 className="icon-sm" strokeWidth={1.5} aria-hidden />
                </Button>
              </>
            ) : null
          }
          onMcpAppMessage={receive}
        />,
        host,
      )}
      <div
        className="relative h-(--inline-visual-height)"
        style={{ "--inline-visual-height": `${height}px` } as React.CSSProperties}
      >
        <div ref={setInlineSlot} className="h-full min-h-0" />
        {mode === "fullscreen" ? (
          <div
            data-inline-visual-row
            className="absolute inset-0 flex items-center justify-center px-3 py-2"
          >
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <PanelRight className="icon-sm shrink-0" strokeWidth={1.5} aria-hidden />
              <OverflowTooltip label={title}>
                <Text size="caption" tone="secondary" truncate className="min-w-0">
                  {title}
                </Text>
              </OverflowTooltip>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                label={t("Close")}
                onClick={() => showMode("inline")}
              >
                <X className="icon-sm" strokeWidth={1.5} aria-hidden />
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      {sendFailed ? (
        <InlineError inset="row">{t("Could not complete this action.")}</InlineError>
      ) : null}
      {mode === "fullscreen" ? (
        <Modal
          padding="none"
          title={title}
          size="full"
          scroll="none"
          height="fill"
          toolbar={<div ref={setFullToolbar} />}
          onClose={() => showMode("inline")}
        >
          <div ref={setFullSlot} className="h-full min-h-0" />
        </Modal>
      ) : null}
      {confirmation ? (
        <Modal
          size="sm"
          title={t("MCP tool approval")}
          context={t("From {p0}", { p0: confirmation.server })}
          onClose={() => decide(false)}
          footer={
            <ModalActions>
              <Button variant="secondary" size="sm" onClick={() => decide(false)}>
                {t("Deny")}
              </Button>
              <Button variant="primary" size="sm" onClick={() => decide(true)}>
                {t("Allow")}
              </Button>
            </ModalActions>
          }
        >
          <div className="flex min-w-0 flex-col gap-2">
            <Text as="p" size="body" tone="primary" className="break-words">
              {t("This app wants to run the {p0} tool.", { p0: confirmation.tool })}
            </Text>
            {confirmation.argumentsPreview !== undefined ? (
              <>
                <Text size="caption" tone="muted">
                  {t("Arguments")}
                </Text>
                <OutputBlock frame="filled" scroll className="max-h-48">
                  {confirmation.argumentsPreview}
                </OutputBlock>
              </>
            ) : null}
          </div>
        </Modal>
      ) : offer && submit ? (
        <Modal
          size="sm"
          title={t("Send message")}
          context={t("From {p0}", { p0: app.server })}
          onClose={() => settleOffer(false)}
          footer={
            <ModalActions>
              <Button variant="secondary" size="sm" onClick={() => settleOffer(false)}>
                {t("Cancel")}
              </Button>
              <Button variant="primary" size="sm" onClick={() => settleOffer(true)}>
                {t("Confirm")}
              </Button>
            </ModalActions>
          }
        >
          <Text as="p" size="body" tone="primary" className="whitespace-pre-wrap break-words">
            {offer.text}
          </Text>
        </Modal>
      ) : null}
    </section>
  );
}
