function pad4(buf: Buffer): Buffer {
  const rem = buf.length % 4;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - rem)]);
}

function versionBlock(
  key: string,
  value: Buffer,
  type: 0 | 1,
  children: Buffer[] = [],
  valueWords?: number,
): Buffer {
  const keyBuf = Buffer.from(`${key}\0`, "utf16le");
  const head = pad4(Buffer.concat([Buffer.alloc(6), keyBuf]));
  const body = children.length
    ? Buffer.concat([
        pad4(value),
        ...children.map((child, idx) => (idx + 1 < children.length ? pad4(child) : child)),
      ])
    : value;
  const full = Buffer.concat([head, body]);
  full.writeUInt16LE(full.length, 0);
  full.writeUInt16LE(valueWords ?? value.length, 2);
  full.writeUInt16LE(type, 4);
  return full;
}

function stringEntry(key: string, val: string): Buffer {
  const valBuf = Buffer.from(`${val}\0`, "utf16le");
  return versionBlock(key, valBuf, 1, [], val.length + 1);
}

/** Builds a minimal valid PE32+ image containing an RT_VERSION resource section. */
export function buildSyntheticPe(options: {
  productName: string;
  productVersion: string;
  fixedVersion?: [number, number, number, number];
}): Buffer {
  const fixed = Buffer.alloc(52);
  const [maj, min, pat, bld] = options.fixedVersion ?? [0, 0, 0, 0];
  fixed.writeUInt32LE(0xfeef04bd, 0);
  fixed.writeUInt32LE((maj << 16) | min, 8);
  fixed.writeUInt32LE((pat << 16) | bld, 12);
  fixed.writeUInt32LE((maj << 16) | min, 16);
  fixed.writeUInt32LE((pat << 16) | bld, 20);

  const table = versionBlock("040904b0", Buffer.alloc(0), 1, [
    stringEntry("ProductName", options.productName),
    stringEntry("ProductVersion", options.productVersion),
  ]);
  const sfi = versionBlock("StringFileInfo", Buffer.alloc(0), 1, [table]);
  const rtVersion = versionBlock("VS_VERSION_INFO", fixed, 0, [sfi]);

  const rsrcRva = 0x2000;
  const rsrcFileOff = 0x400;
  const rsrcDir = Buffer.alloc(0x58);
  rsrcDir.writeUInt16LE(1, 14);
  rsrcDir.writeUInt32LE(16, 16);
  rsrcDir.writeUInt32LE(0x80000018, 20);
  rsrcDir.writeUInt16LE(1, 0x18 + 14);
  rsrcDir.writeUInt32LE(1, 0x18 + 16);
  rsrcDir.writeUInt32LE(0x80000030, 0x18 + 20);
  rsrcDir.writeUInt16LE(1, 0x30 + 14);
  rsrcDir.writeUInt32LE(0x0409, 0x30 + 16);
  rsrcDir.writeUInt32LE(0x48, 0x30 + 20);
  rsrcDir.writeUInt32LE(rsrcRva + 0x58, 0x48);
  rsrcDir.writeUInt32LE(rtVersion.length, 0x48 + 4);

  const rsrcSection = Buffer.concat([rsrcDir, rtVersion]);
  const image = Buffer.alloc(rsrcFileOff + rsrcSection.length);
  image.writeUInt16LE(0x5a4d, 0);
  image.writeUInt32LE(0x80, 60);
  image.writeUInt32LE(0x00004550, 0x80);
  image.writeUInt16LE(0x8664, 0x84);
  image.writeUInt16LE(1, 0x86);
  image.writeUInt16LE(0xf0, 0x94);
  image.writeUInt16LE(0x20b, 0x98);
  image.writeUInt32LE(16, 0x98 + 108);
  image.writeUInt32LE(rsrcRva, 0x98 + 112 + 16);
  image.writeUInt32LE(rsrcSection.length, 0x98 + 112 + 20);
  const secOff = 0x98 + 0xf0;
  image.write(".rsrc", secOff, "ascii");
  image.writeUInt32LE(rsrcSection.length, secOff + 8);
  image.writeUInt32LE(rsrcRva, secOff + 12);
  image.writeUInt32LE(rsrcSection.length, secOff + 16);
  image.writeUInt32LE(rsrcFileOff, secOff + 20);

  rsrcSection.copy(image, rsrcFileOff);
  return image;
}
