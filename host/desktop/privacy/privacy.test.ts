import { expect, it, vi } from "vitest";
import { decodePng, encodePng } from "../../devices/device-frame-fit";
import { createByPilotWindows } from "../bypilot-windows";
import { renderSnapshotTree } from "../desktop-snapshot-pages";
import { paintMasks, privateRegions, shieldFrame } from "./frame";
import { maskFields, maskText, protectedWindow, requireObservable } from "./text";

const box = (text: string, x: number, y = 0.5) => ({ text, x, y, width: 0.1, height: 0.1 });
const bounds = { x: -100, y: 40, width: 200, height: 100 };
const image = async () => ({
  data: (await encodePng(100, 50, new Uint8Array(100 * 50 * 3).fill(255))).toString("base64"),
  width: 100,
  height: 50,
});

it.each([
  ["-----BEGIN RSA PRIVATE KEY-----\nABCDEF\n-----END RSA PRIVATE KEY-----", "private-key"],
  ["-----BEGIN OPENSSH PRIVATE KEY-----\ntruncated", "private-key"],
  ["eyJhbGciOiJIUzI1NiJ9.eyJmb28iOjF9.abcd1234", "jwt"],
  ["sk-proj-abcDEF1234567890", "token"],
  ["ghp_abcdef0123456789abcdef0123456789abcdef", "token"],
  ["AKIAIOSFODNN7EXAMPLE", "token"],
  ["4111 1111 1111 1111", "card"],
  ["3782-822463-10005", "card"],
  ["Password: horse battery staple", "password"],
])("masks %s in text and across OCR line and word targets", (secret, kind) => {
  const marker = "[redacted:" + kind + "]";
  expect(maskText(secret)).toBe(marker);
  const i = Math.ceil(secret.length / 2);
  const lines = [box(secret.slice(0, i), 0.25), box(secret.slice(i), 0.75)];
  const result = shieldFrame(lines.flatMap((line) => [line, { ...line, word: true }]));
  expect(result.matches.map((item) => item.text)).toEqual([marker, marker]);
  expect(result.fullText).toBe(marker + "\n" + marker);
  expect(result.masks).toHaveLength(4);
});

it("keeps ordinary orders, invalid check digits, hashes and unrelated buttons", () => {
  for (const text of [
    "order #1234567890123456",
    "4111 1111 1111 1112",
    "0000000000000000",
    "d8c7772ca5057fa62150a9c04bc734847d9b2718",
    "Save",
    "Account settings",
    "Forgot password? Reset it here",
    "Password settings",
    "Şifre değiştir",
    "created 1789012345678",
  ])
    expect(maskText(text)).toBe(text);
  expect(protectedWindow("Notepad", "Shopping list")).toBe(false);
  for (const title of [
    "How to hash passwords - Stack Overflow - Google Chrome",
    "Goal keeper statistics - Firefox",
    "bitwarden.ts - my-project - Visual Studio Code",
  ])
    expect(protectedWindow("chrome.exe", title)).toBe(false);
});

it("masks a secret on its own line, not the words and buttons around it", () => {
  for (const text of [
    "Basically everything works fine",
    "Basic settings\nEnable dark mode.\nSave changes.",
    "Asia Pacific region overview",
    "Send msg. Check your inbox today",
    "Password:\nSign in",
    "API key:\nCreate new key",
    "npm_config_registry_override",
  ])
    expect(maskText(text)).toBe(text);
  expect(maskText("ghp_abcdef0123456789\nSave changes")).toBe("[redacted:token]\nSave changes");
  expect(maskText("Authorization: Bearer abcdefghijklmnop")).toBe("[redacted:token]");
  expect(maskText("Password:\nhunter22")).toBe("[redacted:password]");
  const wrapped =
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0\nNTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9P\nCopy";
  expect(maskText(wrapped)).toBe("[redacted:jwt]\nCopy");
});

it("hides the value of a field labelled as a password, not the controls around it", () => {
  const tree = maskFields({
    role: "window",
    name: "Reset password",
    children: [
      { role: "textbox", name: "New password", value: "hunter2" },
      { role: "button", name: "Forgot password?" },
      { role: "link", name: "Secure checkout" },
    ],
  });
  expect(tree.name).toBe("Reset password");
  expect(tree.children[0]).toMatchObject({ name: "New password", value: "[redacted:password]" });
  expect(tree.children[1].name).toBe("Forgot password?");
  expect(tree.children[2].name).toBe("Secure checkout");
});

