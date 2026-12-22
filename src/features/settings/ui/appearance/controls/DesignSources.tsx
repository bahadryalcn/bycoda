import { invoke } from "@tauri-apps/api/core";
import { t } from "../../../../../shared/i18n";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { projectKey } from "../../../../../shared/lib/paths";
import { Button } from "../../../../../shared/ui/Button";
import { InfoPopover } from "../../../../../shared/ui/InfoPopover";
import {
  pickAndSaveChatBackground,
  validateChatBackgroundMedia,
} from "../../../../projects/public/chatBackground";
import { loadProjectChatBackgroundSettings } from "../../../../projects/public/projectChatBackground";
import { loadChatBackgroundPath } from "../../../model/appearance";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import type { DesignDraft, DesignKind } from "../../../model/designs";
import { authoredSceneSource } from "../../../model/designSource";
import { loadLanternRelayExample } from "../../../runtime/createDesign";

async function readSource(path: string) {
  return authoredSceneSource(await invoke<string>("read_chat_background_html", { path }));
}

async function importedDraft(): Promise<DesignDraft | null> {
  const path = await pickAndSaveChatBackground();
  if (!path) return null;
  await validateChatBackgroundMedia(path);
  const html = chatBackgroundKind(path) === "html";
  return {
    kind: html ? "scene" : "image",
    name: t("Imported background"),
    prompt: "",
    path,
    look: { image: { ...captureAppearanceSnapshot().image!, effect: "none" } },
    ...(html ? { source: await readSource(path) } : {}),
  };
}

async function currentDraft(kind: DesignKind, project?: string): Promise<DesignDraft> {
  const look = captureAppearanceSnapshot();
  if (kind === "motion")
    return {
      kind,
      name: t("Motion preset"),
      prompt: "",
      look: { motion: look.motion, live: look.live, working: look.working },
    };
  const override = project ? loadProjectChatBackgroundSettings(projectKey(project)) : null;
  const path = override?.path ?? loadChatBackgroundPath();
  if (!path) throw new Error(t("Create or import a background first."));
  const html = chatBackgroundKind(path) === "html";
  return {
    kind: html ? "scene" : "image",
    name: t("My background"),
    prompt: "",
    path,
    look: {
      image: {
        ...look.image!,
        ...(override
          ? {
              scope: override.scope,
              emptyOpacity: override.emptyOpacity,
              sessionOpacity: override.sessionOpacity,
              effect: override.effect,
            }
          : {}),
      },
    },
    ...(html ? { source: await readSource(path) } : {}),
  };
}

/** Starting points that need no model: the design in use, a file, or the bundled example. */
export function DesignSources({
  kind,
  project,
  working,
  perform,
  openDesign,
}: {
  kind: DesignKind;
  /** Set when backgrounds go to this project instead of the app. */
  project?: string;
  working: boolean;
  perform: (action: () => Promise<unknown>) => Promise<void>;
  openDesign: (draft: DesignDraft) => Promise<void>;
}) {
  const waitReason = working ? t("Wait for the current action to finish.") : undefined;
  const open = (load: () => Promise<DesignDraft | null>) =>
    void perform(async () => {
      const next = await load();
      if (next) await openDesign(next);
    });
  return (
    <div className="design-studio-actions">
      <Button
        size="sm"
        variant="ghost"
        disabled={working}
        disabledReason={waitReason}
        onClick={() => open(() => currentDraft(kind, project))}
      >
        {t("Use current design")}
      </Button>
      {kind === "scene" ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={working}
          disabledReason={waitReason}
          onClick={() => open(loadLanternRelayExample)}
        >
          {t("Try Lantern Relay")}
        </Button>
      ) : null}
      {kind === "motion" ? null : (
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={working}
            disabledReason={waitReason}
            onClick={() => open(importedDraft)}
          >
            {t("Import background")}
          </Button>
          <InfoPopover>{t("Import images, videos or self-contained HTML.")}</InfoPopover>
        </>
      )}
    </div>
  );
}
