/**
 * In-memory Myers O(ND) line statistics for small edits. Delegate larger inputs
 * to Git before they allocate millions of strings or stall the Host event loop.
 */
const MAX_EDIT_DISTANCE = 512;
const MAX_INPUT_BYTES = 256 * 1024;

function splitLines(buffer: Buffer): string[] {
  const len = buffer.length;
  if (len === 0) return [];
  const lines: string[] = [];
  let start = 0;
  while (start < len) {
    const nl = buffer.indexOf(0x0a, start);
    if (nl < 0) {
      lines.push(buffer.toString("latin1", start, len));
      break;
    }
    lines.push(buffer.toString("latin1", start, nl + 1));
    start = nl + 1;
  }
  return lines;
}

function countLines(buffer: Buffer): number {
  const len = buffer.length;
  if (len === 0) return 0;
  let count = 0;
  let pos = 0;
  while (pos < len) {
    const nl = buffer.indexOf(0x0a, pos);
    count++;
    if (nl < 0) break;
    pos = nl + 1;
  }
  return count;
}

export function diffLineStats(
  original: Buffer,
  current: Buffer,
): { additions: number; deletions: number } | undefined {
  if (original.includes(0) || current.includes(0)) return { additions: 0, deletions: 0 };
  if (original.equals(current)) return { additions: 0, deletions: 0 };
  if (original.length + current.length > MAX_INPUT_BYTES) return undefined;
  if (original.length === 0) return { additions: countLines(current), deletions: 0 };
  if (current.length === 0) return { additions: 0, deletions: countLines(original) };

  const a = splitLines(original);
  const b = splitLines(current);
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const n = endA - start;
  const m = endB - start;
  if (n === 0) return { additions: m, deletions: 0 };
  if (m === 0) return { additions: 0, deletions: n };

  const maxD = Math.min(MAX_EDIT_DISTANCE, n + m);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  v[offset + 1] = 0;

  for (let d = 0; d <= maxD; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        const delta = m - n;
        return {
          additions: (d + delta) / 2,
          deletions: (d - delta) / 2,
        };
      }
    }
  }
  return undefined;
}
