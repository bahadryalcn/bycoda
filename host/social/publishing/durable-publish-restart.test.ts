import { afterEach, expect, it, vi } from "vitest";
import { SocialHttp } from "../../../src/integrations/social/adapter";
import { createThreadsAdapter } from "../../../src/integrations/social/adapters/threads";
import type { SocialJob } from "../../../src/features/social/model/social";
import { fixture, runCleanups } from "../social-test-support";

afterEach(runCleanups);

/** A scheduled Threads post on a Host whose Threads answers come from `state`. */
async function scheduled() {
  const s = await fixture();
  const state = { container: "IN_PROGRESS", publishAnswer: 200 };
  const posted: string[] = [];
  const fetcher = vi.fn(async (raw: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(raw));
    if (init?.method === "POST") posted.push(url.pathname);
    if (url.searchParams.get("fields") === "status")
      return Response.json({ status: state.container });
    if (url.searchParams.get("fields") === "permalink") return Response.json({});
    if (url.pathname.endsWith("/threads_publish"))
      return state.publishAnswer === 200
        ? Response.json({ id: "9001" })
        : Response.json({ error: {} }, { status: state.publishAnswer });
    return Response.json({ id: "2000" });
  });
  const now = () => s.clock.value;
  s.adapters.threads = createThreadsAdapter(new SocialHttp(fetcher as typeof fetch, now), now);
  const account = await s.account("threads");
  await s.store.db
    .prepare(
      "UPDATE social_records SET value=json_set(value,'$.platformId','1001') WHERE kind='account' AND id=?",
    )
    .run(account.id);
  const campaign = await s.campaign([account]);
  const [job] = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
  await s.enable();
  return { s, state, posted, read: () => s.call<SocialJob>("jobs.status", { id: job!.id }) };
}

it("uses the container it prepared before a restart and publishes it once", async () => {
  const { s, state, posted, read } = await scheduled();
  await s.social.tick();
  expect(await read()).toMatchObject({
    status: "queued",
    preparation: { threadsMedia: { containerId: "2000" } },
  });
  state.container = "FINISHED";
  s.clock.value += 60_000;
  await s.restart();
  await s.social.tick();
  expect(await read()).toMatchObject({ status: "succeeded", platformId: "9001" });
  expect(posted).toEqual(["/v1.0/1001/threads", "/v1.0/1001/threads_publish"]);
});

it("holds an unanswered publish for review and never repeats it", async () => {
  const { s, state, posted, read } = await scheduled();
  state.container = "FINISHED";
  state.publishAnswer = 500;
  await s.social.tick();
  expect(await read()).toMatchObject({ status: "review" });
  state.publishAnswer = 200;
  s.clock.value += 60 * 60_000;
  await s.restart();
  await s.social.tick();
  expect((await read()).status).toBe("review");
  expect(posted.filter((path) => path.endsWith("/threads_publish"))).toHaveLength(1);
});
