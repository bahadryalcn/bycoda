import { QRCodeSVG } from "qrcode.react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { openExternal } from "../../../platform/tauri/openExternal";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { t, useLocale } from "../../../shared/i18n";
import { themePalette } from "../../../shared/theme/palette";
import { Alert } from "../../../shared/ui/Alert";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { ModalActions, ModalFooter } from "../../../shared/ui/Modal";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Copy, Download, ExternalLink } from "../../../shared/ui/icons";
import { watchPairingView } from "../../account";
import { isLocalSyncMachine } from "../model/localSync";
import { canPairPhone, readyPhoneRoutes } from "../model/phoneAccess";
import { localizeMobileAccessText } from "../model/phonePairingContract";
import type {
  PhoneAccess,
  PhonePairingError,
  PhonePairingFlowProps,
  PhonePairingState,
} from "../model/phonePairingTypes";
import "./phone-pairing.css";

/** Copies the pairing code for the phone's "Paste pairing code", for when the camera cannot scan. */
function CopyPairingCode({ text }: { text: string }) {
  const copyFeedback = useCopyFeedback();
  return (
    <>
      <Button
        stableWidth
        type="button"
        variant="ghost"
        className="shrink-0"
        disabled={copyFeedback.pending}
        success={copyFeedback.copied}
        successLabel={t("Code copied")}
        startIcon={<Copy className="icon-sm" aria-hidden />}
        onClick={() => copyFeedback.copy(() => copyText(text))}
      >
        {t("Copy code")}
      </Button>
      {copyFeedback.failed ? (
        <InlineMessage tone="danger">{t("The code could not be copied. Try again.")}</InlineMessage>
      ) : null}
    </>
  );
}

const QR_EXPORT_SIZE = 768;
const QR_EXPORT_QUIET_ZONE = 32;

async function exportQrSvgToPng(svg: SVGSVGElement, filename = "bycoda-phone-qr.png") {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  if (!clone.getAttribute("xmlns")) clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(QR_EXPORT_SIZE));
  clone.setAttribute("height", String(QR_EXPORT_SIZE));
  const serialized = new XMLSerializer().serializeToString(clone);
  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Could not render QR image."));
    image.src = svgUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = QR_EXPORT_SIZE + QR_EXPORT_QUIET_ZONE * 2;
  canvas.height = QR_EXPORT_SIZE + QR_EXPORT_QUIET_ZONE * 2;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context is unavailable.");
  context.fillStyle = themePalette.canvasPureLight;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingEnabled = false;
  context.drawImage(
    image,
    QR_EXPORT_QUIET_ZONE,
    QR_EXPORT_QUIET_ZONE,
    QR_EXPORT_SIZE,
    QR_EXPORT_SIZE,
  );
  const dataUrl = canvas.toDataURL("image/png");
  if (!dataUrl.startsWith("data:image/png")) throw new Error("Could not encode QR PNG.");
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = filename;
  link.click();
}

function SavePairingQr({ qrContainerRef }: { qrContainerRef: RefObject<HTMLDivElement | null> }) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const svg = qrContainerRef.current?.querySelector("svg");
      if (!svg) throw new Error("QR code is not ready.");
      await exportQrSvgToPng(svg);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Button
        stableWidth
        type="button"
        variant="ghost"
        className="shrink-0"
        loading={saving}
        startIcon={<Download className="icon-sm" aria-hidden />}
        onClick={() => void save()}
      >
        {t("Save QR")}
      </Button>
      {failed ? (
        <InlineMessage tone="danger">
          {t("The QR code could not be saved. Try again.")}
        </InlineMessage>
      ) : null}
    </>
  );
}

function GetTailscale() {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        startIcon={<ExternalLink className="icon-sm" aria-hidden />}
        onClick={() => {
          setFailed(false);
          openExternal("https://tailscale.com/download").catch(() => setFailed(true));
        }}
      >
        {t("Get Tailscale")}
      </Button>
      {failed ? (
        <InlineMessage tone="danger">
          {t("The browser could not be opened. Try again.")}
        </InlineMessage>
      ) : null}
    </>
  );
}

