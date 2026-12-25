import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { Row } from "../../../shared/ui/settings";
import { toast } from "../../../shared/ui/ToastRegion";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import { clearMemberHelpers, memberHelpers, restoreMemberHelpers } from "../model/memberHelpers";
import {
  defaultsTargetLabel,
  visibleDefaultsTargetsLabel,
  type DefaultsTarget,
} from "../model/providerDefaultsDraft";

/**
 * Says how many projects keep helpers of their own, so the rows below do not reach them, and puts
 * all of them back on the shown group's (or All projects') helpers. Renders nothing without one.
 */
export function MemberHelpersRow({ target }: { target: DefaultsTarget }) {
  useLocale();
  const lock = useLockSnapshot();
  const { confirm, dialog } = useConfirm();
  const members = memberHelpers(target, lock);
  const projects = Object.keys(members);
  if (!projects.length) return dialog;
  const reset = async () => {
    const accepted = await confirm({
      title: t("Reset helpers in these projects?"),
      message: t(
        "Their subagents, advisor and effort limit follow {p0} again. Other project settings stay.",
        { p0: defaultsTargetLabel(target) },
      ),
      details: visibleDefaultsTargetsLabel(
        projects.map((path) => ({ kind: "project", path })),
        lock,
      ),
      confirmLabel: t("Reset"),
      danger: false,
    });
    if (!accepted) return;
    const outcome = clearMemberHelpers(members);
    if (outcome.state !== "saved") {
      toast.show({ tone: "danger", message: outcome.message });
      return;
    }
    toast.show({
      tone: "success",
      message: t("The projects follow {p0} again.", { p0: defaultsTargetLabel(target) }),
      action: {
        label: t("Undo"),
        onClick: () => {
          const undone = restoreMemberHelpers(members);
          if (undone.state !== "saved") toast.show({ tone: "danger", message: undone.message });
        },
      },
    });
  };
  return (
    <>
      <Row
        label={t("Projects with their own helpers: {p0}", { p0: projects.length })}
        description={t(
          "They keep their own subagents, advisor or effort limit, so changes here do not reach them.",
        )}
        descriptionVisible
      >
        <Button size="sm" onClick={() => void reset()}>
          {t("Reset")}
        </Button>
      </Row>
      {dialog}
    </>
  );
}
