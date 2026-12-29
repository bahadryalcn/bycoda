import { MetaLine } from "../../../shared/ui/MetaLine";
import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { KeyRound } from "../../../shared/ui/icons";
import { NoticeCard } from "../../../shared/ui/NoticeCard";
import { Text } from "../../../shared/ui/Text";
import { ToastSlot } from "../../../shared/ui/ToastRegion";
import { useMcpSignInRequests } from "../hooks/useMcpSignInRequests";

/**
 * Sessions that need an MCP connection signed in, from every connected Host. Any owner device
 * may take a request: Sign in claims it here and opens the provider's page in this computer's
 * browser; Decline on all devices declines it on every device. The card names the sign-in's host
 * and cautions when a project file, not the owner, added the connection.
 */
export function McpSignInRequests() {
  const t = useT();
  const format = useFormat();
  const signIns = useMcpSignInRequests();
  if (!signIns.requests.length) return null;
  return (
    <ToastSlot order={-1}>
      <section
        aria-label={t("MCP sign-in")}
        className="flex w-[min(360px,calc(100vw-24px))] flex-col gap-1.5"
      >
        {signIns.requests.map((entry) => {
          const active = signIns.active?.id === entry.id;
          const waiting = active && signIns.active?.waiting;
          return (
            <NoticeCard
              key={entry.id}
              elevated
              kind="info"
              icon={<KeyRound className="icon-md" aria-hidden />}
              title={t("Sign in to {p0}", { p0: entry.server })}
              detail={
                waiting ? (
                  t("Finish signing in in your browser…")
                ) : (
                  <MetaLine
                    items={[
                      entry.serverHost,
                      entry.projectName,
                      entry.sessionTitle,
                      t("Expires {p0}", {
                        p0: format.formatDate(entry.expiresAt, { timeStyle: "short" }),
                      }),
                    ]}
                  />
                )
              }
              extra={
                entry.projectFileSource && !waiting ? (
                  <Text size="caption" tone="warning">
                    {t(
                      "A project file added this connection. Sign in only if you trust that service.",
                    )}
                  </Text>
                ) : undefined
              }
              actions={
                waiting ? (
                  <Button variant="ghost" size="sm" onClick={signIns.cancel}>
                    {t("Cancel")}
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      loading={active}
                      disabled={!!signIns.active && !active}
                      disabledReason={t("Signing in…")}
                      onClick={() => void signIns.signIn(entry)}
                    >
                      {t("Sign in")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={signIns.dismissing === entry.id}
                      disabled={active}
                      disabledReason={t("Signing in…")}
                      onClick={() => void signIns.dismiss(entry)}
                    >
                      {t("Decline on all devices")}
                    </Button>
                  </>
                )
              }
            />
          );
        })}
      </section>
    </ToastSlot>
  );
}
