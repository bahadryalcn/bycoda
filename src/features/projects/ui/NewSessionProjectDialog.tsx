import { useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { projectKey, projectName, sameProjectPath } from "../../../shared/lib/paths";
import { StandaloneChat } from "../../../shared/ui/icons";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal } from "../../../shared/ui/Modal";
import { PopoverSearchHeader } from "../../../shared/ui/PopoverSearchHeader";
import { ShortcutKbd } from "../../../shared/ui/ShortcutKbd";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { PickerList, filterPickerOptions, usePickerList } from "../../../shared/ui/picker";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { useProjectPlaces } from "../hooks/useProjectPlaces";
import { useTabGroupLogos } from "../hooks/useTabGroupLogos";
import { type RecentProject } from "../model/recents";
import { projectDisplayNameFrom, useProjectLabels } from "../model/projectNames";
import { PROJECT_WINDOW_THRESHOLD, ProjectOptionIcon } from "./ProjectOptionIcon";
import {
  resolveTabGroupColor,
  resolveTabGroupMascot,
  useTabGroupColors,
  useTabGroupCustomColors,
  useTabGroupMascots,
} from "../../workspace/model/tabGroups";

/** Sentinel cwd for a session without a project; see `useNewSessionActions`. */
const NO_PROJECT_CWD = "~";

async function runPick(
  path: string,
  onPick: (path: string) => void | Promise<void>,
  onClose: () => void,
  setError: (message: string) => void,
  settle: () => void,
) {
  try {
    await onPick(path);
    onClose();
  } catch (reason) {
    setError(errorText(reason));
  } finally {
    settle();
  }
}

/** An explicit project choice, including the current project, before creating a chat. */
export function NewSessionProjectDialog({
  projects,
  currentProject,
  onPick,
  onClose,
}: {
  projects: readonly RecentProject[];
  currentProject?: string;
  onPick: (path: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const logos = useTabGroupLogos();
  const labels = useProjectLabels();
  const colors = useTabGroupColors();
  const customColors = useTabGroupCustomColors();
  const mascots = useTabGroupMascots();
  const places = useProjectPlaces(projects.map(({ path }) => path));
  const choices = [
    {
      value: NO_PROJECT_CWD,
      title: t("No project"),
      icon: <StandaloneChat className="icon-sm" />,
      disabled: busy,
    },
    ...projects.map(({ path }) => {
      const key = projectKey(path);
      const seed = projectName(path);
      const title = projectDisplayNameFrom(path, labels);
      const parsed = parseRemotePath(path);
      const place = places.placeOf(path);
      const folderPath = parsed ? parsed.hostPath : path;
      const isCurrent = Boolean(
        currentProject &&
        currentProject !== NO_PROJECT_CWD &&
        sameProjectPath(path, currentProject),
      );
      return {
        value: path,
        title,
        description: [isCurrent ? t("Current") : null, place.computer, folderPath]
          .filter(Boolean)
          .join(" · "),
        icon: (
          <ProjectOptionIcon
            project={key}
            seed={seed}
            logos={logos}
            mascot={resolveTabGroupMascot(key, mascots)}
            color={resolveTabGroupColor(key, colors, customColors, seed)}
          />
        ),
        disabled: busy,
      };
    }),
  ];
  const pick = async (path: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    await runPick(path, onPick, onClose, setError, () => {
      pending.current = false;
      setBusy(false);
    });
  };
  const picker = usePickerList({
    options: filterPickerOptions(choices, query, undefined, ({ value }) => {
      if (value === NO_PROJECT_CWD) return undefined;
      const parsed = parseRemotePath(value);
      const place = places.placeOf(value);
      return `${place.computer} ${parsed ? parsed.hostPath : value}`;
    }),
    value: null,
    onChange: (path) => void pick(path),
    loop: true,
    resetKey: query,
  });
  // The "No project" option is always listed, so an empty list only means the
  // query matched nothing; "No projects yet" would be false here.
  return (
    <Modal
      padding="none"
      title={t("New session in")}
      size="lg"
      motion="none"
      onClose={() => {
        if (!pending.current) onClose();
      }}
      initialFocus="input"
    >
      <div className="flex min-h-0 flex-col">
        <div className="flex min-h-0 flex-col p-2">
          <PopoverSearchHeader
            label={t("Search projects")}
            value={query}
            onValueChange={setQuery}
            disabled={busy}
            {...picker.searchProps}
          />
          <PickerList
            label={t("New session in")}
            controller={picker}
            query={query}
            checkPlacement="none"
            disabled={busy}
            loading={busy}
            loadingLabel={t("Creating session…")}
            error={
              error ? (
                <InlineError inset="row" details={error}>
                  {t("Could not create session.")}
                </InlineError>
              ) : null
            }
            emptyLabel={t("No projects found")}
            windowed={projects.length > PROJECT_WINDOW_THRESHOLD}
            className="max-h-[min(420px,56vh)]"
          />
        </div>
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "top" },
            "flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2",
          )}
        >
          <span className="inline-flex items-center gap-1">
            <ShortcutKbd size="xs">↑</ShortcutKbd>
            <ShortcutKbd size="xs">↓</ShortcutKbd>
            <Text as="span" size="caption" tone="muted">
              {t("Navigate")}
            </Text>
          </span>
          <span className="inline-flex items-center gap-1">
            <ShortcutKbd size="xs">Enter</ShortcutKbd>
            <Text as="span" size="caption" tone="muted">
              {t("Select")}
            </Text>
          </span>
          <span className="inline-flex items-center gap-1">
            <ShortcutKbd size="xs">Esc</ShortcutKbd>
            <Text as="span" size="caption" tone="muted">
              {t("Close")}
            </Text>
          </span>
        </div>
      </div>
    </Modal>
  );
}
