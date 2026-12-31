import { errorText } from "../../../shared/lib/errors";
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@tauri-apps/api/core";
import { hostToolRequest, hostToolSupports } from "../../connections/public/hostFeatureClient";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Text } from "../../../shared/ui/Text";
import { Group, Row, Select, SettingsFeedback, Toggle } from "../../../shared/ui/settings";
import { preparedFileSize, readTextFile } from "../../../platform/tauri/fs";
import {
  BrowserProfileImportDialog,
  remoteDebuggingUrl,
  type BrowserImportSource,
} from "./BrowserProfileImportDialog";
import { BrowserProfileSignInDialog } from "./BrowserProfileSignInDialog";

type State = {
  agentAccess: boolean;
  /** Absent on Hosts without `browser.settings.v1`. */
  agentScripts?: boolean;
  /** Absent on older Hosts; defaults to enabled when omitted. */
  browserDownloads?: boolean;
  claudeChrome: boolean;
  autoShow: boolean;
  recordingFps: number;
  liveFps?: number;
  localSignIn?: boolean;
  defaultProfileId: string | null;
  developmentProfileId?: string | null;
  profiles: { id: string; name: string; kind?: "snapshot" | "persistent"; agents: boolean }[];
};

/** Mirrors the Host's initial browser settings (`host/browser/browser-profiles.ts`). */
const BROWSER_PREFERENCE_DEFAULTS = {
  autoShow: true,
  liveFps: 60,
  recordingFps: 10,
} as const;

type Sources = {
  sources: BrowserImportSource[];
};

function requestProfiles<T = State>(
  method: "list" | "sources" | "update",
  params: Record<string, unknown> = {},
) {
  return hostToolRequest<T>("", "browser.profiles.v1", `browser.profiles.${method}`, params, {
    kind: "local",
  });
}

const startSignIn = (name: string) =>
  requestProfiles<{ signInId: string }>("update", { action: "startSignIn", value: { name } });
const cancelSignIn = (id: string) =>
  requestProfiles("update", { action: "cancelSignIn", value: id });

let lastBrowserProfiles: State | undefined;

/** Only advertise the optional sign-in action after this Host has reported it. */
export function supportsBrowserProfileSignIn() {
  return lastBrowserProfiles?.localSignIn === true;
}

