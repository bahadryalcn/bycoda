import { InlineError } from "../../../../shared/ui/InlineError";
import { t } from "../../../../shared/i18n";
import { Group, Row } from "../../../../shared/ui/settings";
import { Switch } from "../../../../shared/ui/Switch";
import type { SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { useAccountWrite } from "./useAccountWrite";
import "./accounts.css";

export type SendingSettingsProps = {
  client: SocialClient;
  snapshot: SocialSnapshot;
  hostOnline: boolean;
  onChanged(): void;
};

/**
 * One switch for all sending on this computer. Turning it on is the owner's permission, so nothing
 * asks again; turning it off stops everything at once. The Host keeps two flags (sending allowed,
 * stopped): the switch is on only when both let content out.
 */
export function SendingSettings({ client, snapshot, hostOnline, onChanged }: SendingSettingsProps) {
  const { failureTitle, details, is, write } = useAccountWrite(
    t("Sending could not be changed. Try again."),
  );
  const offline = hostOnline ? undefined : t("Connect to this computer to change sending.");
  const change = (on: boolean) =>
    void write("sending", async () => {
      if (!on) return client.request("execution.stop", { stopped: true });
      // Allow first: if the second call fails the Host is still stopped and sends nothing.
      if (!snapshot.sendingEnabled)
        await client.request("execution.enable", { confirm: "ENABLE_EXTERNAL_SENDS" });
      return snapshot.stopped ? client.request("execution.stop", { stopped: false }) : null;
    })
      .then((result) => result !== undefined && onChanged())
      .catch(() => undefined);

  return (
    <Group
      title={t("Sending on this computer")}
      description={t(
        "Approved posts, active rules, automatic programs and autonomous AI can send.",
      )}
      feedback={
        failureTitle ? (
          <InlineError details={details}>
            {t("Sending could not be changed. Try again.")}
          </InlineError>
        ) : null
      }
    >
      <Row label={t("All sending")} description={offline} descriptionVisible={!!offline}>
        <Switch
          aria-label={t("All sending")}
          compact
          checked={snapshot.sendingEnabled && !snapshot.stopped}
          disabled={!!offline || is("sending")}
          onCheckedChange={change}
        />
      </Row>
    </Group>
  );
}
