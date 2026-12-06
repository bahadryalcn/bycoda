import { useState } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { Select } from "../../../shared/ui/Select";
import { Text } from "../../../shared/ui/Text";
import { Group, Row, SettingsFeedback } from "../../../shared/ui/settings";
import type { McpBuiltInSession } from "../model/mcp";

export function McpBuiltInTools({
  sessions,
  pending,
}: {
  sessions: McpBuiltInSession[] | undefined;
  pending: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const [sessionId, selectSession] = useState("");
  const selected = sessions?.find((session) => session.id === sessionId) ?? sessions?.[0];
  const groups = [
    {
      group: "conversation",
      label: t("Conversation tools"),
      permission: t("Project conversation access"),
    },
    { group: "runtime-logs", label: t("Runtime logs"), permission: t("Project log read access") },
    {
      group: "social",
      label: t("Social media"),
      permission: t("Project Social access. Sends require approval or an active rule."),
    },
  ] as const;

  return (
    <Group
      title={t("Built-in bycoda tools")}
      feedback={
        pending ? (
          <SettingsFeedback state="loading">{t("Checking session attachments…")}</SettingsFeedback>
        ) : !selected ? (
          <SettingsFeedback state={sessions ? "empty" : "warning"}>
            {sessions
              ? t("No MCP attachments observed on this computer yet.")
              : t("Session attachment status is unavailable.")}
          </SettingsFeedback>
        ) : undefined
      }
    >
      {selected ? (
        <>
          <Row label={t("Conversation")}>
            <Select
              hideLabel
              label={t("Conversation")}
              value={selected.id}
              options={sessions?.map(({ id, title }) => ({ value: id, label: title || id })) ?? []}
              onValueChange={selectSession}
            />
          </Row>
          {groups.map(({ group, label, permission }) => {
            const evidence = selected.groups.find((value) => value.group === group);
            const verifiedAt = evidence?.verifiedAt;
            const status = evidence?.attached
              ? t("Attached")
              : verifiedAt != null
                ? t("Detached")
                : t("Unverified");
            return (
              <Row key={group} label={label} description={permission} descriptionVisible>
                <Text as="span" size="caption" tone="secondary">
                  {verifiedAt == null
                    ? status
                    : t("{p0} · Last verified {p1}", {
                        p0: status,
                        p1: format.formatDate(verifiedAt, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        }),
                      })}
                </Text>
              </Row>
            );
          })}
        </>
      ) : null}
    </Group>
  );
}
