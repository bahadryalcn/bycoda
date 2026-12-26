// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
vi.mock("../../connections/model/hostFeatureClient", () => ({
  hostToolRequest: vi.fn(),
}));
vi.mock("./assistantHostRead", () => ({
  captureAssistantHostRead: vi.fn(async () => ({
    environmentId: "env",
    backgroundSnapshot: true,
    passiveProfile: true,
  })),
}));
// The real parse always returns a new object; cloning keeps that behavior under test.
vi.mock("../../../shared/model/host-contracts/assistant", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/model/host-contracts/assistant")>()),
  AssistantResponseValidationSchema: { parse: (value: unknown) => structuredClone(value) },
}));
vi.mock("../../../shared/i18n", () => ({
  t: (key: string, params?: Record<string, string>) =>
    key.replace(/\{(p\d+)\}/g, (_, name) => params?.[name] ?? ""),
  useLocale: () => "tr",
}));
import { hostToolRequest } from "../../connections/model/hostFeatureClient";
import { captureAssistantHostRead } from "./assistantHostRead";
import {
  assistantRequest,
  possessiveName,
  assistantIdentity,
  finishAssistantNoteDeletion,
  latestAssistantSnapshot,
  refreshAssistant,
  refreshAssistantQuietly,
  useAssistantSnapshot,
  watchAssistantSnapshot,
  useAssistantIdentity,
} from "./assistantClient";

