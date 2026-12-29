import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { HARNESSES, HARNESS_TITLE, type HarnessId } from "../../../shared/model/harnessIdentity";
import { useFormat, useT } from "../../../shared/i18n";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Modal } from "../../../shared/ui/Modal";
import { Select } from "../../../shared/ui/Select";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { DataTable, DataTableRow } from "../../../shared/ui/SortableDataTable";
import { Text } from "../../../shared/ui/Text";
import { loadSkillStartCosts, presentSkillStartCost } from "../model/skillStartCosts";

type CostMachine = { environmentId: string; name: string; cwd: string };

export function SkillStartCostDialog({
  localCwd,
  machines,
  projectMachine,
  onClose,
}: {
  localCwd: string;
  machines: readonly CostMachine[];
  projectMachine: string | undefined;
  onClose: () => void;
}) {
  const t = useT();
  const [machineId, setMachineId] = useState(projectMachine ?? "");
  const [provider, setProvider] = useState<HarnessId>(HARNESSES[0]);
  const machine = machines.find((row) => row.environmentId === machineId);
  const cwd = machine ? machine.cwd : localCwd;
  return (
    <Modal
      title={t("Skill start cost")}
      description={t(
        "Estimate from installed skill descriptions. Actual startup usage depends on the provider.",
      )}
      size="md"
      onClose={onClose}
    >
      <div className="grid gap-3">
        <div className="flex flex-wrap gap-3">
          {machines.length ? (
            <Select
              label={t("Machine")}
              value={machine?.environmentId ?? ""}
              options={[
                { value: "", label: t("This computer") },
                ...machines.map(({ environmentId, name }) => ({
                  value: environmentId,
                  label: name,
                })),
              ]}
              onValueChange={setMachineId}
            />
          ) : null}
          <Select
            label={t("Provider")}
            value={provider}
            options={HARNESSES.map((id) => ({ value: id, label: HARNESS_TITLE[id] }))}
            onValueChange={(value) => setProvider(value as HarnessId)}
          />
        </div>
        <SkillStartCostMeasurement
          key={JSON.stringify([machine?.environmentId, cwd])}
          cwd={cwd}
          machineId={machine?.environmentId}
          provider={provider}
        />
      </div>
    </Modal>
  );
}

function SkillStartCostMeasurement({
  cwd,
  machineId,
  provider,
}: {
  cwd: string;
  machineId?: string;
  provider: HarnessId;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const measurement = useQuery({
    queryKey: ["skill-start-cost", machineId, cwd],
    queryFn: () => loadSkillStartCosts(cwd, machineId),
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  if (measurement.isError && !measurement.isFetching)
    return (
      <InlineError
        action={{
          label: t("Retry"),
          onClick: () => {
            void measurement.refetch().catch(() => undefined);
          },
        }}
      >
        {t("Could not measure skill descriptions on this machine.")}
      </InlineError>
    );
  if (measurement.isFetching)
    return (
      <SkeletonList
        rows={4}
        lines={1}
        trailing="text"
        density="compact"
        label={t("Measuring skill descriptions…")}
      />
    );
  const row = measurement.data?.find((cost) => cost.provider === provider);
  if (!row)
    return <EmptyState size="inline" description={t("No eligible skill descriptions found.")} />;

  const cost = presentSkillStartCost(row);
  const certainty = {
    controlled: t("bycoda passes explicit skill paths when restrictions apply."),
    observed: t("The adapter can observe a skill catalog. Startup context is unverified."),
    unknown: t("This adapter cannot verify which skills the provider loads at startup."),
  }[cost.certainty];
  return (
    <>
      <DescriptionList size="sm">
        <DescriptionItem term={t("Eligible skills")}>
          {formatNumber(cost.skills.length)}
        </DescriptionItem>
        <DescriptionItem term={t("Description characters")}>
          {formatNumber(cost.descriptionCharacters)}
        </DescriptionItem>
        <DescriptionItem term={t("Estimated tokens")}>
          {formatNumber(cost.estimatedTokens)}
        </DescriptionItem>
        <DescriptionItem term={t("Startup visibility")}>{certainty}</DescriptionItem>
      </DescriptionList>
      {provider === "grok" || provider === "antigravity" ? (
        <Text size="caption" tone="muted">
          {t("Personal-folder visibility assumes the default account.")}
        </Text>
      ) : null}
      {cost.truncated ? (
        <InlineMessage tone="warning">
          {t("Partial estimate. Some skill metadata was omitted.")}
        </InlineMessage>
      ) : null}
      {cost.skills.length ? (
        <DataTable
          caption={t("Skill descriptions by size")}
          headers={[{ label: t("Skill") }, { label: t("Description characters") }]}
        >
          {cost.skills.map((skill) => (
            <DataTableRow
              key={skill.name}
              cells={[
                <Text key="name" wrap="anywhere">
                  {skill.name}
                </Text>,
                formatNumber(skill.descriptionCharacters),
              ]}
            />
          ))}
        </DataTable>
      ) : (
        <EmptyState size="inline" description={t("No eligible skill descriptions found.")} />
      )}
    </>
  );
}