it("returns a picture without any text, such as a game or a canvas", async () => {
  const raw = await image();
  const rgb = new Uint8Array(100 * 50 * 3).fill(255, 0, 150);
  const data = (await encodePng(100, 50, rgb)).toString("base64");
  const worker = createByPilotWindows({
    executor: async () => ({ ok: true, width: 100, height: 50, matches: [] }),
  });
  const masked = await worker.maskWindowImage({ ...raw, data });
  const pixels = await decodePng(Buffer.from(masked, "base64"));
  expect(pixels?.data).toEqual(rgb);
});

it("masks secure subtrees and flags before helper schemas can discard them, preserving refs", () => {
  const { text, refs } = renderSnapshotTree(
    {
      role: "window",
      children: [
        {
          role: "AXSecureTextField",
          value: "unstructured",
          ref_id: "@s:1",
          children: [{ text: "hidden" }],
        },
        { role: "edit", is_password: true, value: "guessable", name: "mirror" },
        { role: "button", name: "Save", ref_id: "@s:2" },
      ],
    },
    "s",
  );
  expect(text).not.toMatch(/unstructured|hidden|guessable|mirror/);
  expect(text).toContain("Save");
  expect(refs).toEqual(new Set(["@s:1", "@s:2"]));
  expect(maskFields({ states: ["protected"], value: "private" }).value).toBe("[redacted:password]");
});

it.each([
  "1Password.exe",
  "Bitwarden",
  "KeePass",
  "KeePassXC.app",
  "LastPass",
  "Dashlane",
  "Proton Pass",
  "Keeper",
  "NordPass",
  "Enpass",
  "Passwords",
  "Keychain Access",
  "com.apple.Passwords",
  "keeperpasswordmanager.exe",
])("refuses the app %s", (app) => {
  expect(() => requireObservable(app)).toThrow(/PASSWORD_MANAGER_BLOCKED/);
});

it.each([
  "Vault | 1Password - Google Chrome",
  "Bitwarden Web vault - Firefox",
  "Keeper® Password Manager - Edge",
  "Password Manager - Google Chrome",
  "Passwords — Firefox",
])("refuses the web vault %s", (title) => {
  expect(() => requireObservable("Browser", title)).toThrow(/PASSWORD_MANAGER_BLOCKED/);
});

it("covers a clipped password manager on a scaled negative-origin monitor, and removes its OCR", async () => {
  const areas = privateRegions(
    [
      {
        id: "42",
        app: "KeePassXC",
        title: "",
        bounds: {
          x: -140,
          y: 40,
          width: 120,
          height: 100,
        },
      },
    ],
    bounds,
  );
  const frame = shieldFrame([box("vault", 0.2), box("Save", 0.8)], areas);
  expect(frame.fullText).toBe("Save");
  expect(frame.matches).toEqual([box("Save", 0.8)]);
  const pixels = await decodePng(Buffer.from(await paintMasks(await image(), frame), "base64"));
  expect(pixels).toMatchObject({ width: 100, height: 50, channels: 3 });
  expect(pixels?.data[(49 * 100 + 39) * 3]).toBe(0);
  expect(pixels?.data[80 * 3]).toBe(255);
});

it("uses the supplied PNG once and blacks out every fragment without moving the target", async () => {
  const raw = await image();
  const executor = vi.fn(async () => ({
    ok: true,
    width: 100,
    height: 50,
    matches: [box("ghp_abcdef", 0.2), box("9876543210", 0.8)],
  }));
  const worker = createByPilotWindows({ executor });
  const masked = await worker.maskWindowImage(raw);
  expect(executor).toHaveBeenCalledExactlyOnceWith(
    { op: "ocrImage", input: raw },
    expect.any(Number),
  );
  const pixels = await decodePng(Buffer.from(masked, "base64"));
  for (const x of [20, 80]) expect(pixels?.data[(25 * 100 + x) * 3]).toBe(0);
  expect(pixels?.data[(25 * 100 + 50) * 3]).toBe(255);
});

it("never releases a raw frame when OCR, geometry, inventory or image decoding fails", async () => {
  const raw = await image();
  const good = { ...raw, ok: true, bounds, monitor: 0, windows: [], matches: [] };
  for (const invalid of [
    { ok: false },
    { matches: undefined },
    { height: 1 },
    { data: "invalid" },
    { matches: [{ ...box("4111111111111111", 0.5), width: 0 }] },
  ]) {
    const worker = createByPilotWindows({ executor: async () => ({ ...good, ...invalid }) });
    await expect(worker.captureScreen()).rejects.toThrow();
    await expect(
      worker.maskWindowImage(invalid.data ? { ...raw, data: invalid.data } : raw),
    ).rejects.toThrow();
  }
  const worker = createByPilotWindows({ executor: async () => ({ ...good, windows: undefined }) });
  await expect(worker.captureScreen()).rejects.toThrow();
});