/** The step's one action goes to the dialog footer; outside a dialog ModalFooter keeps it in place. */
function Footer({ start, children }: { start?: ReactNode; children: ReactNode }) {
  return (
    <ModalFooter>
      <ModalActions start={start}>{children}</ModalActions>
    </ModalFooter>
  );
}

/** Where the shown code works, and the one thing that would make it work in more places. */
function CodeReach({ access }: { access: PhoneAccess }) {
  const routes = readyPhoneRoutes(access);
  const { lan, tailscale } = access;
  const hint = !routes.includes("tailscale")
    ? // A reason means Tailscale is there but failed; without one it is not signed in here.
      tailscale?.reason
      ? localizeMobileAccessText(tailscale.reason)
      : t("To use it away from home, sign in to Tailscale on the computer and on your phone.")
    : routes.includes("lan")
      ? t("Away from home, turn on Tailscale on your phone.")
      : t("Turn on Tailscale on your phone first.");
  return (
    <div className="phone-pairing-instructions">
      <Text as="p" size="secondary" weight="medium" tone="primary">
        {routes.includes("tailscale") ? t("Works at home and away") : t("Works at home only")}
      </Text>
      <Text as="p" size="caption" tone="muted">
        {hint}
      </Text>
      {!routes.includes("tailscale") && !tailscale?.addresses?.length ? <GetTailscale /> : null}
      {!routes.includes("lan") && lan?.reason ? (
        <Alert tone="warning">{localizeMobileAccessText(lan.reason)}</Alert>
      ) : null}
      {lan?.networkHint && routes.includes("lan") ? (
        <Alert tone="warning">{localizeMobileAccessText(lan.networkHint)}</Alert>
      ) : null}
    </div>
  );
}

function AccessStep({
  access,
  onRefresh,
  onShowCode,
}: {
  access: PhoneAccess;
  onRefresh: () => void;
  onShowCode: (lanAddress?: string) => void;
}) {
  const [picked, setPicked] = useState("");
  const { lan, tailscale } = access;
  if (canPairPhone(access))
    return (
      <>
        <Text as="p" tone="primary">
          {t("Open bycoda on your phone, then show the code here and scan it.")}
        </Text>
        <Footer>
          <Button type="button" variant="primary" onClick={() => onShowCode()}>
            {t("Show QR code")}
          </Button>
        </Footer>
      </>
    );
  // The home network could not be opened on the address the Host chose; another one may work.
  const addresses = lan?.addresses ?? [];
  const address = addresses.includes(picked) ? picked : (addresses[0] ?? "");
  const canRetry = addresses.length > 0 || Boolean(tailscale?.addresses?.length);
  return (
    <>
      <Alert tone="warning">
        {lan?.reason
          ? localizeMobileAccessText(lan.reason)
          : lan?.networkHint
            ? localizeMobileAccessText(lan.networkHint)
            : tailscale?.reason
              ? localizeMobileAccessText(tailscale.reason)
              : t(
                  "This computer is not on a network your phone can reach. Connect it to Wi-Fi, then check again.",
                )}
      </Alert>
      {addresses.length > 1 ? (
        <SearchableSelect
          label={t("Local network address")}
          value={address}
          onChange={setPicked}
          options={addresses.map((value) => {
            const name = lan?.addressInterfaces?.[value];
            return { value, label: name ? `${value} · ${name}` : value };
          })}
        />
      ) : null}
      <Footer>
        <Button
          type="button"
          variant="primary"
          onClick={canRetry ? () => onShowCode(address || undefined) : onRefresh}
        >
          {canRetry ? t("Try again") : t("Check again")}
        </Button>
      </Footer>
    </>
  );
}

