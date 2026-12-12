import { useQueries } from "@tanstack/react-query";
import {
  useForegroundQueryFamilyPolling,
  useQueryVisible,
} from "../../../../shared/hooks/useQueryVisible";
import { t, useLocale } from "../../../../shared/i18n";
import type { ModelRoutingRole } from "../../../../shared/model/host-contracts/model-routing";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { Group } from "../../../../shared/ui/settings";
import type { OrderDraft } from "../../model/modelRoutingDraft";
import {
  effectiveRoleChoice,
  MODEL_ROLE_GROUPS,
  MODEL_ROLE_METADATA,
  modelRoleGroupLabel,
  modelRoleLabel,
} from "../../model/modelRoutingRoles";
import {
  MODEL_ROUTING_PREVIEW_POLL_MS,
  modelRoutingPreviewOptions,
} from "../../model/useModelRoutingPreview";
import { ModelRoleRow } from "./ModelRoleRow";
import { waitsForModel, type RolePreview } from "./ModelRolePreview";

const sameRoutingStructure = (a: OrderDraft["routing"], b: OrderDraft["routing"]) =>
  JSON.stringify([a.entries, a.pools]) === JSON.stringify([b.entries, b.pools]);

/**
 * Column labels aligned with ModelRoleRow so job name, resolved model/account, selection rule
 * and helper automatic switches read clearly without repeating labels on every row.
 */
function ModelRolesHeader({
  helper,
  anyCustom,
  showPreview,
}: {
  helper: boolean;
  anyCustom: boolean;
  showPreview: boolean;
}) {
  return (
    <div
      {...surfaceAttributes(
        { frame: "pane", edge: "block-end" },
        "flex items-center gap-x-6 px-4 py-1.5",
      )}
    >
      <span className="flex min-w-0 flex-1 items-center gap-x-4">
        <Text
          as="span"
          size="caption"
          tone="muted"
          className="w-44 max-w-full shrink-0 @max-[47rem]/settings-group:w-auto"
        >
          {t("Job")}
        </Text>
        {showPreview ? (
          <Text
            as="span"
            size="caption"
            tone="muted"
            className="min-w-0 flex-1 @max-[47rem]/settings-group:hidden"
          >
            {t("Now uses")}
          </Text>
        ) : null}
      </span>
      {helper ? (
        <span className="flex shrink-0 items-center justify-end gap-3">
          {anyCustom ? (
            <Text
              as="span"
              size="caption"
              tone="muted"
              className="text-end @max-[35rem]/settings-group:hidden"
            >
              {t("Model choice")}
            </Text>
          ) : null}
          <Text as="span" size="caption" tone="muted" className="text-end">
            {t("Automatic")}
          </Text>
        </span>
      ) : (
        <Text as="span" size="caption" tone="muted" className="shrink-0 text-end">
          {t("Model choice")}
        </Text>
      )}
    </div>
  );
}

export type ModelRolesGroupsProps = {
  /** The Host whose routing is edited. */
  machineId: string;
  /** The Background work draft; jobs, models and groups save together. */
  draft: OrderDraft;
  /** Version of the saved document the Host resolves against. */
  savedVersion: number;
  /** The saved document's routing; previews are read while the draft's models and groups equal it. */
  saved: OrderDraft["routing"];
  disabled: boolean;
  onChange: (draft: OrderDraft) => void;
};

/**
 * Settings > Models > Background work > Who uses what. Reads groups from the same draft as
 * the model list, so a group made a moment ago is already a choice here.
 */
export function ModelRolesGroups({
  machineId,
  draft,
  savedVersion,
  saved,
  disabled,
  onChange,
}: ModelRolesGroupsProps) {
  useLocale();
  const { roles, pools, entries } = draft.routing;
  // The Host resolves any job choice against the saved models and groups, so an edited job still
  // gets its own answer while only job choices changed; edits elsewhere make the answer unknown.
  const orderReady = entries.length > 0 && sameRoutingStructure(draft.routing, saved);
  const visible = useQueryVisible();
  // One read for the whole list, so a single notice can speak for every job that would wait.
  const previews = useQueries({
    queries: MODEL_ROLE_METADATA.map((item) => {
      const choice = effectiveRoleChoice(roles, item.role);
      return {
        ...modelRoutingPreviewOptions(
          machineId,
          ["model-routing-role-preview", machineId, item.role, choice, savedVersion],
          { role: item.role, choice },
        ),
        enabled: visible && orderReady && !!choice && choice.kind !== "fixed",
      };
    }),
  });
  useForegroundQueryFamilyPolling(
    ["model-routing-role-preview", machineId],
    MODEL_ROUTING_PREVIEW_POLL_MS,
    { enabled: orderReady },
  );
  const previewOf = (role: ModelRoutingRole): RolePreview | undefined => {
    const query = previews[MODEL_ROLE_METADATA.findIndex((item) => item.role === role)];
    const choice = effectiveRoleChoice(roles, role);
    if (!orderReady || !choice || choice.kind === "fixed" || !query) return undefined;
    return { data: query.data, isError: query.isError };
  };
  const anyWaits = MODEL_ROLE_METADATA.some((item) =>
    waitsForModel(previewOf(item.role), item.role.startsWith("text.")),
  );
  const anyFailed = MODEL_ROLE_METADATA.some((item) => previewOf(item.role)?.isError);
  return (
    <>
      {anyWaits ? (
        <InlineMessage tone="warning">
          {t("No eligible model right now. Runs wait until one is available.")}
        </InlineMessage>
      ) : null}
      {anyFailed ? (
        <InlineMessage tone="neutral" icon={null}>
          {t("Current model could not be checked. You can still edit this choice.")}
        </InlineMessage>
      ) : null}
      {MODEL_ROLE_GROUPS.map((group) => {
        const items = MODEL_ROLE_METADATA.filter((item) => item.group === group);
        const helperGroup = group === "Helper models";
        const anyCustom =
          helperGroup && items.some((item) => Boolean(effectiveRoleChoice(roles, item.role)));
        const showPreview =
          orderReady &&
          items.some((item) => {
            const choice = effectiveRoleChoice(roles, item.role);
            return Boolean(choice && choice.kind !== "fixed");
          });
        return (
          <Group key={group} title={modelRoleGroupLabel(group)} layout="full">
            <ModelRolesHeader
              helper={helperGroup}
              anyCustom={anyCustom}
              showPreview={showPreview}
            />
            {items.map((item) => (
              <ModelRoleRow
                key={item.role}
                role={item.role}
                label={modelRoleLabel(item.labelKey)}
                pools={pools}
                seed={entries[0]}
                preview={previewOf(item.role)}
                choice={effectiveRoleChoice(roles, item.role)}
                disabled={disabled}
                onChange={(choice) => {
                  const next = { ...roles };
                  if (!choice || (choice.kind === "order" && !item.role.startsWith("text.")))
                    delete next[item.role];
                  else next[item.role] = choice;
                  onChange({ ...draft, routing: { ...draft.routing, roles: next } });
                }}
              />
            ))}
          </Group>
        );
      })}
    </>
  );
}
