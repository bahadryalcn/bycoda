import { useId, useRef, useState } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ContinuousList } from "../../../shared/ui/ContinuousList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { errorText } from "../../../shared/lib/errors";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { Text } from "../../../shared/ui/Text";
import { Group, Row } from "../../../shared/ui/settings";
import type { McpConnectionCheck as ConnectionCheck } from "../model/mcp";

export function McpConnectionCheck({
  check,
  previous,
  disabled,
  disabledReason,
}: {
  check: () => Promise<ConnectionCheck>;
  previous?: ConnectionCheck;
  disabled: boolean;
  disabledReason?: string;
}) {
  const t = useT();
  const format = useFormat();
  const listKey = useId();
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  const result = pending ? undefined : previous;
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const verified = result && !("failed" in result) && error === null ? result : undefined;
  const reason = result && "failed" in result ? result.reason : undefined;
  const recovery =
    reason === "sign-in"
      ? t("Sign in to this server, then test again.")
      : reason === "credentials"
        ? t("Update the saved credentials, then test again.")
        : reason === "forbidden"
          ? t("Check whether the connected account has access to this server.")
          : reason === "timeout"
            ? t("The server timed out. Check its connection, then test again.")
            : t("Check the server command or URL, then test again.");
  const filter = query.trim().toLocaleLowerCase();
  const tools = [...new Set(verified?.tools)].filter((tool) =>
    tool.toLocaleLowerCase().includes(filter),
  );

  async function testConnection() {
    if (running.current || disabled) return;
    running.current = true;
    setPending(true);
    setError(null);
    try {
      await check();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  return (
    <Group
      title={t("Connection")}
      feedback={
        error !== null || (result && "failed" in result) ? (
          <InlineError details={error || undefined}>{recovery}</InlineError>
        ) : undefined
      }
    >
      <Row
        label={pending ? t("Checking…") : result ? t("Last checked") : t("Not checked")}
        description={
          result
            ? format.formatDate(result.checkedAt, { dateStyle: "medium", timeStyle: "short" })
            : undefined
        }
        descriptionVisible
      >
        <Button
          size="sm"
          variant="secondary"
          loading={pending}
          disabled={disabled}
          disabledReason={disabledReason}
          onClick={() => void testConnection()}
        >
          {t("Test connection")}
        </Button>
      </Row>
      {verified ? (
        <Disclosure summary={t("Tools")} count={verified.toolCount} variant="row">
          <div className="grid gap-2 px-3 pb-3">
            <SearchInput
              appearance="field"
              aria-label={t("Search")}
              type="search"
              placeholder={t("Search")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {tools.length ? (
              <ContinuousList
                items={tools}
                stateKey={listKey}
                itemKey={(tool) => tool}
                estimateSize={30}
                label={t("Tools")}
                rowAppearance="settings"
                renderItem={(tool) => (
                  <Text as="div" truncate className="px-3 py-1">
                    {tool}
                  </Text>
                )}
              />
            ) : (
              <EmptyState
                size="inline"
                kind="filtered"
                description={t("No results")}
                onReset={() => setQuery("")}
              />
            )}
          </div>
        </Disclosure>
      ) : null}
    </Group>
  );
}
