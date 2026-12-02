type Output = string | Uint8Array;
type Entry = { data: Output; consumed: () => void };
const PARSER_COMPLETION_PROBE_MS = 2_000;
// xterm checks its parser time budget between writes. Match the native PTY read size
// even when replay has combined many reads into a single buffer.
const PARSER_CHUNK_LENGTH = 32 * 1024;
const noCredit = () => {};
/** Ordered parser admission, including a bounded hidden hold. */
export function terminalOutputBuffer(
  write: (data: Output, consumed?: () => void) => void,
  limit = 4 * 1024 * 1024,
  acknowledged = false,
) {
  let visible = false,
    disposed = false,
    writing = false;
  let held: Output[] = [];
  let size = 0;
  const queue: Entry[] = [];
  let activeDone: (() => void) | undefined;
  const enqueue = (data: Output, consumed: () => void) => {
    let offset = 0;
    while (data.length - offset > PARSER_CHUNK_LENGTH) {
      let end = offset + PARSER_CHUNK_LENGTH;
      if (typeof data === "string") {
        const last = data.charCodeAt(end - 1);
        if (last >= 0xd800 && last <= 0xdbff) end--;
        queue.push({ data: data.slice(offset, end), consumed: noCredit });
      } else {
        queue.push({ data: data.subarray(offset, end), consumed: noCredit });
      }
      offset = end;
    }
    const tail =
      offset === 0 ? data : typeof data === "string" ? data.slice(offset) : data.subarray(offset);
    queue.push({ data: tail, consumed });
  };
  const pump = () => {
    if (writing || disposed) return;
    const entry = queue.shift();
    if (!entry) return;
    writing = true;
    let done = false;
    let probe: ReturnType<typeof setTimeout> | undefined;
    const consumed = () => {
      if (done) return;
      done = true;
      clearTimeout(probe);
      entry.consumed();
      activeDone = undefined;
      writing = false;
      pump();
    };
    activeDone = consumed;
    try {
      if (acknowledged) {
        probe = setTimeout(() => {
          // xterm's FIFO puts this callback behind the original data. Return
          // credit only when one of the callbacks proves the parser made progress.
          try {
            write(typeof entry.data === "string" ? "" : new Uint8Array(), consumed);
          } catch (error) {
            console.warn("Terminal output parser probe failed", error);
          }
        }, PARSER_COMPLETION_PROBE_MS);
        write(entry.data, consumed);
      } else {
        write(entry.data);
        consumed();
      }
    } catch (error) {
      consumed();
      throw error;
    }
  };
  const flush = (consumed = noCredit) => {
    const chunks = held;
    held = [];
    size = 0;
    if (!chunks.length) {
      consumed();
      return;
    }
    for (let start = 0; start < chunks.length;) {
      let end = start + 1;
      const text = typeof chunks[start] === "string";
      while (end < chunks.length && (typeof chunks[end] === "string") === text) end++;
      const group = chunks.slice(start, end);
      let data: Output;
      if (text) data = group.join("");
      else {
        const bytes = group as Uint8Array[];
        const combined = new Uint8Array(bytes.reduce((length, chunk) => length + chunk.length, 0));
        let offset = 0;
        for (const chunk of bytes) {
          combined.set(chunk, offset);
          offset += chunk.length;
        }
        data = combined;
      }
      enqueue(data, end === chunks.length ? consumed : noCredit);
      start = end;
    }
    pump();
  };
  return {
    append(data: Output, consumed = noCredit) {
      if (disposed) {
        consumed();
        return;
      }
      // Withhold credits during hidden safety drains too, bounding the downstream queue.
      if (visible || writing || queue.length) {
        enqueue(data, consumed);
        pump();
      } else {
        held.push(data);
        size += typeof data === "string" ? data.length * 2 : data.byteLength;
        if (size >= limit) flush(consumed);
        else consumed();
      }
    },
    setVisible(next: boolean) {
      visible = next;
      if (visible && !disposed) flush();
    },
    dispose() {
      disposed = true;
      held = [];
      size = 0;
      activeDone?.();
      for (const entry of queue.splice(0)) entry.consumed();
    },
  };
}
