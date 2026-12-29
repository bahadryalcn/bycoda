import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { localHostIdentity, subscribeLocalHost } from "../../../connections/public/localHost";
import { StudioSettingsSection } from "../../../studio";
import { socialQueryScope } from "../../model/socialQuery";
import { AccountSets } from "../accounts/publishing/AccountSets";
import { MediaLibrary } from "../accounts/publishing/MediaLibrary";
import { Signatures } from "../accounts/publishing/Signatures";
import { kitErrorText, kitKey } from "../content/useContentKit";
import { PostsActions } from "../posts/PostsActions";
import type { SocialPostsTarget, SocialScreenProps } from "../shell/screens";
import { ClipForm, useClipForms } from "../studio/ClipForm";
import { ClipJobList } from "../studio/ClipJobList";
import { clipJobActive } from "../studio/clipsModel";
import { useClipJobs } from "../studio/useClipJobs";

export type LibrarySection = NonNullable<SocialPostsTarget["librarySection"]>;

const SECTIONS: readonly LibrarySection[] = ["media", "clips", "signatures", "sets"];

function targetLibrarySection(target: unknown): LibrarySection | undefined {
  if (!target || typeof target !== "object" || !("librarySection" in target)) return undefined;
  const section = (target as SocialPostsTarget).librarySection;
  return section && SECTIONS.includes(section) ? section : undefined;
}

/**
 * Posts > Library: Media (with Google AI collapsed below), Clips, Signatures and Account sets.
 * Uses the full pane width so content aligns with PostsActions on the right edge.
 */
export function LibraryScreen({
  client,
  machineId,
  projectId,
  projects = [],
  shellState,
  active,
  target,
  onNavigate,
}: SocialScreenProps) {
  useLocale();
  const queryClient = useQueryClient();
  const [section, setSection] = useState<LibrarySection>(
    () => targetLibrarySection(target) ?? "media",
  );
  const [seenTarget, setSeenTarget] = useState<unknown>(target);
  if (target !== seenTarget) {
    setSeenTarget(target);
    const next = targetLibrarySection(target);
    if (next) setSection(next);
  }
  const [googleAiOpen, setGoogleAiOpen] = useState(false);
  const clipForms = useClipForms();

  const clips = useClipJobs(client, projectId, active && section === "clips");
  const accountsQuery = useQuery({
    queryKey: ["social", ...socialQueryScope(client), "library-accounts"],
    queryFn: async () => {
      const result = await client.sectionSnapshot({ section: "accounts" });
      if (!result.snapshot) throw new Error("The Host did not return the accounts.");
      return result.snapshot.accounts;
    },
    enabled: active && section === "sets",
    staleTime: 30_000,
    retry: false,
  });
  const thisComputer = useSyncExternalStore(
    subscribeLocalHost,
    () => localHostIdentity()?.machineId === machineId,
  );
  const offlineReason =
    shellState.hostOnline && !shellState.unreachable
      ? undefined
      : t("Connect to this computer to change these settings.");
  const hostKey = socialQueryScope(client).join(":");

  const addToLibrary = async (jobId: string) => {
    try {
      await client.request("library.addFromStudio", {
        jobId,
        ...(projectId ? { projectId } : {}),
      });
    } catch (error) {
      throw new Error(kitErrorText(error), { cause: error });
    }
    await queryClient.invalidateQueries({ queryKey: kitKey(client, "library.list", projectId) });
  };

  const hasActiveClips = clips.jobs.data?.some(clipJobActive) ?? false;

  return (
    <div className="flex w-full min-w-0 flex-col gap-(--space-4)">
      <PostsActions>
        <SegmentedControl
          label={t("Library sections")}
          value={section}
          onValueChange={(value) => setSection(value as LibrarySection)}
          options={[
            { value: "media", label: t("Media") },
            { value: "clips", label: t("Clips") },
            { value: "signatures", label: t("Signatures") },
            { value: "sets", label: t("Account sets") },
          ]}
        />
      </PostsActions>

      {section === "media" ? (
        <>
          <MediaLibrary
            key={`media:${hostKey}`}
            client={client}
            projectId={projectId}
            disabledReason={offlineReason}
            onOpenClips={() => setSection("clips")}
          />
          <Disclosure
            variant="row"
            summary={t("Google AI")}
            open={googleAiOpen}
            onOpenChange={setGoogleAiOpen}
          >
            {googleAiOpen ? (
              <StudioSettingsSection onAddToLibrary={thisComputer ? addToLibrary : undefined} />
            ) : null}
          </Disclosure>
        </>
      ) : null}

      {section === "clips" ? (
        <div className="flex min-w-0 flex-col gap-(--space-4)">
          <ClipJobList
            client={client}
            clips={clips}
            mode="active"
            title={t("Active clip jobs")}
            openLibraryLabel={t("Open in Media")}
            onOpenLibrary={() => setSection("media")}
          />
          <ClipForm
            client={client}
            projectId={projectId}
            thisComputer={thisComputer}
            aiStopped={shellState.aiStopped}
            disabledReason={offlineReason}
            forms={clipForms}
            onCreated={clips.show}
          />
          <ClipJobList
            client={client}
            clips={clips}
            mode="finished"
            title={hasActiveClips ? t("Recent clip jobs") : t("Clip jobs")}
            openLibraryLabel={t("Open in Media")}
            onOpenLibrary={() => setSection("media")}
          />
        </div>
      ) : null}

      {section === "signatures" ? (
        <Signatures
          key={`signatures:${hostKey}`}
          client={client}
          projects={projects}
          projectId={projectId}
          disabledReason={offlineReason}
          hideTitle
          renderAdd={(action) => <PostsActions>{action}</PostsActions>}
        />
      ) : null}

      {section === "sets" ? (
        <AccountSets
          key={`sets:${hostKey}`}
          client={client}
          accounts={accountsQuery.data ?? []}
          accountsState={{
            loading: accountsQuery.isPending,
            error: accountsQuery.error,
            fetching: accountsQuery.isFetching,
            onRetry: () => void accountsQuery.refetch(),
          }}
          projects={projects}
          projectId={projectId}
          disabledReason={offlineReason}
          hideTitle
          onConnectAccount={() => onNavigate("accounts", { connect: true })}
          renderAdd={(action) => <PostsActions>{action}</PostsActions>}
        />
      ) : null}
    </div>
  );
}
