import { useRef } from "react";
import { useFormat, useT } from "../../../../shared/i18n";
import {
  MODEL_ROUTING_MAX_POOLS,
  type ModelRoutingPool,
} from "../../../../shared/model/host-contracts/model-routing";
import { modelRoutingPoolEntryIds } from "../../../../shared/model/modelRoutingPools";
import { Button } from "../../../../shared/ui/Button";
import { Badge } from "../../../../shared/ui/Badge";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { TextField } from "../../../../shared/ui/TextField";
import { Trash2 } from "../../../../shared/ui/icons";
import { Group } from "../../../../shared/ui/settings";
import { nextOrderPoolName, removeOrderPool, type OrderDraft } from "../../model/modelRoutingDraft";
import { PoolMembers } from "./PoolMembers";

/**
 * Every group open at once: its name, model count and delete on one line, then its models.
 * Each model carries its own effort and speed for runs on this group.
 */
export function ModelOrderPools({
  draft,
  onChange,
  onEdit,
}: {
  draft: OrderDraft;
  onChange: (draft: OrderDraft) => void;
  onEdit: (operation: (draft: OrderDraft) => OrderDraft) => void;
}) {
  const t = useT();
  const format = useFormat();
  const newGroup = useRef<string | null>(null);
  const { entries, pools } = draft.routing;
  // A group is only a draft edit until Save and Discard reverts it, so removing needs no confirmation.
  const removePool = (pool: ModelRoutingPool) =>
    onEdit((current) => removeOrderPool(current, pool.id));
  const rename = (pool: ModelRoutingPool, name: string) =>
    onChange({
      ...draft,
      routing: {
        ...draft.routing,
        pools: pools.map((candidate) =>
          candidate.id === pool.id ? { ...candidate, name } : candidate,
        ),
      },
    });
  return (
    <Group
      title={t("Groups")}
      layout="full"
      action={
        <Button
          size="sm"
          disabled={!entries.length || pools.length >= MODEL_ROUTING_MAX_POOLS}
          disabledReason={
            !entries.length
              ? t("Add a model first.")
              : pools.length >= MODEL_ROUTING_MAX_POOLS
                ? t("The group limit is reached.")
                : undefined
          }
          onClick={() => {
            const id = crypto.randomUUID();
            newGroup.current = id;
            onChange({
              ...draft,
              routing: {
                ...draft.routing,
                pools: [
                  ...pools,
                  {
                    id,
                    name: nextOrderPoolName(pools, t("New group")),
                    entryIds: [entries[0]!.id],
                  },
                ],
              },
            });
          }}
        >
          {t("New group")}
        </Button>
      }
    >
      <div {...surfaceAttributes({ dividers: "card" })}>
        {!pools.length && (
          <EmptyState
            size="inline"
            title={t("No groups")}
            description={
              entries.length
                ? t("A job set to a group tries its models in order.")
                : t("Add a model in Models & order first.")
            }
            showDescription
          />
        )}
        {pools.map((pool) => {
          const name = pool.name || t("Unnamed group");
          const count = modelRoutingPoolEntryIds(pools, pool.id).length;
          return (
            <section key={pool.id} aria-label={name} className="flex flex-col gap-1 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <div className="max-w-64 min-w-0 flex-1">
                  <TextField
                    ref={(input) => {
                      if (!input || newGroup.current !== pool.id) return;
                      newGroup.current = null;
                      input.focus();
                      input.select();
                    }}
                    label={t("Group name")}
                    hideLabel
                    fieldSize="sm"
                    maxLength={80}
                    value={pool.name}
                    onChange={(event) => rename(pool, event.currentTarget.value)}
                  />
                </div>
                <Badge size="sm" className="shrink-0 whitespace-nowrap">
                  {count === 1
                    ? t("1 model")
                    : t("{p0} models", { p0: format.formatNumber(count) })}
                </Badge>
                <Button
                  iconOnly
                  variant="ghost"
                  size="sm"
                  label={t("Delete group {p0}", { p0: name })}
                  className="ms-auto shrink-0"
                  onClick={() => removePool(pool)}
                >
                  <Trash2 className="icon-sm" />
                </Button>
              </div>
              <PoolMembers draft={draft} pool={pool} onEdit={onEdit} />
            </section>
          );
        })}
      </div>
    </Group>
  );
}
