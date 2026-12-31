import { matchSpokenName } from "../../src/shared/model/voice-realtime/voicePhoneticMatch";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";

type Project = { id: string; name: string };
type OpenWindow = { app: string; title: string; foreground?: boolean };
type Candidate = { kind: "project" | "window" | "app"; name: string; id?: string };
/**
 * What this Host adds to a spoken request for the assistant that carries it out. It stays on the
 * Host: a speech provider never receives these names, and the owner's words are never changed.
 */
export type VoiceTurnFacts = {
  foreground?: { app: string; title: string };
  /** Names that exist here now and sound like the owner's words. */
  soundsLike?: (Candidate & { heard: string; ambiguous?: true })[];
};

/** The request does not wait longer than this for a slow desktop. */
const DEADLINE_MS = 1_500;
const MAX_WORDS = 40;
const MAX_CANDIDATES = 120;
const MAX_NAMES = 5;
/** A name is said in at most this many words here. */
const RUN = 3;

async function within<T>(work: () => Promise<T[]>, ms: number): Promise<T[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<T[]>((resolve) => {
        timer = setTimeout(() => resolve([]), ms);
      }),
    ]);
  } catch {
    // Computer Use can be off, stopped or refused; the request goes on without its facts.
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function namesHeard(text: string, candidates: readonly Candidate[]) {
  const words = (text.match(/[\p{L}\p{M}\p{N}'’]+/gu) ?? []).slice(0, MAX_WORDS);
  const found = new Map<
    string,
    { candidate: Candidate; heard: string; score: number; ambiguous: boolean }
  >();
  for (let start = 0; start < words.length; start++)
    for (let length = 1; length <= RUN && start + length <= words.length; length++) {
      const heard = words.slice(start, start + length).join(" ");
      if (heard.length < 3) continue;
      const match = matchSpokenName(heard, candidates);
      if (!match) continue;
      const key = `${match.candidate.kind}:${match.candidate.id ?? match.candidate.name}`;
      const best = found.get(key);
      if (!best || match.score > best.score) found.set(key, { ...match, heard });
    }
  return [...found.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_NAMES)
    .map(({ candidate, heard, ambiguous }) => ({
      ...candidate,
      name: truncateGraphemes(candidate.name, 200),
      heard,
      ...(ambiguous ? { ambiguous: true as const } : {}),
    }));
}

/** `projects` and `windows` list only what the caller may show the assistant. */
export async function voiceTurnFacts(
  text: string,
  sources: { projects(): Promise<Project[]>; windows(): Promise<OpenWindow[]> },
  deadlineMs = DEADLINE_MS,
): Promise<VoiceTurnFacts> {
  const [projects, windows] = await Promise.all([
    within(() => sources.projects(), deadlineMs),
    within(() => sources.windows(), deadlineMs),
  ]);
  const apps = [...new Set(windows.map(({ app }) => app).filter(Boolean))];
  const candidates: Candidate[] = [
    ...projects.map(({ id, name }) => ({ kind: "project" as const, id, name })),
    ...apps.map((name) => ({ kind: "app" as const, name })),
    ...windows
      .filter(({ title }) => title)
      .map(({ title }) => ({ kind: "window" as const, name: title })),
  ].slice(0, MAX_CANDIDATES);
  const soundsLike = namesHeard(text, candidates);
  const front = windows.find(({ foreground }) => foreground);
  return {
    ...(front
      ? {
          foreground: {
            app: truncateGraphemes(front.app, 200),
            title: truncateGraphemes(front.title, 300),
          },
        }
      : {}),
    ...(soundsLike.length ? { soundsLike } : {}),
  };
}
