import { InlineError } from "../../../shared/ui/InlineError";
import { Text } from "../../../shared/ui/Text";
import { useRef, useState } from "react";
import type { RemoteMachine } from "../../connections/public/protocol";
import type { Attachment } from "../../sessions/public/attachments";
import { withWorkFiles } from "../../tasks/public/workFiles";
import { workFileRefs } from "../../tasks/public/workFileRefs";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { RotateCcw } from "../../../shared/ui/icons";
import { Select } from "../../../shared/ui/Select";
import { WorkflowPrompt } from "../../tasks/public/WorkflowPrompt";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import type { CrewRunView } from "../model/crewClient";
import { composerCanAssign, composerDefaultMember, composerTitle } from "../model/crewComposer";
import {
  noteMembers,
  ownerRequestId,
  planAssignment,
  planNote,
  retryBlockedTask,
  retryableTasks,
  settleOwnerRequest,
} from "../model/crewOwnerActions";
import { presentRemoteError } from "../../connections/public/remoteFailure";

export type CrewOwnerTools = {
  machine?: RemoteMachine;
  machineId: string;
  call: <T = unknown>(action: string, input: Record<string, unknown>) => Promise<T>;
  /** The Host runs crew tasks; without it a blocked task cannot be re-queued. */
  tasksSupported: boolean;
};

const message = (reason: unknown) => presentRemoteError(reason, { explicit: true });

/** Runs one owner action; a failure keeps its request ID, so retrying the same input cannot duplicate. */
function useOwnerAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const run = async (key: string | undefined, action: () => Promise<unknown>) => {
    setPending(true);
    setError("");
    try {
      await action();
      if (key) settleOwnerRequest(key);
      return true;
    } catch (reason) {
      setError(message(reason));
      return false;
    } finally {
      setPending(false);
    }
  };
  return { pending, error, run };
}

/**
 * One message box for the whole work: to the lead it is a note; to a specialist or advisor
 * the owner chooses Assign (a task with the message as instructions) or Note. The Host's
 * required assignment title is the message's first line.
 */
function Composer({ run, tools }: { run: CrewRunView; tools: CrewOwnerTools }) {
  const members = noteMembers(run);
  const [memberId, setMemberId] = useState(() => composerDefaultMember(run));
  const member = members.find((agent) => agent.id === memberId);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [choice, setChoice] = useState<"assign" | "note">("assign");
  const action = useOwnerAction();
  const mode = composerCanAssign(run, member) ? choice : "note";
  const title = composerTitle(text);
  const assignKey = JSON.stringify([
    "assign",
    run.id,
    memberId,
    title,
    text.trim(),
    ...attachments.map((file) => file.id),
  ]);
  const noteKey = JSON.stringify(["note", run.id, memberId, text.trim()]);
  const key = mode === "assign" ? assignKey : noteKey;
  const draftIdentity = JSON.stringify([key, text]);
  const currentDraft = useRef(draftIdentity);
  currentDraft.current = draftIdentity;
  const plan =
    mode === "assign"
      ? planAssignment(run, { memberId, title, prompt: text, requestId: "" })
      : planNote(run, { memberId, note: text, requestId: "" });
  if (!members.length) return null;
  const send = () =>
    action
      .run(key, () => {
        if (mode === "assign") {
          const built = planAssignment(run, {
            memberId,
            title,
            prompt: text,
            requestId: ownerRequestId(key),
          });
          if (!built.ok) return Promise.reject(new Error("Invalid input"));
          if (!attachments.length) return tools.call("crews.assign", built.params);
          if (!tools.machine)
            return Promise.reject(new Error(t("The file could not be attached.")));
          return withWorkFiles(tools.machine, attachments, () =>
            tools.call("crews.assign", { ...built.params, ...workFileRefs(attachments) }),
          );
        }
        const built = planNote(run, { memberId, note: text, requestId: ownerRequestId(key) });
        return built.ok
          ? tools.call("crews.request", built.params)
          : Promise.reject(new Error("Invalid input"));
      })
      .then((ok) => {
        if (!ok || currentDraft.current !== draftIdentity) return;
        if (mode === "assign") setAttachments([]);
        setText((current) => (current === text ? "" : current));
      });
  return (
    <div className="mt-3 flex min-w-0 max-w-184 flex-col gap-2">
      <WorkflowPrompt
        files={
          mode === "assign" && tools.machine
            ? {
                value: attachments,
                onChange: setAttachments,
                reading: readingFiles,
                onReading: setReadingFiles,
              }
            : undefined
        }
        label={t("Message")}
        placeholder={t("Write a message")}
        minRows={2}
        value={text}
        onChange={setText}
        toolbar={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {members.length > 1 ? (
              <div className="min-w-0 flex-1 basis-48">
                <Select
                  label={t("Send to")}
                  hideLabel
                  fieldVariant="compact"
                  value={memberId}
                  options={members.map((agent) => ({ value: agent.id, label: agent.name }))}
                  onValueChange={setMemberId}
                />
              </div>
            ) : null}
            {composerCanAssign(run, member) ? (
              <RadioGroup
                variant="inline"
                label={t("Message type")}
                value={mode}
                options={[
                  { value: "assign", label: t("Assign") },
                  { value: "note", label: t("Note") },
                ]}
                onValueChange={(value) => setChoice(value === "note" ? "note" : "assign")}
              />
            ) : null}
            <Button
              className="ms-auto"
              size="sm"
              variant="primary"
              disabled={!plan.ok || readingFiles}
              disabledReason={
                !plan.ok
                  ? mode === "assign"
                    ? t("Write a message first.")
                    : text.trim()
                      ? t("This note is too long.")
                      : t("Write a message first.")
                  : undefined
              }
              loading={action.pending}
              onClick={() => void send()}
            >
              {mode === "assign" ? t("Assign") : t("Send")}
            </Button>
          </div>
        }
      />
      {action.error ? <InlineError details={action.error} /> : null}
    </div>
  );
}

function RetryList({ run, tools }: { run: CrewRunView; tools: CrewOwnerTools }) {
  const action = useOwnerAction();
  const [retrying, setRetrying] = useState("");
  const blocked = tools.tasksSupported ? retryableTasks(run) : [];
  if (!blocked.length) return null;
  return (
    <div className="mt-3 flex flex-col gap-1">
      {blocked.map((task) => (
        <div key={task.id} className="flex min-w-0 items-center gap-2">
          <Text size="secondary" tone="inherit" truncate className="min-w-0 flex-1">
            {task.title}
          </Text>
          <Button
            size="sm"
            variant="secondary"
            startIcon={<RotateCcw className="icon-sm" />}
            disabled={action.pending}
            loading={action.pending && retrying === task.id}
            onClick={() => {
              setRetrying(task.id);
              void action
                .run(undefined, () => retryBlockedTask(tools.machineId, task.id))
                // A read through the crew client refreshes the work list with the re-queued task.
                .then(() => tools.call("crews.get", { runId: run.id }))
                .catch(() => undefined);
            }}
          >
            {t("Retry")}
          </Button>
        </div>
      ))}
      {action.error ? <InlineError details={action.error} /> : null}
    </div>
  );
}

/** Owner controls for one work, each through an existing Host operation: message, assign, retry. */
export function CrewWorkOwnerActions({ run, tools }: { run: CrewRunView; tools: CrewOwnerTools }) {
  useLocale();
  if (run.status === "finished") return null;
  return (
    <>
      <RetryList run={run} tools={tools} />
      <Composer key={run.id} run={run} tools={tools} />
    </>
  );
}
