#!/usr/bin/env node
/**
 * Builds a clean, cross-platform ZIP release of extension/ (manifest.json at zip root).
 * Zero external dependencies — uses Node built-in fs, path, zlib.
 * Fails loudly if forbidden files (profile*.json other than bundled/profile.example.json,
 * bundled/*.pdf, tests, node_modules, REVIEW_PACKET.md) would be included.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const extDir = path.join(rootDir, "extension");
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, "manifest.json"), "utf8"));
const distDir = path.join(rootDir, "dist");
const outPath = path.join(distDir, `applypilot-v${manifest.version}.zip`);

const FORBIDDEN_SEGMENTS = new Set(["tests", "node_modules", "__pycache__", ".git", "data"]);

function collectFiles(dir, prefix = "") {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const absPath = path.join(dir, entry.name);
    const relPosix = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (FORBIDDEN_SEGMENTS.has(entry.name)) {
        throw new Error(`Forbidden directory inside extension/: ${relPosix}`);
      }
      results.push(...collectFiles(absPath, relPosix));
    } else if (entry.isFile()) {
      results.push({ absPath, relPosix });
    }
  }
  return results;
}

function validateEntries(entries) {
  for (const { relPosix } of entries) {
    const base = path.posix.basename(relPosix);
    const lower = relPosix.toLowerCase();
    const parts = relPosix.split("/");

    if (parts.some((p) => FORBIDDEN_SEGMENTS.has(p))) {
      throw new Error(`Forbidden path in package: ${relPosix}`);
    }
    if (lower === "review_packet.md" || lower.endsWith("/review_packet.md")) {
      throw new Error(`Forbidden REVIEW_PACKET.md in package: ${relPosix}`);
    }
    if (/^profile.*\.json$/i.test(base) && relPosix !== "bundled/profile.example.json") {
      throw new Error(`Forbidden profile file in package: ${relPosix} (only bundled/profile.example.json is allowed)`);
    }
    if (lower.startsWith("bundled/") && lower.endsWith(".pdf")) {
      throw new Error(`Forbidden personal PDF in package: ${relPosix}`);
    }
    if (base === ".DS_Store" || base.endsWith(".pyc") || base === ".bridge_token") {
      throw new Error(`Forbidden junk/secret file in package: ${relPosix}`);
    }
  }
  if (!entries.some((e) => e.relPosix === "manifest.json")) {
    throw new Error("Package is missing manifest.json at archive root");
  }
}

// Standard CRC-32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeZip(entries, destPath) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const { absPath, relPosix } of entries) {
    const data = fs.readFileSync(absPath);
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const nameBuf = Buffer.from(relPosix, "utf8");
    const sum = crc32(data);

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x21, 12); // mod date (1980-01-01, reproducible)
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes + name)
    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(0x0800, 8);
    cdHeader.writeUInt16LE(8, 10);
    cdHeader.writeUInt16LE(0, 12);
    cdHeader.writeUInt16LE(0x21, 14);
    cdHeader.writeUInt32LE(sum, 16);
    cdHeader.writeUInt32LE(compressed.length, 20);
    cdHeader.writeUInt32LE(data.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(0, 38);
    cdHeader.writeUInt32LE(offset, 42);

    centralChunks.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, Buffer.concat([...localChunks, centralBuf, eocd]));
}

const entries = collectFiles(extDir);
validateEntries(entries);
writeZip(entries, outPath);

console.log(`Packaged ${entries.length} files into ${path.relative(rootDir, outPath)}:`);
for (const { relPosix } of entries) {
  console.log(`  - ${relPosix}`);
}
