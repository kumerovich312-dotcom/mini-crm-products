// Reads a ZIP archive in the browser without loading it whole: the file list comes from the
// archive's central directory, and each file is read on its own (stored or deflated), so an archive
// of a few gigabytes of photos needs memory for one photo at a time. ZIP64 archives (over 4 GB or
// 65 535 files) are read too; encrypted files are listed but not read.
//
// Browser APIs only (Blob, DecompressionStream): import from client components.

export type ZipEntry = {
  /** Path inside the archive with "/" separators, e.g. "photos/UIT-0124_2.jpg". */
  path: string;
  /** Unpacked size in bytes. */
  size: number;
  compressedSize: number;
  method: number;
  /** Where the file's local header starts. */
  offset: number;
  encrypted: boolean;
  isDirectory: boolean;
};

/** A message safe to show to the user. */
export class ZipError extends Error {}

const END_OF_DIRECTORY = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END_OF_DIRECTORY = 0x06064b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;
const BROKEN = "Архив повреждён или это не ZIP. Создайте архив заново (Отправить → Сжатая ZIP-папка).";

async function readBytes(file: Blob, start: number, end: number) {
  return new DataView(await file.slice(start, end).arrayBuffer());
}

/** UTF-8 when the archive says so or the bytes are valid UTF-8; otherwise the DOS code page of Russian Windows. */
function decodeName(bytes: Uint8Array, utf8: boolean) {
  if (utf8) return new TextDecoder("utf-8").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("ibm866").decode(bytes);
  }
}

function readUint64(view: DataView, offset: number) {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipError(BROKEN);
  return Number(value);
}

/** Every file and folder of the archive, in the archive's order. */
export async function listZipEntries(file: Blob): Promise<ZipEntry[]> {
  // The end record is 22 bytes plus a comment of up to 65 535 bytes; the ZIP64 locator is just before it.
  const tailStart = Math.max(0, file.size - (22 + MAX_UINT16 + 20));
  const tail = await readBytes(file, tailStart, file.size);
  let end = -1;
  for (let index = tail.byteLength - 22; index >= 0; index -= 1) {
    if (tail.getUint32(index, true) === END_OF_DIRECTORY) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new ZipError(BROKEN);

  let count = tail.getUint16(end + 10, true);
  let directorySize = tail.getUint32(end + 12, true);
  let directoryOffset = tail.getUint32(end + 16, true);
  if (count === MAX_UINT16 || directorySize === MAX_UINT32 || directoryOffset === MAX_UINT32) {
    const locator = end - 20;
    if (locator < 0 || tail.getUint32(locator, true) !== ZIP64_LOCATOR) throw new ZipError(BROKEN);
    const recordOffset = readUint64(tail, locator + 8);
    const record = await readBytes(file, recordOffset, recordOffset + 56);
    if (record.byteLength < 56 || record.getUint32(0, true) !== ZIP64_END_OF_DIRECTORY) throw new ZipError(BROKEN);
    count = readUint64(record, 32);
    directorySize = readUint64(record, 40);
    directoryOffset = readUint64(record, 48);
  }
  if (directoryOffset + directorySize > file.size) throw new ZipError(BROKEN);

  const directory = await readBytes(file, directoryOffset, directoryOffset + directorySize);
  const entries: ZipEntry[] = [];
  let position = 0;
  for (let index = 0; index < count; index += 1) {
    if (position + 46 > directory.byteLength || directory.getUint32(position, true) !== DIRECTORY_ENTRY) {
      throw new ZipError(BROKEN);
    }
    const flags = directory.getUint16(position + 8, true);
    const method = directory.getUint16(position + 10, true);
    let compressedSize = directory.getUint32(position + 20, true);
    let size = directory.getUint32(position + 24, true);
    const nameLength = directory.getUint16(position + 28, true);
    const extraLength = directory.getUint16(position + 30, true);
    const commentLength = directory.getUint16(position + 32, true);
    let offset = directory.getUint32(position + 42, true);
    const nameStart = position + 46;
    const extraEnd = nameStart + nameLength + extraLength;
    if (extraEnd + commentLength > directory.byteLength) throw new ZipError(BROKEN);

    // ZIP64 sizes and offset: in the extra field, only those that did not fit into 32 bits.
    for (let extra = nameStart + nameLength; extra + 4 <= extraEnd; ) {
      const id = directory.getUint16(extra, true);
      const length = directory.getUint16(extra + 2, true);
      if (id === 0x0001) {
        let field = extra + 4;
        if (size === MAX_UINT32 && field + 8 <= extraEnd) {
          size = readUint64(directory, field);
          field += 8;
        }
        if (compressedSize === MAX_UINT32 && field + 8 <= extraEnd) {
          compressedSize = readUint64(directory, field);
          field += 8;
        }
        if (offset === MAX_UINT32 && field + 8 <= extraEnd) offset = readUint64(directory, field);
      }
      extra += 4 + length;
    }

    const name = decodeName(
      new Uint8Array(directory.buffer, directory.byteOffset + nameStart, nameLength),
      (flags & 0x0800) !== 0,
    ).replace(/\\/g, "/");
    entries.push({
      path: name,
      size,
      compressedSize,
      method,
      offset,
      encrypted: (flags & 0x0001) !== 0,
      isDirectory: name.endsWith("/"),
    });
    position = extraEnd + commentLength;
  }
  return entries;
}

/** The unpacked file. `type` is the MIME type of the returned Blob ("image/jpeg"). */
export async function readZipEntry(file: Blob, entry: ZipEntry, type = ""): Promise<Blob> {
  if (entry.encrypted) throw new ZipError("Файл в архиве защищён паролем.");
  const header = await readBytes(file, entry.offset, entry.offset + 30);
  if (header.byteLength < 30 || header.getUint32(0, true) !== LOCAL_HEADER) throw new ZipError(BROKEN);
  const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const data = file.slice(start, start + entry.compressedSize);

  if (entry.method === 0) return data.slice(0, data.size, type);
  if (entry.method === 8) {
    const unpacked = await new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
    if (unpacked.size !== entry.size) throw new ZipError(BROKEN);
    return unpacked.slice(0, unpacked.size, type);
  }
  throw new ZipError("Файл в архиве сжат неподдерживаемым способом. Создайте архив обычным ZIP.");
}
