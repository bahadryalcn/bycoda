import { t } from "../../../../../shared/i18n";
import type {
  WebResearchStatusResult,
  WebSearchFailureCode,
  WebSearchProvider,
} from "../../../../../shared/model/host-contracts/web-research";
import { Button } from "../../../../../shared/ui/Button";
import { StatusText } from "../../../../../shared/ui/StatusText";
import { Row } from "../../../../../shared/ui/settings";
import { ConnectionState } from "./ConnectionState";
import type { HostResource } from "./useHostResource";
import styles from "./connections.module.css";

const NAMES: Record<WebSearchProvider, string> = { openai: "OpenAI", xai: "xAI" };

function reason(code: WebSearchFailureCode | undefined) {
  switch (code) {
    case undefined:
    case "not_signed_in":
      return t("Not signed in");
    case "sign_in_expired":
      return t("Sign-in expired");
    case "missing_permission":
      return t("The sign-in does not include web search");
    case "auth_rejected":
    case "refusal":
      return t("The sign-in was refused");
    case "quota":
    case "rate_limited":
      return t("Usage limit reached");
    default:
      return t("Not answering right now");
  }
}

/** Read-only: web search uses the provider sign-ins, so there is nothing to choose here. */
export function WebSearchState({
  resource,
  onOpenProviders,
}: {
  resource: HostResource<WebResearchStatusResult>;
  onOpenProviders: () => void;
}) {
  const status = resource.data;
  const usable = status !== null && !resource.outdated;
  const answering = usable ? status.order.filter((provider) => status.providers[provider]) : [];
  const description = !usable
    ? undefined
    : answering.length === 0
      ? status.order
          .map((provider) => `${NAMES[provider]}: ${reason(status.issues?.[provider])}`)
          .join(" · ")
      : answering.length > 1
        ? t("{p0} answers. {p1} takes over when it cannot.", {
            p0: NAMES[answering[0]],
            p1: NAMES[answering[1]],
          })
        : t("{p0} answers.", { p0: NAMES[answering[0]] });
  return (
    <Row label={t("Web search")} description={description} stacked={!usable}>
      {!usable || resource.problem ? <ConnectionState resource={resource} /> : null}
      {usable ? (
        <div className={styles.actions}>
          <StatusText tone={answering.length ? "done" : "needs-you"}>
            {answering.length ? t("Ready") : t("Unavailable")}
          </StatusText>
          {answering.length ? null : (
            <Button type="button" size="sm" onClick={onOpenProviders}>
              {t("Open settings")}
            </Button>
          )}
        </div>
      ) : null}
    </Row>
  );
}