function CodeStep({ state }: { state: Extract<PhonePairingState, { stage: "qr" }> }) {
  const qrWrapRef = useRef<HTMLDivElement>(null);
  // The QR and the copied code carry the same text; the phone reads either.
  const codeText = JSON.stringify(state.session.code);
  return (
    <div className="phone-pairing-code">
      <Text as="p" size="secondary" className="text-center">
        {t(
          "On your phone, open Computers and choose Scan QR code. Without a camera, copy the code and choose Paste pairing code.",
        )}
      </Text>
      <div
        ref={qrWrapRef}
        {...surfaceAttributes({ frame: "card", radius: "card", variant: "on-solid" }, "p-2")}
      >
        <QRCodeSVG
          value={codeText}
          size={260}
          marginSize={4}
          level="M"
          title={t("Scan this code in bycoda on your phone")}
          className="h-auto w-[min(260px,65vw)]"
        />
      </div>
      <Badge size="sm" minWidth="8ch">
        {t("{p0}s left", { p0: state.remainingSeconds })}
      </Badge>
      <CodeReach access={state.access} />
      {state.statusError ? (
        <Alert tone="danger">
          {t(
            "Connection confirmation is temporarily unavailable. The code will still expire automatically.",
          )}
        </Alert>
      ) : null}
      <div className="phone-pairing-actions">
        <CopyPairingCode key={`copy:${codeText}`} text={codeText} />
        <SavePairingQr key={`save:${codeText}`} qrContainerRef={qrWrapRef} />
      </div>
    </div>
  );
}

function errorCopy(error: PhonePairingError, name: string) {
  switch (error) {
    case "host-update":
      return t("Update the host on this machine to connect your phone.");
    case "invalid-response":
      return t("This machine returned an invalid pairing response. Check its host and try again.");
    case "management-required":
      return t("This desktop cannot manage devices on {p0}.", { p0: name });
    case "connection":
      return t("This machine could not be reached. Reconnect it and try again.");
  }
}

/**
 * Adding a phone, one action per step: show the code, scan it, done. The app turns on phone access
 * on every private network it has, so there is no network to choose.
 */
export function PhonePairingFlow({
  machines,
  state,
  onSelect,
  onClose,
  onRefresh,
  onShowCode,
}: PhonePairingFlowProps) {
  useLocale();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps account mailbox discovery responsive while pairing controls are mounted.
  useEffect(watchPairingView, []);

  return (
    <div className="phone-pairing-content">
      {machines.length > 1 ? (
        <SearchableSelect
          label={t("Computer")}
          value={state.machine.id}
          onChange={(id) => {
            const machine = machines.find((entry) => entry.id === id);
            if (machine) onSelect(machine);
          }}
          options={machines.map((machine) => ({
            value: machine.id,
            label: isLocalSyncMachine(machine) ? t("This computer") : machine.name,
          }))}
        />
      ) : null}

      {state.stage === "checking" ? (
        <LoadingText delay>{t("Checking phone access…")}</LoadingText>
      ) : null}
      {state.stage === "creating" ? <LoadingText>{t("Creating your QR code…")}</LoadingText> : null}
      {state.stage === "access" ? (
        <AccessStep access={state.access} onRefresh={onRefresh} onShowCode={onShowCode} />
      ) : null}
      {state.stage === "qr" ? <CodeStep state={state} /> : null}

      {state.stage === "expired" ? (
        <>
          <InlineMessage tone="warning">
            {t("This code has expired. Create a new one to connect your phone.")}
          </InlineMessage>
          <Footer>
            <Button type="button" variant="primary" onClick={() => onShowCode()}>
              {t("Create a new code")}
            </Button>
          </Footer>
        </>
      ) : null}

      {state.stage === "paired" ? (
        <>
          <Alert tone="success">
            {state.deviceName
              ? t("{p0} is connected.", { p0: state.deviceName })
              : t("Your phone is connected")}
          </Alert>
          <Footer
            start={
              <Button type="button" variant="ghost" onClick={() => onSelect(state.machine)}>
                {t("Pair another phone")}
              </Button>
            }
          >
            <Button type="button" variant="primary" onClick={onClose}>
              {t("Done")}
            </Button>
          </Footer>
        </>
      ) : null}

      {state.stage === "error" ? (
        <Alert tone="danger" action={{ label: t("Check again"), onClick: onRefresh }}>
          {errorCopy(state.error, state.machine.name)}
        </Alert>
      ) : null}
    </div>
  );
}
