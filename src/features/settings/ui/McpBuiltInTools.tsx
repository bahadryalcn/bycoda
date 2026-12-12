import { useState } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Select } from "../../../shared/ui/Select";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Text } from "../../../shared/ui/Text";
import { Row, SettingsFeedback } from "../../../shared/ui/settings";
import type { McpBuiltInSession } from "../model/mcp";

/**
 * Collapsible diagnostic history of which built-in bycoda MCP tool groups
 * were observed as attached in recent conversations.
 */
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
    <Disclosure
      variant="card"
      chevron="end"
      bodyDividers="card"
      summary={t("Built-in tool history")}
      count={sessions?.length ? sessions.length : undefined}
      countLabel={
        sessions?.length ? t("{p0} recent conversations", { p0: sessions.length }) : undefined
      }
    >
      {pending ? (
        <div className="px-3.5 py-2.5">
          <SkeletonList
            rows={4}
            lines={1}
            trailing="text"
            density="comfortable"
            seed={3}
            label={t("Checking session attachments…")}
          />
        </div>
      ) : !selected ? (
        <div className="px-3.5 py-2.5">
          <SettingsFeedback state={sessions ? "empty" : "warning"}>
            {sessions
              ? t("No MCP attachments observed on this computer yet.")
              : t("Session attachment status is unavailable.")}
          </SettingsFeedback>
        </div>
      ) : (
        <>
          <Row label={t("Recent conversation")}>
            <Select
              hideLabel
              label={t("Recent conversation")}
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
              <Row key={group} label={label} info={permission}>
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
      )}
    </Disclosure>
  );
}
