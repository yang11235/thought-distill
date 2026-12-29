/**
 * 把 dist/ 打包成可直接分发 / 解压加载的 zip（纯 Node 实现，无外部依赖，跨平台）。
 * 用法：npm run package  →  release/thought-distill-<version>.zip
 * zip 根目录即 manifest.json（解压后「加载已解压的扩展程序」直接选解压目录即可）。
 */
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const distDir = join(rootDir, 'dist');
const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));

if (!existsSync(join(distDir, 'manifest.json'))) {
  console.error('未找到 dist/manifest.json，请先执行 npm run build');
  process.exit(1);
}

// ------------------------------------------------------------------ CRC32
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ------------------------------------------------------------------ 收集文件
function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const files = walk(distDir).map((full) => {
  const data = readFileSync(full);
  const name = relative(distDir, full).split(sep).join('/');
  const deflated = deflateRawSync(data, { level: 9 });
  const useDeflate = deflated.length < data.length;
  return {
    name,
    nameBytes: Buffer.from(name, 'utf8'),
    data: useDeflate ? deflated : data,
    rawSize: data.length,
    method: useDeflate ? 8 : 0,
    crc: crc32(data),
  };
});

// ------------------------------------------------------------------ 固定时间戳（保证可复现构建）
const now = new Date();
const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)) & 0xffff;
const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

const localParts = [];
const centralParts = [];
let offset = 0;

for (const file of files) {
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version needed
  local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
  local.writeUInt16LE(file.method, 8);
  local.writeUInt16LE(dosTime, 10);
  local.writeUInt16LE(dosDate, 12);
  local.writeUInt32LE(file.crc, 14);
  local.writeUInt32LE(file.data.length, 18);
  local.writeUInt32LE(file.rawSize, 22);
  local.writeUInt16LE(file.nameBytes.length, 26);
  local.writeUInt16LE(0, 28);
  localParts.push(local, file.nameBytes, file.data);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(0x031e, 4); // version made by: UNIX + 3.0
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(file.method, 10);
  central.writeUInt16LE(dosTime, 12);
  central.writeUInt16LE(dosDate, 14);
  central.writeUInt32LE(file.crc, 16);
  central.writeUInt32LE(file.data.length, 20);
  central.writeUInt32LE(file.rawSize, 24);
  central.writeUInt16LE(file.nameBytes.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
  central.writeUInt32LE(offset, 42);
  centralParts.push(central, file.nameBytes);

  offset += local.length + file.nameBytes.length + file.data.length;
}

const centralDir = Buffer.concat(centralParts);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(files.length, 8);
eocd.writeUInt16LE(files.length, 10);
eocd.writeUInt32LE(centralDir.length, 12);
eocd.writeUInt32LE(offset, 16);
eocd.writeUInt16LE(0, 20);

const zip = Buffer.concat([...localParts, centralDir, eocd]);
const releaseDir = join(rootDir, 'release');
mkdirSync(releaseDir, { recursive: true });
const outFile = join(releaseDir, `thought-distill-${pkg.version}.zip`);
writeFileSync(outFile, zip);

const sha256 = createHash('sha256').update(zip).digest('hex');
console.log(`已打包：${relative(rootDir, outFile)}`);
console.log(`文件数：${files.length}，zip 大小：${(zip.length / 1024).toFixed(1)} KB`);
console.log(`SHA-256：${sha256}`);
for (const file of files) console.log(`  ${file.name}  (${file.rawSize} B)`);
