import { useState } from "react";
import type { IntegrationPageLink } from "../../../shared/model/integrationLinks";
import { useT } from "../../../shared/i18n";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import { Button } from "../../../shared/ui/Button";
import { Heading } from "../../../shared/ui/Heading";
import { InlineError } from "../../../shared/ui/InlineError";
import { ExternalLink } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";

export function IntegrationPageDocument({ target }: { target: IntegrationPageLink }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col gap-3 overflow-auto px-4 py-3">
      <Heading size="section">{target.label}</Heading>
      <Text as="p" tone="secondary" size="secondary" className="wrap-anywhere">
        {target.url}
      </Text>
      <Button
        variant="secondary"
        className="self-start"
        onClick={() => {
          setFailed(false);
          openUrlSafely(target.url, () => setFailed(true));
        }}
      >
        <ExternalLink className="icon-sm" />
        {t("Open in browser")}
      </Button>
      {failed ? <InlineError>{t("Could not open the link. Try again.")}</InlineError> : null}
    </section>
  );
}
