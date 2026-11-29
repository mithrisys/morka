import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { applyFiles, checkedPath, info } from "../project/files";
import { appIcon, customIconFile, idPattern, repositoryFile } from "./repository";

export const iconSize = 1024;
export const maxIconBytes = 8 * 1024 * 1024;
export const customIconPath = `.morka/icons/${customIconFile}`;
const noIcon = "-".repeat(64);
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");

export function pngDimensions(bytes: Buffer) {
  if (bytes.length < 33 || bytes.length > maxIconBytes || !bytes.subarray(0, 8).equals(pngSignature) ||
    bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") throw new Error("Choose a valid PNG image under 8 MB.");
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width > 4096 || height > 4096) throw new Error("Use an image at most 4096 pixels wide or tall.");
  return { width, height };
}

function canonicalIcon(bytes: Buffer) {
  const { width, height } = pngDimensions(bytes);
  if (width !== iconSize || height !== iconSize) throw new Error("The project icon must be a 1024 × 1024 PNG.");
  return bytes;
}

export function iconRevision(bytes?: Buffer) {
  return bytes ? createHash("sha256").update(bytes).digest("hex") : undefined;
}

export async function readCustomIcon(repository: string) {
  const path = await checkedPath(repository, customIconPath);
  const stat = await info(path);
  if (!stat) return;
  if (!stat.isFile() || stat.size > maxIconBytes) throw new Error("The project icon must be a regular PNG file under 8 MB.");
  return canonicalIcon(await readFile(path));
}

export function iconChunk(type: string, data: Buffer) {
  const header = Buffer.alloc(8);
  header.write(type, 0, "ascii");
  header.writeUInt32BE(data.length + header.length, 4);
  return Buffer.concat([header, data]);
}

export function icnsFromPng(png: Buffer) {
  return iconChunk("icns", iconChunk("ic10", canonicalIcon(png)));
}

export async function readProjectIcns(repository: string) {
  const png = await readCustomIcon(repository);
  return png ? icnsFromPng(png) : readFile(repositoryFile(repository, "icons", appIcon));
}

export class ProjectIconCandidates {
  private applying = false;

  constructor(private readonly directory: string) {}

  async save(bytes: Buffer, base?: Buffer) {
    const entry = Buffer.concat([Buffer.from(iconRevision(base) ?? noIcon), canonicalIcon(bytes)]);
    const id = randomUUID();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await applyFiles(this.directory, new Map(), new Map([[id, entry]]));
    return id;
  }

  private async entry(id: unknown) {
    if (typeof id !== "string" || !idPattern.test(id)) throw new Error("Invalid icon preview.");
    const entry = await readFile(await checkedPath(this.directory, id));
    return { base: entry.toString("ascii", 0, 64), bytes: canonicalIcon(entry.subarray(64)) };
  }

  async read(id: unknown) { return (await this.entry(id)).bytes; }

  async apply(repository: string, id: unknown) {
    if (this.applying) throw new Error("An app icon is already being applied.");
    this.applying = true;
    try {
      const { base, bytes } = await this.entry(id);
      const current = await readCustomIcon(repository);
      if ((iconRevision(current) ?? noIcon) !== base) throw new Error("The app icon changed. Create a new preview before applying an icon.");
      await applyFiles(repository, current ? new Map([[customIconPath, current]]) : new Map(), new Map([[customIconPath, bytes]]));
      return bytes;
    } finally { this.applying = false; }
  }
}
