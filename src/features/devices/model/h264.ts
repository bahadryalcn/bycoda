/** One decodable H.264 picture in Annex-B form, as cut from a device video stream. */
export type H264AccessUnit = {
  data: Uint8Array;
  /** Contains an IDR slice: decoding can start here. */
  key: boolean;
  /** WebCodecs codec string of the SPS carried by this unit, when it has one. */
  codec?: string;
};

const hex = (value: number) => value.toString(16).padStart(2, "0");

/** Extracts the WebCodecs AVC codec string (`avc1.PPCCLL`) from the first SPS NAL in Annex-B bytes. */
export function spsCodecFromAnnexB(bytes: Uint8Array): string | undefined {
  for (let index = 0; index + 3 < bytes.length; index++) {
    if (bytes[index] !== 0 || bytes[index + 1] !== 0 || bytes[index + 2] !== 1) continue;
    const header = index + 3;
    const type = bytes[header] & 0x1f;
    if (type === 7 && header + 3 < bytes.length)
      return `avc1.${hex(bytes[header + 1])}${hex(bytes[header + 2])}${hex(bytes[header + 3])}`;
    index = header;
  }
  return undefined;
}

/**
 * Cuts an Annex-B byte stream into access units. A unit ends where the next picture starts
 * (a non-slice NAL or a slice that begins at macroblock 0); the caller says when the end of
 * a chunk is itself a boundary, so the last picture of a burst is not held back.
 */
export class H264AccessUnits {
  private pending = new Uint8Array(0);
  /** The last push ended by emitting its tail as a complete picture. */
  private tailEmitted = false;
  /**
   * The last push continued a picture already emitted as complete, so that picture was cut
   * short and later pictures reference it. Nothing is emitted until `reset`.
   */
  lost = false;

  reset() {
    this.pending = new Uint8Array(0);
    this.tailEmitted = false;
    this.lost = false;
  }

  push(chunk: Uint8Array, boundary: boolean): H264AccessUnit[] {
    if (this.lost) return [];
    if (this.tailEmitted && chunk.length && !startsWithStartCode(chunk)) {
      this.lost = true;
      return [];
    }
    let bytes = chunk;
    if (this.pending.length) {
      bytes = new Uint8Array(this.pending.length + chunk.length);
      bytes.set(this.pending);
      bytes.set(chunk, this.pending.length);
    }
    const units: H264AccessUnit[] = [];
    let unitStart = -1;
    let hasSlice = false;
    let key = false;
    let codec: string | undefined;
    for (let index = 0; index + 3 < bytes.length; index++) {
      if (bytes[index] !== 0 || bytes[index + 1] !== 0 || bytes[index + 2] !== 1) continue;
      const start = index > 0 && bytes[index - 1] === 0 ? index - 1 : index;
      const header = index + 3;
      const type = bytes[header] & 0x1f;
      const slice = type === 1 || type === 5;
      // Whether this slice opens a new picture is in its next byte: wait for it.
      if (slice && header + 1 >= bytes.length && !boundary) {
        if (unitStart < 0) unitStart = start;
        break;
      }
      // first_mb_in_slice is ue(v): the value 0 is a single leading 1 bit.
      const firstSlice = slice && header + 1 < bytes.length && (bytes[header + 1] & 0x80) !== 0;
      if (unitStart < 0) unitStart = start;
      else if (hasSlice && (!slice || firstSlice)) {
        units.push({ data: bytes.slice(unitStart, start), key, codec });
        unitStart = start;
        hasSlice = false;
        key = false;
        codec = undefined;
      }
      if (slice) {
        hasSlice = true;
        if (type === 5) key = true;
      } else if (type === 7 && header + 3 < bytes.length)
        codec = `avc1.${hex(bytes[header + 1])}${hex(bytes[header + 2])}${hex(bytes[header + 3])}`;
      index = header;
    }
    if (unitStart < 0) {
      // No start code yet: keep a possible split start code, drop the rest.
      this.pending = boundary ? new Uint8Array(0) : bytes.slice(Math.max(0, bytes.length - 3));
    } else if (boundary && hasSlice) {
      units.push({ data: bytes.slice(unitStart), key, codec });
      this.pending = new Uint8Array(0);
    } else this.pending = bytes.slice(unitStart);
    this.tailEmitted = unitStart >= 0 && boundary && hasSlice;
    return units;
  }
}

function startsWithStartCode(bytes: Uint8Array) {
  const at = bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0 ? 1 : 0;
  return bytes[at] === 0 && bytes[at + 1] === 0 && bytes[at + 2] === 1;
}
