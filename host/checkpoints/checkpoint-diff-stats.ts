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
  if (original.length === 0) return { additions: countLines(current), deletions: 0 };
  if (current.length === 0) return { additions: 0, deletions: countLines(original) };

  // Trim identical leading and trailing complete lines directly on the buffers before
  // enforcing MAX_INPUT_BYTES, so small edits in large files avoid spawning `git diff`.
  const lenA = original.length;
  const lenB = current.length;
  const minLen = Math.min(lenA, lenB);
  let prefix = 0;
  let lineStart = 0;
  while (prefix < minLen && original[prefix] === current[prefix]) {
    if (original[prefix] === 0x0a) lineStart = prefix + 1;
    prefix++;
  }
  const maxSuffix = Math.min(lenA - lineStart, lenB - lineStart);
  let suffix = 0;
  while (suffix < maxSuffix && original[lenA - 1 - suffix] === current[lenB - 1 - suffix]) {
    suffix++;
  }
  let endA = lenA - suffix;
  let endB = lenB - suffix;
  if (suffix > 0) {
    const startsLineA = endA === lineStart || original[endA - 1] === 0x0a;
    const startsLineB = endB === lineStart || current[endB - 1] === 0x0a;
    if (!startsLineA || !startsLineB) {
      const nl = original.indexOf(0x0a, endA);
      if (nl < 0) {
        endA = lenA;
        endB = lenB;
      } else {
        const shift = nl + 1 - endA;
        endA += shift;
        endB += shift;
      }
    }
  }

  const sliceA = original.subarray(lineStart, endA);
  const sliceB = current.subarray(lineStart, endB);
  if (sliceA.length === 0) return { additions: countLines(sliceB), deletions: 0 };
  if (sliceB.length === 0) return { additions: 0, deletions: countLines(sliceA) };
  if (sliceA.length + sliceB.length > MAX_INPUT_BYTES) return undefined;

  const a = splitLines(sliceA);
  const b = splitLines(sliceB);
  let start = 0;
  let endLineA = a.length;
  let endLineB = b.length;
  while (start < endLineA && start < endLineB && a[start] === b[start]) start++;
  while (endLineA > start && endLineB > start && a[endLineA - 1] === b[endLineB - 1]) {
    endLineA--;
    endLineB--;
  }

  const n = endLineA - start;
  const m = endLineB - start;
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
