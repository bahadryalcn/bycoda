import { createContext, useContext, useEffect, useRef, useState } from "react";
import { HtmlPreview, type McpAppFramePort } from "../../files/public/HtmlPreview";
import { useLocale, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { MCP_APP_PROTOCOL, mcpAppMessage, mcpRecord, type McpAppData } from "../model/mcpApp";
import { TranscriptSessionId } from "./TranscriptSessionId";

export const McpAppSubmitContext = createContext<((text: string) => boolean | void) | undefined>(
  undefined,
);

type Request = { id: string | number; text: string; port: McpAppFramePort };

function reply(
  port: McpAppFramePort,
  id: Request["id"],
  error?: { code: number; message: string },
) {
  port.send({ jsonrpc: "2.0", id, ...(error ? { error } : { result: {} }) });
}

const declined = { code: -32000, message: "Message was not sent." };

export function McpAppCard({
  app,
  html,
  title,
  dark,
}: {
  app: McpAppData;
  html: string;
  title: string;
  dark: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const sessionId = useContext(TranscriptSessionId);
  const submit = useContext(McpAppSubmitContext);
  const [height, setHeight] = useState(240);
  const [offer, setOffer] = useState<Request | null>(null);
  const [sendFailed, setSendFailed] = useState(false);
  const pending = useRef<Request | null>(null);
  const initialized = useRef<Window | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- replies to the iframe's outstanding request when the card or its submit target is withdrawn
  useEffect(
    () => () => {
      const request = pending.current;
      pending.current = null;
      if (request) {
        reply(request.port, request.id, declined);
        setOffer(null);
      }
    },
    [submit, sessionId, html],
  );

  if (sessionId !== app.sessionId) return null;

  const receive = (value: unknown, port: McpAppFramePort) => {
    const message = mcpRecord(value);
    if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") return;
    const { id, method, params } = message;
    const record = mcpRecord(params);
    if (typeof id !== "string" && typeof id !== "number") {
      if (initialized.current !== port.source) return;
      if (method === "ui/notifications/initialized") {
        port.send({
          jsonrpc: "2.0",
          method: "ui/notifications/tool-input",
          params: { arguments: app.input },
        });
        port.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: app.result });
      }
      if (
        method === "ui/notifications/size-changed" &&
        typeof record?.height === "number" &&
        Number.isFinite(record.height)
      ) {
        setHeight(Math.max(80, Math.min(1000, Math.ceil(record.height) + 32)));
      }
      return;
    }
    if (
      (typeof id === "string" && id.length > 128) ||
      (typeof id === "number" && !Number.isSafeInteger(id))
    )
      return;
    if (method === "ui/initialize") {
      initialized.current = port.source;
      port.send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_APP_PROTOCOL,
          hostInfo: { name: "Bycoda", version: "1" },
          hostCapabilities: submit ? { message: { text: {} } } : {},
          hostContext: {
            theme: dark ? "dark" : "light",
            locale,
            displayMode: "inline",
            availableDisplayModes: ["inline"],
            platform: "desktop",
          },
        },
      });
      return;
    }
    if (method === "ping") return reply(port, id);
    if (method !== "ui/message")
      return reply(port, id, { code: -32601, message: "Unsupported MCP app method." });
    if (initialized.current !== port.source || !submit || pending.current)
      return reply(port, id, declined);
    const text = mcpAppMessage(params);
    if (!text)
      return reply(port, id, { code: -32602, message: "Expected a non-empty user text message." });
    setSendFailed(false);
    pending.current = { id, text, port };
    setOffer(pending.current);
  };

  const settle = (approve: boolean) => {
    if (!offer || pending.current !== offer) return;
    pending.current = null;
    setOffer(null);
    if (!approve || !submit || !offer.port.current()) return reply(offer.port, offer.id, declined);
    try {
      if (submit(offer.text) !== false) return reply(offer.port, offer.id);
    } catch {
      // Delivery errors are shown in the card and the app receives a refusal.
    }
    setSendFailed(true);
    reply(offer.port, offer.id, declined);
  };

  return (
    <Surface
      as="section"
      variant="card"
      padding="none"
      aria-label={title}
      className="my-2 min-w-0 overflow-hidden"
    >
      <div
        className="h-(--inline-visual-height)"
        style={{ "--inline-visual-height": `${height}px` } as React.CSSProperties}
      >
        <HtmlPreview
          path="mcp-app://view.html"
          source={html}
          active
          compact
          openActions={false}
          toolbar={
            <Text size="caption" className="min-w-0 flex-1" truncate>
              {title}
            </Text>
          }
          onMcpAppMessage={receive}
        />
      </div>
      {sendFailed ? (
        <InlineError inset="row">{t("Could not complete this action.")}</InlineError>
      ) : null}
      {offer && submit ? (
        <Modal
          size="sm"
          title={t("Send message")}
          context={t("From {p0}", { p0: app.server })}
          onClose={() => settle(false)}
          footer={
            <ModalActions>
              <Button variant="ghost" onClick={() => settle(false)}>
                {t("Cancel")}
              </Button>
              <Button variant="primary" onClick={() => settle(true)}>
                {t("Confirm")}
              </Button>
            </ModalActions>
          }
        >
          <div className="whitespace-pre-wrap break-words">{offer.text}</div>
        </Modal>
      ) : null}
    </Surface>
  );
}
