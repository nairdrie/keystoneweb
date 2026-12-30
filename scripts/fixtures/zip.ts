/** Writes zips for tests, including ones no honest tool would make. */
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipFile {
  name: string;
  data?: Buffer | string;
  /** Unix mode, e.g. 0o120777 for a symlink. */
  mode?: number;
  deflate?: boolean;
  /** Lie about the unpacked size or checksum. */
  claimSize?: number;
  claimCrc?: number;
  encrypted?: boolean;
  method?: number;
}

export function makeZip(files: ZipFile[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const data = Buffer.from(f.data ?? '');
    const packed = f.deflate ? deflateRawSync(data) : data;
    const body = f.encrypted ? Buffer.concat([Buffer.alloc(12), packed]) : packed; // zip encryption adds a 12-byte header
    const name = Buffer.from(f.name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x800 | (f.encrypted ? 1 : 0), 2);
    common.writeUInt16LE(f.method ?? (f.deflate ? 8 : 0), 4);
    common.writeUInt32LE(f.claimCrc ?? crc32(data), 10);
    common.writeUInt32LE(body.length, 14);
    common.writeUInt32LE(f.claimSize ?? data.length, 18);
    common.writeUInt16LE(name.length, 22);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), common, name, body);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(((f.mode ?? 0o100644) * 0x10000) >>> 0, 6);
    tail.writeUInt32LE(offset, 10);
    const madeBy = Buffer.from([20, 3]);
    central.push(Buffer.from('PK\x01\x02', 'latin1'), madeBy, common, tail.subarray(0, 14), name);
    offset += 4 + 26 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(files.length, 4);
  end.writeUInt16LE(files.length, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...parts, directory, Buffer.from('PK\x05\x06', 'latin1'), end]);
}
