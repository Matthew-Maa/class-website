/**
 * 极简 ZIP 打包器（纯 Node，零外部依赖）
 * ============================================================================
 * 为什么自己写：
 *   - 不依赖 Windows 自带的 tar.exe / PowerShell（Linux 上也有，跨平台一致）
 *   - 大媒体文件用 STORE（不压缩，纯拷贝速度），小文本用 DEFLATE
 *   - 同步 API，方便在备份脚本里串行调用
 *
 * 支持：UTF-8 文件名、STORE / DEFLATE、流式处理大文件（内存占用 ≈ 1MB）
 * 不支持：ZIP64（>4GB 的单文件）、加密、分卷 —— 本场景用不到
 */
const fs = require('fs');
const zlib = require('zlib');

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const FLAG_UTF8 = 0x0800;
const VERSION = 20;                 // 2.0 —— 支持 DEFLATE
const CHUNK = 1 << 20;              // 1 MB
const COMPRESS_LIMIT = 4 * 1024 * 1024;   // 超过 4MB 的文件直接 STORE

/** JS Date → DOS 时间/日期 */
function dosDateTime(d) {
  const y = d.getFullYear();
  if (y < 1980) return { time: 0, date: 0x0021 };   // 1980-01-01
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time: time & 0xffff, date: date & 0xffff };
}

function localHeader(nameLen, method, dt, crc, csize, size) {
  const b = Buffer.alloc(30);
  b.writeUInt32LE(SIG_LOCAL, 0);
  b.writeUInt16LE(VERSION, 4);
  b.writeUInt16LE(FLAG_UTF8, 6);
  b.writeUInt16LE(method, 8);
  b.writeUInt16LE(dt.time, 10);
  b.writeUInt16LE(dt.date, 12);
  b.writeUInt32LE(crc >>> 0, 14);
  b.writeUInt32LE(csize >>> 0, 18);
  b.writeUInt32LE(size >>> 0, 22);
  b.writeUInt16LE(nameLen, 26);
  b.writeUInt16LE(0, 28);
  return b;
}

function centralHeader(nameLen, method, dt, crc, csize, size, offset) {
  const b = Buffer.alloc(46);
  b.writeUInt32LE(SIG_CENTRAL, 0);
  b.writeUInt16LE(VERSION, 4);      // version made by
  b.writeUInt16LE(VERSION, 6);      // version needed
  b.writeUInt16LE(FLAG_UTF8, 8);
  b.writeUInt16LE(method, 10);
  b.writeUInt16LE(dt.time, 12);
  b.writeUInt16LE(dt.date, 14);
  b.writeUInt32LE(crc >>> 0, 16);
  b.writeUInt32LE(csize >>> 0, 20);
  b.writeUInt32LE(size >>> 0, 24);
  b.writeUInt16LE(nameLen, 28);
  b.writeUInt16LE(0, 30);           // extra len
  b.writeUInt16LE(0, 32);           // comment len
  b.writeUInt16LE(0, 34);           // disk start
  b.writeUInt16LE(0, 36);           // internal attrs
  b.writeUInt32LE(0, 38);           // external attrs
  b.writeUInt32LE(offset >>> 0, 42);
  return b;
}

/** 单遍流式算 CRC32 与字节数 */
function crcAndSize(src) {
  const fd = fs.openSync(src, 'r');
  const buf = Buffer.allocUnsafe(CHUNK);
  let crc = 0, total = 0, n;
  try {
    while ((n = fs.readSync(fd, buf, 0, CHUNK, null)) > 0) {
      crc = zlib.crc32(buf.subarray(0, n), crc);
      total += n;
    }
  } finally { fs.closeSync(fd); }
  return { crc: crc >>> 0, size: total };
}

/**
 * 打包
 * @param {string} outZip  输出 zip 路径
 * @param {Array<{name:string, src:string}>} entries  条目（name 用 / 分隔）
 * @returns {{entries:number, bytes:number, stored:number, deflated:number}}
 */
function zip(outZip, entries) {
  const fd = fs.openSync(outZip, 'w');
  const central = [];
  let offset = 0;
  let stored = 0, deflated = 0, totalRaw = 0;

  const write = buf => { fs.writeSync(fd, buf); offset += buf.length; };

  try {
    for (const e of entries) {
      const st = fs.statSync(e.src);
      if (!st.isFile()) continue;
      const nameBuf = Buffer.from(e.name.replace(/\\/g, '/'), 'utf8');
      const dt = dosDateTime(st.mtime || new Date());
      const headOffset = offset;
      totalRaw += st.size;

      if (st.size <= COMPRESS_LIMIT) {
        // 小文件：整体读入，DEFLATE（若压不小就 STORE）
        const raw = fs.readFileSync(e.src);
        const crc = zlib.crc32(raw) >>> 0;
        let method = 8, body = zlib.deflateRawSync(raw, { level: 6 });
        if (body.length >= raw.length) { method = 0; body = raw; }
        method === 8 ? deflated++ : stored++;
        write(localHeader(nameBuf.length, method, dt, crc, body.length, raw.length));
        write(nameBuf);
        write(body);
        central.push(Buffer.concat([
          centralHeader(nameBuf.length, method, dt, crc, body.length, raw.length, headOffset), nameBuf
        ]));
      } else {
        // 大文件：STORE，两遍流式（先算 CRC，再写数据），内存占用恒定 1MB
        const { crc, size } = crcAndSize(e.src);
        stored++;
        write(localHeader(nameBuf.length, 0, dt, crc, size, size));
        write(nameBuf);
        const fdin = fs.openSync(e.src, 'r');
        const buf = Buffer.allocUnsafe(CHUNK);
        let n;
        try {
          while ((n = fs.readSync(fdin, buf, 0, CHUNK, null)) > 0) write(buf.subarray(0, n));
        } finally { fs.closeSync(fdin); }
        central.push(Buffer.concat([
          centralHeader(nameBuf.length, 0, dt, crc, size, size, headOffset), nameBuf
        ]));
      }
    }

    // 中央目录
    const cdOffset = offset;
    for (const c of central) write(c);
    const cdSize = offset - cdOffset;

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(SIG_EOCD, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(central.length, 8);
    eocd.writeUInt16LE(central.length, 10);
    eocd.writeUInt32LE(cdSize >>> 0, 12);
    eocd.writeUInt32LE(cdOffset >>> 0, 16);
    eocd.writeUInt16LE(0, 20);
    write(eocd);
  } finally {
    fs.closeSync(fd);
  }

  return { entries: central.length, bytes: offset, raw: totalRaw, stored, deflated };
}

module.exports = { zip, listZip };

/**
 * 读取 zip 中央目录，返回条目名数组（用于备份后校验）
 * 只读文件尾部 66KB 找 EOCD，再读中央目录，不解析数据区。
 */
function listZip(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const st = fs.fstatSync(fd);
    const tailLen = Math.min(st.size, 66560);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, st.size - tailLen);

    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === SIG_EOCD) { eocd = i; break; }
    }
    if (eocd < 0) return null;

    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);

    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);

    const names = [];
    let p = 0;
    for (let i = 0; i < count && p + 46 <= cd.length; i++) {
      if (cd.readUInt32LE(p) !== SIG_CENTRAL) break;
      const nameLen = cd.readUInt16LE(p + 28);
      names.push(cd.toString('utf8', p + 46, p + 46 + nameLen));
      p += 46 + nameLen + cd.readUInt16LE(p + 30) + cd.readUInt16LE(p + 32);
    }
    return names;
  } finally { fs.closeSync(fd); }
}
