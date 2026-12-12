import { Heading } from "../../../shared/ui/Heading";
import { WorkStart } from "../public/WorkStart";
import { useT } from "../../../shared/i18n";

/** The three shortcuts are presets of one composer, not separate creation flows. */
export function TasksEmptyState({
  onCreate,
  disabled,
  epicDisabled,
  onCreateEpic,
  onCreateRepeat,
}: {
  onCreate: () => void;
  disabled: boolean;
  epicDisabled: boolean;
  onCreateEpic: () => void;
  onCreateRepeat?: () => void;
}) {
  const t = useT();
  const options = [
    {
      kind: "task",
      description: t("Create a task to hand work to an agent."),
      label: t("New work"),
      action: onCreate,
      disabled,
    },
    {
      kind: "plan",
      description: t("Split a goal into tasks and review the plan."),
      label: t("New epic"),
      action: onCreateEpic,
      disabled: epicDisabled,
    },
    {
      kind: "repeat",
      description: t("Run work on a schedule or after an event."),
      label: t("New automation"),
      action: onCreateRepeat,
      disabled,
    },
  ] as const;
  return (
    <section
      data-kind="empty"
      className="m-auto flex w-full max-w-3xl shrink-0 flex-col gap-5 py-6"
    >
      <div className="text-center">
        <Heading size="heading">{t("What should get done?")}</Heading>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3">
        {options.map(({ kind, description, label, action, disabled: blocked }) =>
          action ? (
            <WorkStart
              key={kind}
              kind={kind}
              choice
              label={label}
              description={description}
              onClick={action}
              disabled={blocked}
              disabledReason={
                disabled
                  ? t("Wait for the current operation to finish")
                  : t("Update this project's Host to create work from here.")
              }
            />
          ) : null,
        )}
      </div>
    </section>
  );
}