export function BrowserProfileSettings() {
  useLocale();
  const [state, setState] = useState(() => lastBrowserProfiles);
  const [listReady, setListReady] = useState(false);
  const [scriptsSupported, setScriptsSupported] = useState(false);
  const [sources, setSources] = useState<Sources>();
  const detection = useRef(0);
  const [sourcesError, setSourcesError] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const { confirm, dialog } = useConfirm();
  const [problem, setProblem] = useState("");
  const [saveFailure, setSaveFailure] = useState<{ target: string; title: string }>();
  const rowFeedback = (target: string) =>
    saveFailure?.target === target ? (
      <SettingsFeedback state="error">{saveFailure.title}</SettingsFeedback>
    ) : undefined;
  const [writing, setWriting] = useState(false);
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const busy = !listReady || writing || importing;
  const [retry, setRetry] = useState(0);
  const savingIndicator = (target: string) =>
    savingTarget === target ? (
      <LoadingText as="span" size="caption" tone="secondary">
        {t("Saving…")}
      </LoadingText>
    ) : null;

  /** Detects installed browsers; a failure is kept so the import dialog never reads it as "none found". */
  const loadSources = async () => {
    const request = ++detection.current;
    setSources(undefined);
    setSourcesError(undefined);
    try {
      const result = await requestProfiles<Sources>("sources");
      if (request === detection.current) setSources(result);
    } catch (error) {
      if (request === detection.current) setSourcesError(errorText(error));
    }
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads profile names and grants from this desktop's Host while this settings section is mounted; retry re-runs it.
  useEffect(() => {
    if (!isTauri()) return;
    let current = true;
    void requestProfiles("list")
      .then((result) => {
        if (current) {
          lastBrowserProfiles = result;
          setState(result);
          setListReady(true);
        }
      })
      .catch(() => {
        if (current) setProblem(t("Could not load browser profiles."));
      });
    void hostToolSupports("", { kind: "local" }, "browser.settings.v1").then((supported) => {
      if (current) setScriptsSupported(supported);
    });
    return () => {
      current = false;
    };
  }, [retry]);

  if (!isTauri()) {
    return (
      <Group title={t("Browser behavior")} layout="full">
        <Row id="browser-downloads" label={t("Allow browser downloads")}>
          <Toggle label={t("Allow browser downloads")} on={true} disabled onChange={() => {}} />
        </Row>
      </Group>
    );
  }

  const update = async (action: string, value: unknown) => {
    const updated = await requestProfiles("update", { action, value });
    lastBrowserProfiles = updated;
    setState(updated);
  };
  /** `problem` is the translated sentence shown when the operation fails. */
  const run = (
    operation: () => Promise<unknown>,
    problem: string,
    target: string | null = null,
  ) => {
    setWriting(true);
    setSavingTarget(target);
    setProblem("");
    void operation()
      .then(() =>
        setSaveFailure((previous) => (previous?.target === target ? undefined : previous)),
      )
      .catch(() => {
        if (target) setSaveFailure({ target, title: problem });
        else setProblem(problem);
      })
      .finally(() => {
        setWriting(false);
        setSavingTarget(null);
      });
  };
  const importFile = () =>
    run(async () => {
      const file = await open({
        multiple: false,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof file !== "string") return;
      const size = await preparedFileSize(file);
      if (size === undefined || size > 256 * 1024)
        throw new Error("Browser profile file exceeds its limit.");
      const name =
        file
          .split(/[\\/]/)
          .pop()
          ?.replace(/\.json$/i, "")
          .trim() ?? "";
      await update("import", { name, json: await readTextFile(file) });
    }, t("Could not import the profile. Choose a Playwright state JSON file up to 256 KB with a unique filename."));
  const importFromBrowser = async ({ id, browser, browserName }: BrowserImportSource) => {
    setImporting(true);
    setProblem("");
    try {
      await update("importBrowser", { sourceId: id });
      setChoosing(false);
    } catch (error) {
      const message = errorText(error);
      const names = { p0: browserName };
      if (message.includes("app-bound encryption"))
        return {
          protectedProfile: Boolean(remoteDebuggingUrl(browser)),
          message: t(
            "{p0} protects its cookies in a way that cannot be imported automatically.",
            names,
          ),
        };
      if (message.includes("remote debugging prompt"))
        return {
          message: t("Approve the remote debugging prompt in {p0}, then try again.", names),
        };
      if (message.includes("is using its profile"))
        return {
          message: t(
            "Could not import {p0}. If it is open, close it completely and try again.",
            names,
          ),
        };
      if (message.includes("no transferable cookies"))
        return { message: t("{p0} did not return any transferable cookies.", names) };
      if (message.includes("installing automatically"))
        return { message: t("Host browser setup is in progress. Try again shortly.") };
      if (message.includes("Browser profile limit reached."))
        return { message: t("Browser profile limit reached.") };
      return { message: t("Could not import browser profile.") };
    } finally {
      setImporting(false);
    }
  };
  const openSignIn = () => {
    setProblem("");
    setSignInOpen(true);
  };
  /** Host-stored switch for agent page scripts; the Host answers with the whole settings state. */
  const saveAgentScripts = (enabled: boolean) =>
    run(
      async () => {
        const updated = await requestProfiles("update", { action: "setAgentScripts", enabled });
        lastBrowserProfiles = updated;
        setState(updated);
      },
      t("Could not save browser profile settings."),
      "agentScripts",
    );
  const save = (action: string, value: unknown, target = action) =>
    run(() => update(action, value), t("Could not save browser profile settings."), target);

  const profileOptions = [
    { value: "isolated", label: t("Isolated") },
    ...(state?.profiles ?? []).map(({ id, name }) => ({ value: id, label: name })),
  ];

  return (
    <>
      <Group
        title={t("Browser profiles")}
        layout="full"
        feedback={
          problem ? (
            <SettingsFeedback
              state="error"
              action={
                !listReady
                  ? {
                      label: t("Retry"),
                      onClick: () => {
                        setProblem("");
                        setRetry((value) => value + 1);
                      },
                    }
                  : undefined
              }
            >
              {problem}
            </SettingsFeedback>
          ) : !state ? (
            <SettingsFeedback state="loading">{t("Loading browser profiles…")}</SettingsFeedback>
          ) : undefined
        }
      >
        {state && (
          <>
            {state.localSignIn && (
              <Row
                id="browser-profile-sign-in"
                label={t("Sign in to create a profile")}
                descriptionVisible
                description={t("Save sign-ins from a separate browser window on this computer.")}
              >
                <Button size="sm" variant="primary" disabled={busy} onClick={openSignIn}>
                  {t("Sign in")}
                </Button>
              </Row>
            )}
            <Row
              id="browser-profile-import"
              label={t("Import browser profile")}
              descriptionVisible
              description={t(
                "Reuse sign-ins from a browser on this computer in an isolated profile.",
              )}
            >
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setChoosing(true);
                  void loadSources();
                }}
              >
                {t("Import")}
              </Button>
            </Row>
            <Row
              id="browser-default-profile"
              feedback={rowFeedback("default")}
              label={t("Default browser profile")}
              descriptionVisible
              description={t("For regular websites.")}
            >
              {savingIndicator("default")}
              <Select
                label={t("Default browser profile")}
                hideLabel
                value={state.defaultProfileId ?? "isolated"}
                disabled={busy}
                options={profileOptions}
                onChange={(value) => save("default", value === "isolated" ? null : value)}
              />
            </Row>
            <Row
              id="browser-development-profile"
              feedback={rowFeedback("development")}
              label={t("Development browser profile")}
              descriptionVisible
              description={t("For localhost and loopback addresses.")}
            >
              {savingIndicator("development")}
              <Select
                label={t("Development browser profile")}
                hideLabel
                value={state.developmentProfileId ?? "isolated"}
                disabled={busy}
                options={profileOptions}
                onChange={(value) => save("development", value === "isolated" ? null : value)}
              />
            </Row>
            {state.profiles.map((profile) => (
              <Row
                key={profile.id}
                feedback={rowFeedback(`grant:${profile.id}`)}
                label={
                  profile.kind === "persistent" ? (
                    <span className="inline-flex items-center gap-2">
                      <span>{profile.name}</span>
                      <Text as="span" size="caption" tone="secondary">
                        {t("Persistent")}
                      </Text>
                    </span>
                  ) : (
                    profile.name
                  )
                }
                descriptionVisible
                description={t("Control whether agents can use this profile.")}
              >
                {savingIndicator(`grant:${profile.id}`)}
                <Toggle
                  label={t("Allow agents to use {p0}", { p0: profile.name })}
                  on={profile.agents}
                  disabled={busy || !state.agentAccess}
                  onChange={(agents) =>
                    save("grant", { id: profile.id, agents }, `grant:${profile.id}`)
                  }
                />
                <Button
                  size="sm"
                  variant="ghost"
                  tone="danger"
                  disabled={busy}
                  label={t("Remove profile {p0}", { p0: profile.name })}
                  onClick={() => {
                    void confirm({
                      title: t("Remove browser profile"),
                      message: t("Remove the imported browser state for {p0}?", {
                        p0: profile.name,
                      }),
                      confirmLabel: t("Remove"),
                      tone: "danger",
                      onConfirm: () => update("remove", profile.id),
                    }).catch(() => setProblem(t("Could not save browser profile settings.")));
                  }}
                >
                  {t("Remove")}
                </Button>
              </Row>
            ))}
          </>
        )}
        {dialog}
        {choosing && (
          <BrowserProfileImportDialog
            sources={sources?.sources}
            error={sourcesError}
            onRetry={() => void loadSources()}
            importing={importing}
            onImport={importFromBrowser}
            onOpenSettings={(sourceId) =>
              requestProfiles<null>("update", {
                action: "openProfileSettings",
                value: { sourceId },
              })
            }
            onSignIn={
              state?.localSignIn
                ? () => {
                    setChoosing(false);
                    openSignIn();
                  }
                : undefined
            }
            onFile={() => {
              setChoosing(false);
              importFile();
            }}
            onClose={() => setChoosing(false)}
          />
        )}
        {signInOpen && (
          <BrowserProfileSignInDialog
            start={startSignIn}
            save={(id) => update("finishSignIn", id)}
            cancel={cancelSignIn}
            onClose={() => setSignInOpen(false)}
          />
        )}
      </Group>
      {state && (
        <Group title={t("Browser behavior")} layout="full">
          <Row
            id="browser-agent-access"
            label={t("Agent browser access")}
            feedback={rowFeedback("agentAccess")}
          >
            {savingIndicator("agentAccess")}
            <Toggle
              label={t("Agent browser access")}
              on={state.agentAccess}
              disabled={busy}
              onChange={(value) => save("agentAccess", value)}
            />
          </Row>
          <Row
            id="browser-claude-chrome"
            feedback={rowFeedback("claudeChrome")}
            label={t("Claude in Chrome")}
            dependsOn={state.agentAccess}
            descriptionVisible
            description={t(
              "Allow new local Claude sessions to connect through the Chrome extension. Choose the Chrome profile and site access in Claude.",
            )}
          >
            {savingIndicator("claudeChrome")}
            <Toggle
              label={t("Claude in Chrome")}
              on={state.claudeChrome}
              disabled={busy}
              onChange={(value) => save("claudeChrome", value)}
            />
          </Row>
          <Row
            id="browser-agent-scripts"
            feedback={rowFeedback("agentScripts")}
            label={t("Agents can run page scripts")}
            dependsOn={state.agentAccess}
            description={
              scriptsSupported
                ? t(
                    "Lets agents run scripts inside browser pages. Scripts run only on pages opened with the isolated profile.",
                  )
                : t("Update bycoda Host on this computer to use page scripts.")
            }
            descriptionVisible
          >
            {savingIndicator("agentScripts")}
            <Toggle
              label={t("Agents can run page scripts")}
              on={scriptsSupported && state.agentScripts === true}
              disabled={busy || !scriptsSupported}
              onChange={saveAgentScripts}
            />
          </Row>
          <Row
            id="browser-downloads"
            label={t("Allow browser downloads")}
            feedback={rowFeedback("setBrowserDownloads")}
          >
            {savingIndicator("setBrowserDownloads")}
            <Toggle
              label={t("Allow browser downloads")}
              on={state.browserDownloads ?? true}
              disabled={busy}
              onChange={(next) => save("setBrowserDownloads", next)}
            />
          </Row>
          <Row
            id="browser-auto-show"
            feedback={rowFeedback("autoShow")}
            descriptionVisible
            label={t("Auto-show browser preview")}
            description={t(
              "Show the Browser panel when an agent opens a preview, unless requested otherwise.",
            )}
            modified={!busy && state.autoShow !== BROWSER_PREFERENCE_DEFAULTS.autoShow}
            onReset={() => save("autoShow", BROWSER_PREFERENCE_DEFAULTS.autoShow)}
          >
            {savingIndicator("autoShow")}
            <Toggle
              label={t("Auto-show browser preview")}
              on={state.autoShow}
              disabled={busy}
              onChange={(value) => save("autoShow", value)}
            />
          </Row>
        </Group>
      )}
    </>
  );
}
