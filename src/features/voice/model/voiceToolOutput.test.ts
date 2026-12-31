import { expect, it, vi } from "vitest";
import { boundToolOutput, deliverToolImages } from "./voiceToolOutput";

const shot = { app: "x", windowId: 3, mimeType: "image/png", data: "QUJD", width: 4, height: 2 };

it("delivers a top-level screenshot as an image and strips base64", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const out = (await deliverToolImages(shot, image)) as Record<string, unknown>;
  expect(image).toHaveBeenCalledWith("data:image/png;base64,QUJD");
  expect(out).toMatchObject({ imageDelivered: true, width: 4, app: "x", windowId: 3 });
  expect(JSON.stringify(out)).not.toContain("QUJD");
});

it("handles the nested screenshot shape", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const out = await deliverToolImages(
    { status: "ok", screenshot: { ...shot, mimeType: "image/jpeg" } },
    image,
  );
  expect(image).toHaveBeenCalledWith("data:image/jpeg;base64,QUJD");
  expect(out).toMatchObject({ status: "ok", imageDelivered: true });
  expect(JSON.stringify(out)).not.toContain("QUJD");
});

it("reports imageDelivered false when the port is missing or rejects", async () => {
  const none = (await deliverToolImages(shot, undefined)) as Record<string, unknown>;
  expect(none).toMatchObject({
    imageDelivered: false,
    imageError: "This voice provider cannot inspect images.",
    data: "[image omitted]",
  });
  const rejected = await deliverToolImages(shot, () => ({ accepted: false, error: "too big" }));
  expect(rejected).toMatchObject({ imageDelivered: false, imageError: "too big" });
  expect(JSON.stringify(rejected)).not.toContain("QUJD");
});

it("leaves non-image and malformed results untouched", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  for (const value of [
    { status: "ok" },
    "text",
    null,
    { mimeType: "image/gif", data: "QUJD" },
    { mimeType: "image/png", data: "not base64!" },
  ])
    expect(await deliverToolImages(value, image)).toBe(value);
  expect(image).not.toHaveBeenCalled();
});

const png = (data = "QUJD") => ({
  part: { type: "image", mimeType: "image/png", data },
  info: { index: 0, inline: true, type: "image", mimeType: "image/png", width: 64, height: 48 },
});
const external = (data: Record<string, unknown>) => ({
  untrusted: true,
  source: "mcp-server",
  data: { server: "design", tool: "preview", isError: false, omittedParts: 0, ...data },
});

it("delivers an external MCP image and keeps the geometry text exactly", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const text = JSON.stringify({
    observation_id: 7,
    revision: 7,
    bounds: { x: -20, y: 0, width: 1920, height: 1080 },
  });
  const out = (await deliverToolImages(external({ text, media: [png()] }), image)) as any;
  expect(image).toHaveBeenCalledExactlyOnceWith("data:image/png;base64,QUJD");
  expect(out).toMatchObject({ untrusted: true, source: "mcp-server", imageDelivered: true });
  expect(out.data).toMatchObject({ server: "design", tool: "preview", text });
  expect(out.data.attachments).toEqual([{ ...png().info, delivered: true }]);
  expect(out.data).not.toHaveProperty("media");
  expect(JSON.stringify(out)).not.toContain("QUJD");
});

it("delivers one supported external image and drops every other payload", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const webp = {
    part: { type: "image", mimeType: "image/webp", data: "V0VC" },
    info: { index: 0 },
  };
  const audio = {
    part: { type: "audio", mimeType: "audio/wav", data: "QVVE" },
    info: { index: 3 },
  };
  const out = (await deliverToolImages(
    external({ text: "", media: [webp, png(), png("U0VD"), audio, null, "junk"] }),
    image,
  )) as any;
  expect(image).toHaveBeenCalledExactlyOnceWith("data:image/png;base64,QUJD");
  expect(out.data.attachments.map((item: any) => item.delivered)).toEqual([
    false,
    true,
    false,
    false,
  ]);
  expect(JSON.stringify(out)).not.toMatch(/QUJD|V0VC|U0VD|QVVE|junk/);
});

it("says why an external image was not delivered", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const error = async (data: Record<string, unknown>, port?: typeof image) => {
    const out = (await deliverToolImages(external(data), port)) as any;
    expect(out.imageDelivered).toBe(false);
    expect(JSON.stringify(out)).not.toContain("QUJD");
    return out.imageError;
  };
  expect(await error({ media: [png()] })).toBe("This voice provider cannot inspect images.");
  // The Host keeps the metadata of an image over its inline limit, without its bytes.
  const large = { info: { ...png().info, inline: false } };
  expect(await error({ media: [large] }, image)).toMatch(/too large.*max_size/);
  expect(await error({ omittedParts: 1 }, image)).toMatch(/not received/);
  expect(await error({ media: [png("not base64!")] }, image)).toMatch(/PNG or JPEG/);
  expect(image).not.toHaveBeenCalled();
});

it("removes base64 an external tool put in its text or structured content", async () => {
  const blob = "QUJD".repeat(400);
  const out = (await deliverToolImages(
    external({
      text: `{"a":"\\n${blob}==","x":1}`,
      structuredContent: { shot: `data:image/png;base64,${blob}`, width: 5 },
    }),
    undefined,
  )) as any;
  expect(JSON.stringify(out)).not.toContain("QUJDQUJD");
  expect(out.data.structuredContent).toEqual({ shot: "[binary omitted]", width: 5 });
  expect(out.data.text).toContain('"x":1');
  expect(out).not.toHaveProperty("imageDelivered");
});

it("leaves a plain external result and lookalike media untouched", async () => {
  const image = vi.fn(() => ({ accepted: true }));
  const plain = external({ text: "ok" });
  expect(await deliverToolImages(plain, image)).toEqual(plain);
  const lookalike = { status: "ok", data: { media: [png()] } };
  expect(await deliverToolImages(lookalike, image)).toBe(lookalike);
  expect(image).not.toHaveBeenCalled();
});

it("keeps small top-level keys and valid JSON when truncating", async () => {
  const raw = JSON.stringify({ status: "ok", nextOffset: 40, items: "x".repeat(60_000) });
  const out = JSON.parse(boundToolOutput(raw, 48_000));
  expect(out).toMatchObject({
    status: "ok",
    nextOffset: 40,
    truncated: true,
    originalLength: raw.length,
  });
  expect(out.preview.length).toBeLessThanOrEqual(8_000);
  expect(out.next).toContain("Omitted data is unknown");
  expect(out.items).toBeUndefined();
});

it("passes small output through and bounds non-object output", async () => {
  expect(boundToolOutput('{"a":1}', 100)).toBe('{"a":1}');
  const out = JSON.parse(boundToolOutput(JSON.stringify("y".repeat(500)), 100, 50));
  expect(out.truncated).toBe(true);
});
