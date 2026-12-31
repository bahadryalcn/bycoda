import { decodePng } from "../../devices/device-frame-fit";
import type {
  ByPilotActionResult,
  ByPilotPointerInput,
  ByPilotWindowsWorker,
} from "../bypilot-windows";
import type { ClickAuthority } from "../bypilot-admin-click";
import { maskText, isRedacted } from "../privacy/text";

type Backend = Pick<ByPilotWindowsWorker, "captureScreen" | "pointerAction" | "listWindows"> &
  Partial<Pick<ByPilotWindowsWorker, "ocrScreen">>;

// Search the content area for a broad, uniform writing surface. Reject split panes,
// small controls and dense UI. A candidate is not permission to type: native focus
// and protected-field checks still run after the click.
export async function visualBody(data: string) {
  const image = await decodePng(Buffer.from(data, "base64"));
  if (!image || image.width < 240 || image.height < 180) return;
  const { width, height, channels } = image;
  const cols = 48,
    rows = 36;
  const sample = (x: number, y: number) => {
    const offset =
      (Math.floor((y * height) / rows) * width + Math.floor((x * width) / cols)) * channels;
    return image.data.subarray(offset, offset + 3);
  };
  const visited = new Set<number>();
  const surfaces: { count: number; x: number; y: number }[] = [];
  for (let y = 10; y < 33; y++)
    for (let x = 3; x < 45; x++) {
      if (visited.has(y * cols + x)) continue;
      const color = sample(x, y);
      const cells = [{ x, y }];
      visited.add(y * cols + x);
      for (const p of cells)
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const nx = p.x + dx,
            ny = p.y + dy,
            index = ny * cols + nx;
          if (nx < 3 || nx >= 45 || ny < 10 || ny >= 33 || visited.has(index)) continue;
          if (!sample(nx, ny).every((v, i) => Math.abs(v - color[i]) <= 6)) continue;
          visited.add(index);
          cells.push({ x: nx, y: ny });
        }
      if (cells.length < 180) continue;
      const center = cells.reduce((best, p) =>
        Math.hypot(p.x - 24, p.y - 19) < Math.hypot(best.x - 24, best.y - 19) ? p : best,
      );
      if (Math.abs(center.x - 24) > 6 || Math.abs(center.y - 19) > 6) continue;
      surfaces.push({ count: cells.length, x: center.x / cols, y: center.y / rows });
    }
  surfaces.sort((a, b) => b.count - a.count);
  if (!surfaces.length || (surfaces[1] && surfaces[1].count > surfaces[0].count * 0.6)) return;
  const { x, y } = surfaces[0];
  return { x, y };
}

export async function guardedPointer(
  backend: Backend,
  input: ByPilotPointerInput,
  authority: ClickAuthority,
): Promise<ByPilotActionResult> {
  const first = await backend.pointerAction(input, authority);
  if (
    input.action !== "write" ||
    input.focusedOnly ||
    input.writeMode !== "insert-at-caret" ||
    first.delivery !== "not_delivered" ||
    first.code !== "no_editor" ||
    !input.text ||
    isRedacted(maskText(input.text))
  )
    return first;
  const target = { windowId: input.windowId, app: input.app, pid: input.pid };
  const current = async (written = false) => {
    if (authority.signal?.aborted || !(await authority.authorize())) return false;
    const win = (await backend.listWindows()).find((w) => w.foreground);
    return (
      win?.id === input.windowId &&
      win?.pid === input.pid &&
      (written || win?.title === input.expectedTitle)
    );
  };
  const read = async () => {
    const ocr = await backend.ocrScreen?.({ ...target, scope: "window" });
    return ocr?.matches.filter((b) => b.y > 0.22 && b.y < 0.94 && !isRedacted(maskText(b.text)));
  };
  if (!(await current())) return first;
  const frame = await backend.captureScreen({ ...target, maxDimension: 1280 });
  if (!frame.masked) return first;
  const visual = await visualBody(frame.data);
  if (!visual) return first;
  const before = await read().catch(() => undefined);
  if (!(await current())) return first;
  const result = await backend.pointerAction({ ...input, visualBody: visual }, authority);
  if (!result.ok || result.delivery !== "delivered_unverified" || !before || !(await current(true)))
    return result;
  const after = await read().catch(() => undefined);
  if (!after || !(await current(true))) return result;
  const changed = after.filter(
    (box) =>
      !before.some(
        (old) =>
          old.text === box.text && Math.abs(old.x - box.x) < 0.02 && Math.abs(old.y - box.y) < 0.02,
      ),
  );
  const plain = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ").trim();
  const expected = plain(input.text);
  if (
    expected &&
    plain(changed.map((box) => box.text).join(" ")).includes(expected) &&
    !plain(before.map((box) => box.text).join(" ")).includes(expected)
  )
    return { ...result, verified: true, delivery: "delivered_verified" };
  return result;
}
