import { expect, it } from "vitest";
import { EmbeddedLink } from "./embedded-link";
import { seedEmbeddedPage } from "./embedded-seed";

function desktop() {
  const calls: { method: string; params: any; sessionId?: string }[] = [];
  let scripts = 0;
  const link: EmbeddedLink = new EmbeddedLink(
    { id: "id", address: "https://a.example/" },
    {
      send: (raw) => {
        const message = JSON.parse(raw);
        calls.push(message);
        const result =
          message.method === "Target.attachToTarget"
            ? { sessionId: "S" }
            : { identifier: `script-${++scripts}` };
        link.receive(JSON.stringify({ type: "result", id: message.id, result }));
      },
      close: () => {},
    },
    "unused",
  );
  const methods = () => calls.map(({ method }) => method);
  return { link, calls, methods };
}
const navigated = (url: string, sessionId = "S") => ({
  method: "Page.frameNavigated",
  params: { frame: { url } },
  sessionId,
});
const storageOf = (origin: string) => ({
  origin,
  localStorage: [{ name: "token", value: "</script>'\"" }],
});

it("writes local storage once per origin, so signing out later stays signed out", async () => {
  const { link, calls, methods } = desktop();
  const seen = await seedEmbeddedPage(link, {
    cookies: [],
    origins: [
      storageOf("https://a.example"),
      storageOf("https://b.example"),
      { origin: "https://empty.example", localStorage: [] },
    ],
  });
  const scripts = calls.filter(({ method }) => method.endsWith("EvaluateOnNewDocument"));
  expect(scripts).toHaveLength(2);
  const stored: Record<string, string> = {};
  const run = (origin: string, source: string) =>
    new Function("location", "localStorage", source)(
      { origin },
      { setItem: (name: string, value: string) => (stored[name] = value) },
    );
  run("https://b.example", scripts[0]!.params.source);
  expect(stored).toEqual({});
  run("https://a.example", scripts[0]!.params.source);
  expect(stored).toEqual({ token: "</script>'\"" });

  seen!(navigated("https://a.example/", "another session"));
  seen!(navigated("https://other.example/"));
  expect(methods()).not.toContain("Page.removeScriptToEvaluateOnNewDocument");
  seen!(navigated("https://a.example/home"));
  expect(calls.at(-1)).toMatchObject({
    method: "Page.removeScriptToEvaluateOnNewDocument",
    params: { identifier: "script-1" },
  });
  seen!(navigated("https://b.example/"));
  expect(methods().at(-1)).toBe("Target.detachFromTarget");
});

it("fills the page's own cookie store and leaves no session behind", async () => {
  const { link, calls, methods } = desktop();
  const base = { value: "1", domain: "a.example", path: "/", httpOnly: true, secure: true };
  const seen = await seedEmbeddedPage(link, {
    cookies: [
      { ...base, name: "session", expires: -1, sameSite: "Lax" },
      { ...base, name: "kept", expires: 2_000_000_000, sameSite: "None" },
    ],
    origins: [],
  });
  expect(seen).toBeUndefined();
  expect(methods()).toEqual([
    "Target.attachToTarget",
    "Network.setCookies",
    "Target.detachFromTarget",
  ]);
  const [session, kept] = calls[1]!.params.cookies;
  expect(session).not.toHaveProperty("expires");
  expect(kept).toMatchObject({ name: "kept", expires: 2_000_000_000, httpOnly: true });
});
