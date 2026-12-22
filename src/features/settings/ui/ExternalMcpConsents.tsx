import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { t, useFormat, useLocale } from "../../../shared/i18n";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import { ActionHost } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { NumberField } from "../../../shared/ui/NumberField";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SettingsFeedback } from "../../../shared/ui/settings";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { remoteRequest } from "../../connections/public/connections";
import type { HostProject, RemoteMachine } from "../../connections";
import {
  oauthScopeLabel,
  type OAuthConsent,
  type OAuthDecision,
  type OAuthScope,
} from "../model/externalMcp";
import styles from "./ExternalMcpAccess.module.css";
import "./SettingsCollection.css";

const POLL_MS = 2_000;

/** The code as the browser shows it: six characters, read case-insensitively. */
const normalizedCode = (code: string) => code.toUpperCase().replace(/[\s-]/g, "");

function ConsentRequest({
  consent,
  machine,
  projects,
  cwd,
  onSettled,
}: {
  consent: OAuthConsent;
  machine: RemoteMachine;
  projects: HostProject[];
  cwd: string;
  /** The request is answered or gone; `message` explains a closure the owner did not choose. */
  onSettled: (message?: string) => void;
}) {
  const format = useFormat();
  const formId = useId();
  const [projectId, setProjectId] = useState(
    projects.find((project) => project.cwd === cwd)?.id ?? projects[0]?.id ?? "",
  );
  const [scopes, setScopes] = useState<OAuthScope[]>(consent.scopes);
  const [days, setDays] = useState("30");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [errorTitle, setErrorTitle] = useState("");
  const [codeError, setCodeError] = useState("");
  const pending = useRef(false);
  const codeField = useRef<HTMLInputElement>(null);

  async function decide(approve: boolean) {
    if (pending.current) return;
    const duration = Number(days);
    if (approve) {
      if (
        !projects.some((project) => project.id === projectId) ||
        !scopes.length ||
        !Number.isInteger(duration) ||
        duration < 1 ||
        duration > 366
      ) {
        setErrorTitle(
          t("Choose a project, at least one scope, and a duration from 1 to 366 days."),
        );
        return;
      }
      if (normalizedCode(code).length !== 6) {
        setCodeError(t("Enter the match code."));
        codeField.current?.focus();
        return;
      }
    }
    pending.current = true;
    setBusy(approve ? "approve" : "deny");
    setErrorTitle("");
    setCodeError("");
    try {
      const result = await remoteRequest<OAuthDecision>(
        machine.id,
        "mcp.oauth.consents.decide",
        approve
          ? {
              id: consent.id,
              approve: true,
              code: normalizedCode(code),
              projectId,
              scopes,
              expiresInDays: duration,
            }
          : { id: consent.id, approve: false },
      );
      if (result.status === "mismatch") {
        setCode("");
        setCodeError(
          t("The code does not match. {p0} attempts left.", { p0: result.attemptsLeft }),
        );
        codeField.current?.focus();
      } else if (result.status === "locked")
        onSettled(t("Too many wrong codes. The request was denied."));
      else if (result.status === "closed")
        onSettled(t("This request was already answered or expired."));
      else onSettled();
    } catch {
      // Never render an RPC error payload; the request stays open for another try.
      setErrorTitle(t("The decision could not be sent. Try again."));
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void decide(true);
  }

  return (
    <ActionHost
      as="article"
      variant="settings"
      separator
      className={`settings-collection-row ${styles.row}`}
    >
      <div className={styles.identity}>
        <Text
          as="form"
          size="secondary"
          tone="inherit"
          leading="inherit"
          id={formId}
          onSubmit={submit}
          aria-busy={busy !== null}
        >
          <div className={styles.stack}>
            <div className={styles.identity}>
              <div className={styles.titleLine}>
                {/* The name comes from the client itself; it proves nothing. */}
                <Text as="span" size="secondary" weight="medium" tone="primary" truncate>
                  {consent.clientName ?? t("Unnamed MCP client")}
                </Text>
                <Text size="caption" tone="warning" leading="inherit" className="shrink-0">
                  {t("Unverified")}
                </Text>
              </div>
              <Text size="caption" tone="secondary" leading="inherit">
                {t("Returns to {p0}", { p0: consent.redirectHost })}
              </Text>
              <Text size="caption" tone="secondary" leading="inherit">
                {t("Expires {p0}", {
                  p0: format.formatDate(consent.expiresAt, { timeStyle: "medium" }),
                })}
              </Text>
            </div>
            <SearchableSelect
              label={t("Project")}
              value={projectId}
              options={projects.map((project) => ({
                value: project.id,
                label: project.name,
                keywords: project.cwd,
              }))}
              onChange={setProjectId}
              disabled={busy !== null}
            />
            <FieldGroup legend={t("Tool groups and scopes")} disabled={busy !== null}>
              {consent.scopes.map((scope) => (
                <Checkbox
                  key={scope}
                  label={oauthScopeLabel(scope)}
                  checked={scopes.includes(scope)}
                  onChange={(event) =>
                    setScopes((current) =>
                      event.target.checked
                        ? consent.scopes.filter((item) => item === scope || current.includes(item))
                        : current.filter((item) => item !== scope),
                    )
                  }
                />
              ))}
            </FieldGroup>
            <NumberField
              label={t("Duration (days)")}
              min={1}
              max={366}
              step={1}
              required
              value={days}
              disabled={busy !== null}
              onChange={(event) => setDays(event.target.value)}
            />
            <TextField
              ref={codeField}
              label={t("Match code")}
              description={t("Enter the code shown in the browser window.")}
              descriptionVisible
              monospace
              autoComplete="off"
              spellCheck={false}
              maxLength={8}
              value={code}
              error={codeError || undefined}
              disabled={busy !== null}
              onChange={(event) => {
                setCode(event.target.value);
                setCodeError("");
              }}
            />
            {errorTitle ? <SettingsFeedback state="error">{errorTitle}</SettingsFeedback> : null}
            <div className={styles.actions}>
              <Button
                variant="ghost"
                size="sm"
                loading={busy === "deny"}
                onClick={() => void decide(false)}
              >
                {t("Deny")}
              </Button>
              <Button variant="primary" size="sm" type="submit" loading={busy === "approve"}>
                {t("Approve")}
              </Button>
            </div>
          </div>
        </Text>
      </div>
    </ActionHost>
  );
}

/**
 * Connection requests from MCP clients signing in through this Host's OAuth server. The
 * browser shows a match code; the owner types it here, so approval binds to the page they see.
 * Any owner device can answer; the first decision wins.
 */
export function ExternalMcpConsents({
  machine,
  projects,
  cwd,
  onDecided,
}: {
  machine: RemoteMachine;
  projects: HostProject[];
  cwd: string;
  onDecided: () => void;
}) {
  useLocale();
  const [consents, setConsents] = useState<OAuthConsent[]>([]);
  const [notice, setNotice] = useState("");
  const [settled, setSettled] = useState<string[]>([]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Polls the Host for pending connection requests while this view is in the foreground.
  useEffect(() => {
    let alive = true;
    const polling = startForegroundPolling(
      async () => {
        try {
          const result = await remoteRequest<{ consents: OAuthConsent[] }>(
            machine.id,
            "mcp.oauth.consents.list",
          );
          if (alive) setConsents(Array.isArray(result?.consents) ? result.consents : []);
        } catch {
          // An older Host or a passing failure keeps the last list; the next read retries.
        }
      },
      POLL_MS,
      { urgent: true },
    );
    return () => {
      alive = false;
      polling.stop();
    };
  }, [machine.id]);
  const shown = consents.filter((consent) => !settled.includes(consent.id));
  if (!shown.length && !notice) return null;
  return (
    <section className={styles.stack} aria-label={t("Connection requests")}>
      <div className={styles.requestsHeading}>
        <SectionLabel as="h3">{t("Connection requests")}</SectionLabel>
      </div>
      {notice ? (
        <SettingsFeedback
          state="error"
          action={{ label: t("Dismiss"), onClick: () => setNotice("") }}
        >
          {notice}
        </SettingsFeedback>
      ) : null}
      {shown.map((consent) => (
        <ConsentRequest
          key={consent.id}
          consent={consent}
          machine={machine}
          projects={projects}
          cwd={cwd}
          onSettled={(message) => {
            setSettled((current) => [...current.slice(-50), consent.id]);
            setNotice(message ?? "");
            onDecided();
          }}
        />
      ))}
    </section>
  );
}