it("loads the profile without disclosure, then fetches history when the Room mounts", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const calls = vi.mocked(hostToolRequest);
  function Consumer({ room }: { room: boolean }) {
    useAssistantSnapshot(room ? "room" : undefined);
    return null;
  }
  try {
    calls.mockResolvedValue({ snapshot: { profile: { name: "Ready" } } } as never);
    await act(async () => root.render(createElement(Consumer, { room: false })));
    expect(calls.mock.calls.at(-1)?.[3]).toMatchObject({ omitActionHistory: true });
    await act(async () => root.render(createElement(Consumer, { room: true })));
    expect(calls.mock.calls.at(-1)?.[3]).toEqual({ op: "snapshot", limit: 100 });
    await act(async () => root.render(createElement(Consumer, { room: false })));
    await act(() => refreshAssistantQuietly());
    expect(calls.mock.calls.at(-1)?.[3]).toMatchObject({ omitActionHistory: true });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("loads Room history once when opening after a passive poll or during one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const calls = vi.mocked(hostToolRequest);
  const profile = { enabled: false, setupComplete: true };
  calls.mockResolvedValue({ snapshot: { profile } } as never);
  const stop = watchAssistantSnapshot(vi.fn(), "profile");
  function Room() {
    useAssistantSnapshot("room");
    return null;
  }
  try {
    await vi.advanceTimersByTimeAsync(0);
    for (const inFlight of [false, true]) {
      const root = createRoot(document.createElement("div"));
      const probe = Promise.withResolvers<{ profile: typeof profile }>();
      calls.mockReturnValueOnce(probe.promise as never);
      if (!inFlight) probe.resolve({ profile });
      await vi.advanceTimersByTimeAsync(15_000);
      expect(calls.mock.calls.at(-1)?.[3]).toEqual({ op: "profile.get" });
      calls.mockClear();
      try {
        await act(async () => root.render(createElement(Room)));
        if (inFlight) await act(async () => probe.resolve({ profile }));
        expect(calls.mock.calls.map((args) => args[3])).toEqual([{ op: "snapshot", limit: 100 }]);
      } finally {
        await act(async () => root.unmount());
      }
    }
  } finally {
    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
it.each([
  ["Emir", "Emir'in"],
  ["Ayşe", "Ayşe'nin"],
  ["Mert", "Mert'in"],
  ["Umut", "Umut'un"],
  ["Gül", "Gül'ün"],
  ["Ali", "Ali'nin"],
  ["Kai", "Kai'nin"],
  ["Jarvis", "Jarvis'in"],
  ["ALİ", "ALİ'nin"],
])("uses Turkish possessive for %s", (name, expected) => {
  expect(possessiveName(name)).toBe(expected);
});

it("shares one snapshot poll with background watchers and pauses hidden view-only polling", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const root = createRoot(document.createElement("div"));
  function Consumer() {
    useAssistantSnapshot();
    return null;
  }
  const listener = vi.fn();
  let stop: (() => void) | undefined;
  try {
    const request = vi.mocked(hostToolRequest);
    request.mockResolvedValue({ snapshot: { profile: { name: "Initial" } } } as never);
    await act(async () => root.render(createElement(Consumer)));
    const initialReads = request.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(request).toHaveBeenCalledTimes(initialReads);

    stop = watchAssistantSnapshot(listener);
    request.mockResolvedValue({ snapshot: { profile: { name: "Updated" } } } as never);
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(request).toHaveBeenCalledTimes(initialReads + 1);
    expect(listener).toHaveBeenCalledTimes(1);

    stop();
    stop = undefined;
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(request).toHaveBeenCalledTimes(initialReads + 1);
  } finally {
    stop?.();
    await act(async () => root.unmount());
    visibility.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
it("keeps polling snapshots when an older Host can change supervision on profile.get", async () => {
  vi.useFakeTimers();
  const request = vi.mocked(hostToolRequest);
  request.mockResolvedValue({
    snapshot: { profile: { enabled: false, setupComplete: true } },
  } as never);
  const stop = watchAssistantSnapshot(vi.fn(), "profile");
  try {
    await vi.advanceTimersByTimeAsync(0);
    request.mockClear();
    vi.mocked(captureAssistantHostRead).mockResolvedValueOnce({
      ...(await captureAssistantHostRead()),
      passiveProfile: undefined,
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[3]).toMatchObject({ op: "snapshot" });
  } finally {
    stop();
    vi.useRealTimers();
  }
});
it("checks only the inactive profile between delivery ticks and sees activation on the same tick", async () => {
  vi.useFakeTimers();
  const request = vi.mocked(hostToolRequest);
  const inactive = { name: "A", enabled: false, setupComplete: true };
  const active = { ...inactive, enabled: true };
  const listener = vi.fn();
  request.mockResolvedValue({ snapshot: { profile: inactive } } as never);
  const stop = watchAssistantSnapshot(listener, "profile");
  try {
    await vi.advanceTimersByTimeAsync(0);
    request.mockClear();
    listener.mockClear();
    request.mockResolvedValue({ profile: inactive } as never);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(request.mock.calls.map((args) => args[3])).toEqual([
      { op: "profile.get" },
      { op: "profile.get" },
    ]);
    expect(listener).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({ profile: active } as never);
    request.mockResolvedValue({ snapshot: { profile: active } } as never);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(request.mock.calls.at(-1)?.[3]).toMatchObject({ op: "snapshot" });
    expect(latestAssistantSnapshot()?.profile.enabled).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    request.mockClear();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(request.mock.calls.map((args) => args[3])).toEqual([
      { op: "snapshot", omitActionHistory: true, limit: 100 },
    ]);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("loads current work immediately when a full view joins inactive delivery polling", async () => {
  vi.useFakeTimers();
  const request = vi.mocked(hostToolRequest);
  const profile = { enabled: true, setupComplete: false };
  request.mockResolvedValue({ snapshot: { profile } } as never);
  const stop = watchAssistantSnapshot(vi.fn(), "profile");
  let stopView: (() => void) | undefined;
  try {
    await vi.advanceTimersByTimeAsync(0);
    request.mockResolvedValueOnce({ profile } as never);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(request.mock.calls.at(-1)?.[3]).toEqual({ op: "profile.get" });
    request.mockClear();
    stopView = watchAssistantSnapshot(vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[3]).toMatchObject({ op: "snapshot" });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(request.mock.calls.at(-1)?.[3]).toMatchObject({ op: "snapshot" });
  } finally {
    stopView?.();
    stop();
    vi.useRealTimers();
  }
});

it("honors an explicit refresh that joins an inactive profile read", async () => {
  vi.useFakeTimers();
  const request = vi.mocked(hostToolRequest);
  const profile = { enabled: false, setupComplete: true };
  request.mockResolvedValue({ snapshot: { profile } } as never);
  const stop = watchAssistantSnapshot(vi.fn(), "profile");
  try {
    await vi.advanceTimersByTimeAsync(0);
    request.mockClear();
    const probe = Promise.withResolvers<{ profile: typeof profile }>();
    request.mockReturnValueOnce(probe.promise as never);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(request.mock.calls[0]?.[3]).toEqual({ op: "profile.get" });
    const refresh = refreshAssistant();
    probe.resolve({ profile });
    await refresh;
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[3]).toMatchObject({ op: "snapshot" });
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("uses setup navigation until a name exists, and keeps the chosen name unchanged", () => {
  expect(assistantIdentity(undefined, "en")).toMatchObject({
    name: "",
    title: "Set up",
    room: "Set up",
    setupComplete: false,
  });
  const profile = {
    name: "Emir",
    showTitle: true,
    setupComplete: true,
    voiceSetupComplete: false,
  } as any;
  expect(assistantIdentity(profile, "en")).toMatchObject({
    title: "Assistant Emir",
    room: "Room for Emir",
  });
  expect(assistantIdentity({ ...profile, showTitle: false }, "tr")).toMatchObject({
    title: "Emir",
    room: "Emir'in room",
  });
  expect(assistantIdentity({ ...profile, name: "X" }, "tr").room).toBe("Room for X");
});

it("does not re-notify consumers for an unchanged 15 s poll, and notifies once for a changed one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  let renders = 0;
  let latest: { snapshot?: { profile?: { name?: string } } | null; loading?: boolean } | undefined;
  function Consumer() {
    renders++;
    latest = useAssistantSnapshot();
    return null;
  }
  const snapshot = (name: string) => ({ snapshot: { profile: { name } } });
  try {
    vi.mocked(hostToolRequest).mockResolvedValue(snapshot("Emir") as never);
    await act(async () => root.render(createElement(Consumer)));
    await act(() => refreshAssistant());
    expect(latest?.snapshot?.profile?.name).toBe("Emir");
    const rendersAfterLoad = renders;
    const calls = vi.mocked(hostToolRequest).mock.calls.length;

    await act(async () => vi.advanceTimersByTimeAsync(15000));
    expect(vi.mocked(hostToolRequest).mock.calls.length).toBe(calls + 1);
    expect(renders).toBe(rendersAfterLoad);

    vi.mocked(hostToolRequest).mockResolvedValue(snapshot("Mert") as never);
    await act(async () => vi.advanceTimersByTimeAsync(15000));
    expect(renders).toBe(rendersAfterLoad + 1);
    expect(latest?.snapshot?.profile?.name).toBe("Mert");
    expect(latest?.loading).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("selected consumers skip heartbeat-only changes and background refreshes, and the plain form sees every change", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  let selectedRenders = 0;
  let labelRenders = 0;
  function Label() {
    labelRenders++;
    return useAssistantIdentity().room;
  }
  let plainRenders = 0;
  let selected: string | null | undefined;
  function Selected() {
    selectedRenders++;
    selected = useAssistantSnapshot((state) => state.environmentId);
    return null;
  }
  function Plain() {
    plainRenders++;
    useAssistantSnapshot();
    return null;
  }
  const reply = (heartbeat: number) => ({
    snapshot: { profile: { name: "A" }, lastHeartbeatAt: heartbeat },
  });
  try {
    vi.mocked(hostToolRequest).mockResolvedValue(reply(1) as never);
    await act(async () =>
      root.render(
        createElement(
          "div",
          null,
          createElement(Selected),
          createElement(Plain),
          createElement(Label),
        ),
      ),
    );
    await act(() => refreshAssistant());
    expect(selected).toBe("env");
    const selectedBase = selectedRenders;
    const labelBase = labelRenders;
    const plainBase = plainRenders;

    await act(() => refreshAssistantQuietly());
    expect(selectedRenders).toBe(selectedBase);
    expect(plainRenders).toBe(plainBase);

    vi.mocked(hostToolRequest).mockResolvedValue(reply(2) as never);
    await act(() => refreshAssistantQuietly());
    expect(selectedRenders).toBe(selectedBase);
    expect(plainRenders).toBe(plainBase + 1);
    expect(labelRenders).toBe(labelBase);

    const { captureAssistantHostRead } = await import("./assistantHostRead");
    vi.mocked(captureAssistantHostRead).mockResolvedValueOnce({ environmentId: "env-2" } as never);
    await act(() => refreshAssistantQuietly());
    expect(selected).toBe("env-2");
    expect(selectedRenders).toBe(selectedBase + 1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps unchanged snapshot slices by reference and shows only the changed one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  let jobsRenders = 0;
  let jobs: unknown;
  let notes: unknown;
  function Jobs() {
    jobsRenders++;
    jobs = useAssistantSnapshot((state) => state.snapshot?.jobs);
    notes = useAssistantSnapshot((state) => state.snapshot?.notes);
    return null;
  }
  const reply = (state: string) => ({
    snapshot: {
      profile: { name: "A" },
      jobs: [{ id: "j1", state }],
      notes: [{ id: "n1", text: "same" }],
    },
  });
  try {
    vi.mocked(hostToolRequest).mockResolvedValue(reply("running") as never);
    await act(async () => root.render(createElement(Jobs)));
    await act(() => refreshAssistantQuietly());
    const notesBefore = notes;
    const rendersBefore = jobsRenders;

    vi.mocked(hostToolRequest).mockResolvedValue(reply("done") as never);
    await act(() => refreshAssistantQuietly());
    expect(jobs).toEqual([{ id: "j1", state: "done" }]);
    expect(notes).toBe(notesBefore);
    expect(jobsRenders).toBe(rendersBefore + 1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("a mutation refresh reads after an in-flight poll and never flips loading", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const seenLoading: boolean[] = [];
  const seenNames: (string | undefined)[] = [];
  let name: string | undefined;
  function Watcher() {
    const current = useAssistantSnapshot();
    seenLoading.push(current.loading);
    name = current.snapshot?.profile.name;
    seenNames.push(name);
    return null;
  }
  const reply = (name: string) => ({ snapshot: { profile: { name } } });
  try {
    vi.mocked(hostToolRequest).mockResolvedValue(reply("Old") as never);
    await act(async () => root.render(createElement(Watcher)));
    await act(() => refreshAssistant());
    seenLoading.length = 0;

    let release!: (value: unknown) => void;
    vi.mocked(hostToolRequest).mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)) as never,
    );
    let poll!: Promise<void>;
    await act(async () => {
      poll = refreshAssistantQuietly();
    });
    vi.mocked(hostToolRequest).mockResolvedValueOnce({ ok: true } as never);
    vi.mocked(hostToolRequest).mockResolvedValue(reply("New") as never);
    const mutation = assistantRequest({ op: "profile.update", name: "New" } as never);
    await act(async () => release(reply("Stale")));
    await act(async () => {
      await poll;
      await mutation;
    });
    expect(seenLoading).not.toContain(true);
    // The pre-mutation poll result is dropped, so the UI never shows it even briefly.
    expect(seenNames).not.toContain("Stale");
    expect(name).toBe("New");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("applies confirmed note deletions without waiting for the Room refresh", async () => {
  const first = { id: "one", updatedAt: 1 };
  const second = { id: "two", updatedAt: 1 };
  const newer = { ...second, updatedAt: 2 };
  const oldReply = { snapshot: { notes: [first, newer] } };
  const newReply = { snapshot: { notes: [newer] } };
  const staleRead = Promise.withResolvers<typeof oldReply>();
  const reconciliation = Promise.withResolvers<typeof newReply>();
  const request = vi.mocked(hostToolRequest);
  request.mockResolvedValueOnce(oldReply);
  await refreshAssistant();
  request.mockImplementationOnce(() => staleRead.promise);
  const callsBeforePoll = request.mock.calls.length;
  const poll = refreshAssistantQuietly();
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(callsBeforePoll + 1));
  const callsBeforeDelete = request.mock.calls.length;
  request.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true });
  for (const note of [first, second]) {
    await expect(
      assistantRequest(
        { op: "notes.delete", id: note.id, expectedUpdatedAt: note.updatedAt },
        "env",
        {
          deferNoteRefresh: true,
        },
      ),
    ).resolves.toEqual({ ok: true });
  }
  expect(request.mock.calls.slice(callsBeforeDelete).map((call) => call[3])).toEqual([
    { op: "notes.delete", id: first.id, expectedUpdatedAt: first.updatedAt },
    { op: "notes.delete", id: second.id, expectedUpdatedAt: second.updatedAt },
  ]);
  request.mockImplementationOnce(() => reconciliation.promise);
  finishAssistantNoteDeletion("env", [first, second]);
  expect(latestAssistantSnapshot()?.notes).toEqual([newer]);
  const callsBeforeRefresh = request.mock.calls.length;
  staleRead.resolve(oldReply);
  await poll;
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(callsBeforeRefresh + 1));
  expect(latestAssistantSnapshot()?.notes).toEqual([newer]);
  reconciliation.resolve(newReply);
  await refreshAssistantQuietly();
  expect(request).toHaveBeenCalledTimes(callsBeforeRefresh + 1);
});

it("refreshes briefing.daily without action history in the background and with full history when Room is mounted", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const request = vi.mocked(hostToolRequest);
  const snapshotReply = { snapshot: { profile: { name: "Ready" } } };
  function Room() {
    useAssistantSnapshot("room");
    return null;
  }
  try {
    request.mockResolvedValue(snapshotReply as never);
    await refreshAssistant();
    request.mockClear();

    request
      .mockResolvedValueOnce({ ok: true, snapshot: snapshotReply.snapshot } as never)
      .mockResolvedValueOnce(snapshotReply as never);
    await assistantRequest({ op: "briefing.daily", day: "2026-12-17" });
    expect(request.mock.calls.map((call) => call[3])).toEqual([
      { op: "briefing.daily", day: "2026-12-17" },
      { op: "snapshot", limit: 100, omitActionHistory: true },
    ]);

    await act(async () => root.render(createElement(Room)));
    request.mockClear();

    request
      .mockResolvedValueOnce({ ok: true, snapshot: snapshotReply.snapshot } as never)
      .mockResolvedValueOnce(snapshotReply as never);
    await assistantRequest({ op: "briefing.daily", day: "2026-12-17" });
    expect(request.mock.calls.map((call) => call[3])).toEqual([
      { op: "briefing.daily", day: "2026-12-17" },
      { op: "snapshot", limit: 100 },
    ]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
