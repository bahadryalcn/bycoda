import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import type { SessionMessageAuthor } from "../../src/features/sessions/model/session";
import { CONTINUE_PROMPT, RESUME_PROMPT } from "../../src/features/sessions/model/userPromptText";
import { setAdditionalDirsResolver } from "../../src/integrations/harness/core/additionalDirs";
import { HostDomainRefusalError } from "../domains/context";
import { HostStore } from "../store";
import { assertOperatorLimit, limitedAuthors, saveOperatorLimit } from "./operator-limit";

type Session = HostSession["session"];
let store: HostStore;
let root: string;
let folders: Record<string, string[]>;
beforeEach(() => {
  store = new HostStore(":memory:");
  root = realpathSync(mkdtempSync(join(tmpdir(), "bycoda-operator-limit-")));
  for (const name of ["shop", "docs", "secret"]) mkdirSync(join(root, name));
  folders = {};
  setAdditionalDirsResolver((id) => folders[id] ?? []);
});
afterEach(async () => {
  setAdditionalDirsResolver(() => []);
  await store.close();
  rmSync(root, { recursive: true, force: true });
});

const dir = (name: string) => join(root, name);
const session = (id: string, patch: Record<string, unknown> = {}) =>
  ({ id, cwd: dir("shop"), runtimeMode: "auto", blocks: [], ...patch }) as unknown as Session;
const author = (operationId = "r", id = "chat"): SessionMessageAuthor => ({
  kind: "conversation",
  id,
  name: "Checkout",
  reason: "message",
  operationId,
});
const save = (target = session("other"), request = "r") =>
  saveOperatorLimit(store, session("chat"), target, request);

it("saves one limit for a target with no more access or folders", async () => {
  folders = { chat: [dir("docs")], other: [dir("docs"), dir("shop")] };
  expect(await save()).toBe(true);
  expect(await save()).toBe(false);
  expect(await save(session("other", { runtimeMode: "full-access" }), "higher")).toBe(false);
  expect(await save(session("other", { runtimeMode: "unknown" }), "unknown")).toBe(false);
  folders.other = [dir("secret")];
  expect(await save(session("other"), "folder")).toBe(false);
});

it("holds an approved message once its chat has more access or another folder", async () => {
  folders = { chat: [dir("docs")], other: [dir("docs")] };
  expect(await save(session("other", { runtimeMode: "auto-accept-edits" }))).toBe(true);
  const send = (access: string, by?: SessionMessageAuthor, sent?: string[]) =>
    assertOperatorLimit(store, session("other", { runtimeMode: access }), "Check", by, sent);
  await expect(send("supervised", author())).resolves.toBeUndefined();
  await expect(send("auto-accept-edits", author())).resolves.toBeUndefined();
  for (const access of ["auto", "full-access", "unknown"])
    await expect(send(access, author())).rejects.toThrow(HostDomainRefusalError);
  // A folder that the send itself sets, and one that was added while the message waited.
  await expect(send("supervised", author(), [dir("secret")])).rejects.toThrow("more access");
  await expect(send("supervised", author(), [])).resolves.toBeUndefined();
  folders.other = [dir("docs"), dir("secret")];
  await expect(send("supervised", author())).rejects.toThrow("more access");
  // Messages that the owner approved or wrote have no limit.
  for (const by of [author("owner-approved"), author("r", "another-chat"), undefined])
    await expect(send("full-access", by)).resolves.toBeUndefined();
});

it.each([RESUME_PROMPT, CONTINUE_PROMPT])(
  "keeps the limit when the work continues by itself: %s",
  async (text) => {
    expect(await save()).toBe(true);
    const limited = { id: "m1", role: "user", text: "Check", author: author() };
    const resumed = { id: "m2", role: "user", text: RESUME_PROMPT };
    const answer = { id: "a", role: "assistant", text: "Working" };
    const run = (runtimeMode: string, ...blocks: object[]) =>
      assertOperatorLimit(store, session("other", { runtimeMode, blocks }), text, undefined);
    await expect(run("auto", limited, answer)).resolves.toBeUndefined();
    await expect(run("full-access", limited, answer)).rejects.toThrow("more access");
    // Also after it was continued before, and when the message only joined the turn.
    await expect(run("full-access", limited, resumed, answer)).rejects.toThrow("more access");
    const start = { id: "m0", role: "user", text: "Build it" };
    await expect(
      run("full-access", start, { ...limited, continuationOf: "m0" }, answer),
    ).rejects.toThrow("more access");
    // The owner's newer message is other work.
    await expect(run("full-access", limited, start, answer)).resolves.toBeUndefined();
    folders = { other: [dir("secret")] };
    await expect(run("auto", limited, resumed)).rejects.toThrow("more access");
  },
);

it("does not give the owner's own message the limits of earlier work", () => {
  const blocks = [{ id: "m1", role: "user", text: "Check", author: author() }];
  expect(limitedAuthors(blocks as Session["blocks"], "Now deploy it", undefined)).toEqual([]);
});

it("allows nothing when the saved limit is damaged", async () => {
  expect(await save()).toBe(true);
  for (const value of ["auto", "{}", "null", '{"access":"auto","folders":[1]}']) {
    await store.db
      .prepare("UPDATE metadata SET value=? WHERE key LIKE 'operator-message:%'")
      .run(value);
    await expect(assertOperatorLimit(store, session("other"), "Check", author())).rejects.toThrow(
      HostDomainRefusalError,
    );
  }
});
