import { createHash, randomUUID } from "node:crypto";
import { open, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { discoverChromeEndpoint } from "../social/browser/existing-chrome-discovery";

export type DocumentSession = {
  send(method: string, params: Record<string, unknown>): Promise<unknown>;
};

export function browserOrigin(value: unknown) {
  if (typeof value === "string" && value.length <= 300 && URL.canParse(value)) {
    const url = new URL(value);
    if (url.protocol === "https:" && (value === url.origin || value === url.origin + "/"))
      return url.origin;
  }
  throw new Error("Expected an exact HTTPS origin without path or credentials.");
}

// Only fixed operations run in an isolated world. Never return signed link URLs to the caller.
async function documentOperation(input: { origin: string; selector?: string; href?: string }) {
  if (location.origin !== input.origin || location.protocol !== "https:") throw Error();
  const eligible = (a: HTMLAnchorElement) =>
    a.origin === input.origin &&
    a.protocol === "https:" &&
    !a.username &&
    !a.password &&
    a.getClientRects().length &&
    getComputedStyle(a).visibility === "visible";
  if (input.selector === undefined && input.href === undefined) {
    const links = [];
    for (const a of Array.from(document.links)) {
      if (a instanceof HTMLAnchorElement && eligible(a) && a.href.length <= 4096)
        links.push({ name: a.innerText.trim().slice(0, 160), href: a.href });
      if (links.length === 100) break;
    }
    return { text: document.body.innerText.slice(0, 20000), links };
  }
  const anchor =
    input.selector !== undefined
      ? document.querySelector(input.selector)
      : Array.from(document.links).find((a) => a.href === input.href);
  if (!(anchor instanceof HTMLAnchorElement) || !eligible(anchor) || anchor.href !== input.href)
    throw Error();
  // The timer covers stalled headers, reads and orphaned streams, not total transfer time.
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timer = setTimeout(abort, 20_000);
  const response = await fetch(anchor.href, {
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    signal: controller.signal,
  });
  if (
    response.status !== 200 ||
    !response.body ||
    /html|javascript|xml/i.test(response.headers.get("content-type") ?? "")
  ) {
    clearTimeout(timer);
    abort();
    throw Error();
  }
  // Keep the reader in the isolated world. Each Host pull waits for the previous disk write.
  const reader = response.body.getReader({ mode: "byob" });
  return {
    async next() {
      clearTimeout(timer);
      timer = setTimeout(abort, 20_000);
      const { done, value } = await reader.read(new Uint8Array(192 * 1024));
      if (controller.signal.aborted) throw Error();
      if (done) {
        clearTimeout(timer);
        return null;
      }
      let part = "";
      for (let i = 0; i < value.length; i += 16384)
        part += String.fromCharCode(...value.subarray(i, i + 16384));
      return btoa(part);
    },
    cancel() {
      clearTimeout(timer);
      abort();
    },
  };
}

async function saveDocument(
  session: DocumentSession,
  objectId: string,
  root: string,
  authorized: () => Promise<boolean>,
) {
  const base = join(await realpath(root), "document-" + randomUUID());
  const partial = base + ".part";
  const file = await open(partial, "wx", 0o600);
  let bytes = 0;
  const header = Buffer.alloc(5);
  try {
    try {
      for (;;) {
        if (!(await authorized())) throw new Error("Browser access expired.");
        const reply = (await session.send("Runtime.callFunctionOn", {
          objectId,
          functionDeclaration: "function(){return this.next()}",
          awaitPromise: true,
          returnByValue: true,
        })) as { result: { value: unknown }; exceptionDetails?: unknown };
        if (reply.exceptionDetails) throw new Error("Browser download interrupted.");
        const part = reply.result.value;
        if (part === null) break;
        if (
          typeof part !== "string" ||
          !part.length ||
          part.length > 256 * 1024 ||
          part.length % 4 !== 0
        )
          throw new Error("Invalid browser download chunk.");
        const chunk = Buffer.from(part, "base64");
        if (!chunk.length || chunk.toString("base64") !== part)
          throw new Error("Invalid browser download chunk.");
        if (bytes < header.length) chunk.copy(header, bytes);
        await file.writeFile(chunk);
        bytes += chunk.length;
      }
    } finally {
      await file.close();
    }
    if (!bytes) throw new Error("Empty browser download.");
    if (!(await authorized())) throw new Error("Browser access expired.");
    const path = base + (header.toString() === "%PDF-" ? ".pdf" : ".bin");
    await rename(partial, path);
    return { path, bytes };
  } catch (error) {
    await unlink(partial).catch(() => {});
    throw error;
  }
}

export async function browserDocument(
  session: DocumentSession,
  origin: string,
  authorized: () => Promise<boolean>,
  options: { root?: string; selector?: string; href?: string; linkId?: string } = {},
) {
  const { frameTree } = (await session.send("Page.getFrameTree", {})) as {
    frameTree: { frame: { id: string; loaderId: string; url: string } };
  };
  const frame = frameTree.frame;
  if (new URL(frame.url).origin !== browserOrigin(origin)) throw new Error("Browser page changed.");
  const { executionContextId } = (await session.send("Page.createIsolatedWorld", {
    frameId: frame.id,
  })) as { executionContextId: number };
  const run = async (extra: { href?: string; selector?: string }) => {
    if (!(await authorized())) throw new Error("Browser access expired.");
    const response = (await session.send("Runtime.evaluate", {
      contextId: executionContextId,
      returnByValue: extra.href === undefined,
      awaitPromise: true,
      timeout: 18000,
      expression:
        "(" + documentOperation.toString() + ")(" + JSON.stringify({ origin, ...extra }) + ")",
    })) as { result: { value: unknown; objectId?: string }; exceptionDetails?: unknown };
    if (response.exceptionDetails || (!extra.href && !(await authorized())))
      throw new Error("Browser document unavailable. Check the page, access and link.");
    return extra.href ? response.result.objectId : response.result.value;
  };
  let href = options.href;
  if (!options.selector) {
    const snapshot = (await run({})) as { text: string; links: { name: string; href: string }[] };
    const links = snapshot.links.map((link) => ({
      ...link,
      linkId: createHash("sha256")
        .update(JSON.stringify([frame.loaderId, frame.url, link.href]))
        .digest("hex"),
    }));
    if (!options.linkId)
      return {
        origin,
        text: snapshot.text,
        links: links.map(({ name, linkId }) => ({ name, linkId })),
      };
    href = links.find((link) => link.linkId === options.linkId)?.href;
    if (!href) throw new Error("Chrome link changed. Refresh the tab snapshot.");
  }
  if (!options.root) throw new Error("Missing conversation folder.");
  if (!href) throw new Error("Missing document link.");
  const objectId = await run({ selector: options.selector, href });
  if (typeof objectId !== "string" || !objectId)
    throw new Error("Browser download stream unavailable.");
  try {
    return await saveDocument(session, objectId, options.root, authorized);
  } finally {
    await session
      .send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: "function(){this.cancel()}",
      })
      .catch(() => {});
    await session.send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

export async function chromeDocument(
  origin: string,
  authorized: () => Promise<boolean>,
  approve: () => Promise<boolean>,
  options: { root?: string; linkId?: string } = {},
  connect = async () =>
    (await import("../social/social-browser")).Cdp.connect(await discoverChromeEndpoint()),
) {
  if (
    browserOrigin(origin) !== origin ||
    !(await authorized()) ||
    !(await approve()) ||
    !(await authorized())
  )
    throw new Error("Chrome access not approved.");
  const cdp = await connect();
  try {
    const { targetInfos } = await cdp.send<{
      targetInfos: { type: string; url: string; targetId: string }[];
    }>("Target.getTargets");
    const pages = targetInfos.filter((t) => t.type === "page" && t.url.startsWith(origin + "/"));
    if (pages.length !== 1) throw new Error("Expected one open Chrome tab at the approved origin.");
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId: pages[0].targetId,
      flatten: true,
    });
    return await browserDocument(
      { send: (method, params) => cdp.send(method, params, sessionId) },
      origin,
      authorized,
      options,
    );
  } finally {
    cdp.close();
  }
}
