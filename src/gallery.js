/**
 * 图片仓库：一个根目录 + 一份 index.json，供「作品页」和「参考图库」共用。
 *
 * 目录下可以有**一级子目录**当分类：子目录名就是 `folder`，根目录的文件 `folder` 是空串。
 * 索引常驻内存，落盘走「写临时文件再 rename」。索引损坏或文件被外部删掉时不抛错，
 * 静默当空/跳过，避免一个坏文件把整个 World 卡死。
 *
 * 磁盘同步（`sync()`）只在开关打开时跑：把目录里已有的图片收进索引（`origin: 'disk'`），
 * 把索引里已经不存在的文件移出索引。它只读磁盘、只改索引，不会删任何文件；
 * 自动清理（`#prune`）也只删插件自己写出来的图，外来图永远不动。
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';

const INDEX_FILE = 'index.json';
const VERSION = 2;

const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** 插件自己写出来的图；只有这些会被自动清理删文件。 */
const OWNED_ORIGINS = new Set(['api', 'edit', 'show', 'selftest']);

const pad = (n, width = 2) => String(n).padStart(width, '0');

function stampOf(date) {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function newId() {
  return randomBytes(4).toString('hex');
}

function intOf(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

/** 文件夹名只认一级、不含 `..`、不以分隔符开头；不合法就当根目录。 */
export function safeFolder(value) {
  const raw = String(value ?? '').trim().replace(/\\/g, '/');
  if (!raw || raw === '.' || isAbsolute(raw)) return '';
  const parts = raw.split('/').filter((part) => part && part !== '.' && part !== '..');
  return parts.length ? parts[0] : '';
}

/** 去掉模型/用户给的名字里不能进文件名的字符。 */
export function safeName(value, fallback = '') {
  const raw = String(value ?? '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (raw || fallback).slice(0, 60);
}

export class Gallery {
  #items = [];
  #loaded = false;

  /**
   * @param {{dir: string, keep?: number, autoKeep?: boolean, scan?: boolean, depth?: number}} opts
   */
  constructor(opts = {}) {
    this.dir = String(opts.dir ?? '.');
    this.keep = intOf(opts.keep, 200);
    this.autoKeep = opts.autoKeep !== false;
    this.scan = opts.scan === true;
    this.depth = Math.max(0, Math.min(intOf(opts.depth, 1), 2));
  }

  get indexFile() {
    return join(this.dir, INDEX_FILE);
  }

  ensure() {
    mkdirSync(this.dir, { recursive: true });
    return this.dir;
  }

  get count() {
    this.#load();
    return this.#items.length;
  }

  get totalBytes() {
    this.#load();
    return this.#items.reduce((sum, item) => sum + intOf(item.bytes), 0);
  }

  /**
   * 磁盘上真实存在的文件夹（含还空着的），最多两层。
   *
   * 只看目录项、不看文件，所以即使 `scan` 关着（不主动收图）也能把用户刚建的文件夹列出来；
   * 名字同样走 `safeFolder`，不认的字符直接跳过。
   */
  diskFolders() {
    const out = [];
    if (!existsSync(this.dir)) return out;
    const walkDir = (rel, level) => {
      let entries = [];
      try {
        entries = readdirSync(rel ? join(this.dir, rel) : this.dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const name = safeFolder(rel ? `${rel}/${entry.name}` : entry.name);
        if (!name) continue;
        out.push(name);
        if (level < 1) walkDir(name, level + 1);
      }
    };
    walkDir('', 0);
    return out;
  }

  /** 现有文件夹及张数（磁盘上还空着的也算，张数 0）；根目录（未分类）的 name 是空串，排在最前。 */
  folders() {
    this.#load();
    const map = new Map();
    for (const name of this.diskFolders()) map.set(name, 0);
    for (const item of this.#items) {
      const key = item.folder || '';
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => (a.name === '' ? -1 : b.name === '' ? 1 : a.name.localeCompare(b.name)));
  }

  /** @param {string} [folder] 省略或 `null` = 全部；`''` = 根目录；其它 = 该文件夹。 */
  #matching(folder) {
    if (folder === undefined || folder === null) return this.#items;
    const want = safeFolder(folder);
    return this.#items.filter((item) => (item.folder || '') === want);
  }

  list(limit = 24, folder) {
    this.#load();
    const n = Math.max(0, intOf(limit, 24));
    const items = this.#matching(folder);
    return items.slice(0, n || items.length).map((item) => this.#hydrate(item));
  }

  get(ref) {
    this.#load();
    const key = String(ref ?? '').trim().replace(/^["']|["']$/g, '');
    if (!key) return null;
    const lower = key.toLowerCase();
    let abs = '';
    try {
      abs = resolve(key).toLowerCase();
    } catch {
      abs = '';
    }
    const item = this.#items.find((it) => it.id === lower
      || it.file.toLowerCase() === lower
      || (it.name && String(it.name).toLowerCase() === lower)
      || (it.rel && it.rel.toLowerCase() === lower)
      || it.path.toLowerCase() === lower
      || (abs && it.path.toLowerCase() === abs));
    return item ? this.#hydrate(item) : null;
  }

  /** 存一张图并返回记录；`bytes` 是 Buffer/Uint8Array。 */
  add(entry) {
    this.#load();
    this.ensure();
    const bytes = Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(entry.bytes);
    const mime = String(entry.mime ?? 'image/png');
    const ext = String(entry.ext ?? EXT_BY_MIME[mime] ?? 'png').replace(/^\./, '').toLowerCase();
    const now = new Date();
    const id = newId();
    const folder = safeFolder(entry.folder);
    const target = folder ? join(this.dir, folder) : this.dir;
    mkdirSync(target, { recursive: true });
    const file = this.#uniqueFile(target, `${stampOf(now)}-${id}.${ext}`);
    const path = join(target, file);
    writeFileSync(path, bytes);
    const item = {
      id,
      file,
      rel: folder ? `${folder}/${file}` : file,
      path,
      folder,
      mime: MIME_BY_EXT[ext] ?? mime,
      ext,
      bytes: bytes.length,
      prompt: String(entry.prompt ?? '').slice(0, 2000),
      note: String(entry.note ?? '').slice(0, 200),
      model: String(entry.model ?? ''),
      size: String(entry.size ?? ''),
      source: String(entry.source ?? 'api'),
      origin: String(entry.origin ?? 'api'),
      name: safeName(entry.name),
      addedBy: String(entry.addedBy ?? ''),
      createdAt: now.toISOString(),
    };
    this.#items.unshift(item);
    this.#prune();
    this.#save();
    return this.#hydrate(item);
  }

  /**
   * 把一个外部文件复制进仓库（参考图库用）。
   * @param {string} src 源文件绝对路径
   */
  importFile(src, { folder = '', name = '', origin = 'ref', addedBy = 'user', source = 'import' } = {}) {
    this.#load();
    this.ensure();
    const stat = statSync(src);
    if (!stat.isFile()) throw new Error('不是一个文件');
    const ext = extname(src).slice(1).toLowerCase();
    const mime = MIME_BY_EXT[ext];
    if (!mime) throw new Error(`不支持的图片格式：${ext || '无扩展名'}`);
    const safe = safeFolder(folder);
    const target = safe ? join(this.dir, safe) : this.dir;
    mkdirSync(target, { recursive: true });
    const stem = safeName(name, safeName(src.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, ''), '参考图'));
    const file = this.#uniqueFile(target, `${stem}.${ext}`);
    const path = join(target, file);
    copyFileSync(src, path);
    const item = {
      id: newId(),
      file,
      rel: safe ? `${safe}/${file}` : file,
      path,
      folder: safe,
      mime,
      ext,
      bytes: stat.size,
      prompt: '',
      note: '',
      model: '',
      size: '',
      source,
      origin,
      name: stem,
      addedBy,
      createdAt: new Date().toISOString(),
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
    };
    this.#items.unshift(item);
    this.#save();
    return this.#hydrate(item);
  }

  /**
   * 把一段图片字节写进仓库（Electron 44 的渲染进程拿不到拖入文件的绝对路径，
   * 面板只能把字节发过来，这里接住）。`name` 是带扩展名的文件名。
   */
  importBytes(buffer, { name = '', folder = '', origin = 'ref', addedBy = 'user', source = 'drag' } = {}) {
    this.#load();
    this.ensure();
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
    if (!buf.length) throw new Error('收到的是空文件');
    const safe = safeFolder(folder);
    const target = safe ? join(this.dir, safe) : this.dir;
    mkdirSync(target, { recursive: true });
    const asked = String(name ?? '');
    const ext = extname(asked).slice(1).toLowerCase();
    const mime = MIME_BY_EXT[ext];
    if (!mime) throw new Error(`不支持的图片格式：${ext || '无扩展名'}`);
    const stem = safeName(asked.replace(/\.[^.]+$/, ''), '参考图');
    const file = this.#uniqueFile(target, `${stem}.${ext}`);
    const path = join(target, file);
    writeFileSync(path, buf);
    const item = {
      id: newId(),
      file,
      rel: safe ? `${safe}/${file}` : file,
      path,
      folder: safe,
      mime,
      ext,
      bytes: buf.length,
      prompt: '',
      note: '',
      model: '',
      size: '',
      source,
      origin,
      name: stem,
      addedBy,
      createdAt: new Date().toISOString(),
      sha256: createHash('sha256').update(buf).digest('hex'),
    };
    this.#items.unshift(item);
    this.#save();
    return this.#hydrate(item);
  }

  /** 改名（只改索引里的显示名，不动文件）。 */
  update(ref, patch = {}) {
    this.#load();
    const item = this.get(ref);
    if (!item) return null;
    const target = this.#items.find((it) => it.id === item.id);
    if (!target) return null;
    if (Object.hasOwn(patch, 'name')) target.name = safeName(patch.name, target.name || '');
    if (Object.hasOwn(patch, 'note')) target.note = String(patch.note ?? '').slice(0, 200);
    if (Object.hasOwn(patch, 'folder')) {
      const folder = safeFolder(patch.folder);
      if (folder) target.folder = folder;
    }
    this.#save();
    return this.#hydrate(target);
  }

  remove(ref) {
    this.#load();
    const item = this.get(ref);
    if (!item) return false;
    this.#items = this.#items.filter((it) => it.id !== item.id);
    // 外来图只移出索引，不碰磁盘上的原件。
    if (OWNED_ORIGINS.has(item.origin)) this.#unlink(item.path);
    this.#save();
    return true;
  }

  clear() {
    this.#load();
    const removed = this.#items.length;
    for (const item of this.#items) {
      if (OWNED_ORIGINS.has(item.origin)) this.#unlink(item.path);
    }
    this.#items = [];
    this.#save();
    return removed;
  }

  /** 某一页的摘要；`limit` 是本页最多几张，`offset` 从第几张开始（0 = 最新）。 */
  summary(limit = 60, offset = 0, folder) {
    this.#load();
    const n = Math.min(200, Math.max(1, intOf(limit, 60)));
    const items = this.#matching(folder);
    const start = Math.min(intOf(offset, 0), items.length);
    const page = items.slice(start, start + n);
    return {
      dir: this.dir,
      indexFile: this.indexFile,
      keep: this.keep,
      count: items.length,
      total: this.#items.length,
      totalBytes: this.totalBytes,
      folders: this.folders(),
      folder: folder === undefined || folder === null ? null : safeFolder(folder),
      offset: start,
      shown: page.length,
      items: page.map((item) => this.#hydrate(item)),
    };
  }

  /** 某张图在（筛选后）列表里的下标（0 = 最新），找不到是 -1；作品页据此跳到所在页。 */
  indexOf(ref, folder) {
    const item = this.get(ref);
    if (!item) return -1;
    return this.#matching(folder).findIndex((it) => it.id === item.id);
  }

  /**
   * 与磁盘对齐：把目录里的图片收进索引、把消失的文件移出索引。
   * 只读磁盘、只改索引；返回是否有变化。
   */
  sync() {
    this.#load();
    if (!this.scan || !existsSync(this.dir)) return false;
    let changed = false;
    const seen = new Set();
    const walk = (dir, folder, level) => {
      let entries = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (level < this.depth) walk(full, safeFolder(entry.name), level + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        const ext = extname(entry.name).slice(1).toLowerCase();
        const mime = MIME_BY_EXT[ext];
        if (!mime) continue;
        const rel = folder ? `${folder}/${entry.name}` : entry.name;
        seen.add(rel.toLowerCase());
        const known = this.#items.find((it) => (it.rel || it.file).toLowerCase() === rel.toLowerCase());
        if (known) {
          if ((known.folder || '') !== folder) {
            known.folder = folder;
            known.rel = rel;
            known.path = full;
            changed = true;
          }
          continue;
        }
        let stat = null;
        try {
          stat = statSync(full);
        } catch {
          continue;
        }
        this.#items.push({
          id: newId(),
          file: entry.name,
          rel,
          path: full,
          folder,
          mime,
          ext,
          bytes: stat.size,
          prompt: '',
          note: '',
          model: '',
          size: '',
          source: 'disk',
          origin: 'disk',
          name: safeName(entry.name.replace(/\.[^.]+$/, '')),
          addedBy: '',
          createdAt: stat.mtime.toISOString(),
        });
        changed = true;
      }
    };
    walk(this.dir, '', 0);
    const kept = this.#items.filter((item) => {
      const rel = (item.rel || item.file || '').toLowerCase();
      const onDisk = seen.has(rel) || existsSync(item.path);
      if (!onDisk) changed = true;
      return onDisk;
    });
    if (kept.length !== this.#items.length) this.#items = kept;
    if (changed) {
      this.#items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      this.#save();
    }
    return changed;
  }

  /** 对外（模型、浏览器）的形态：不暴露 Buffer，路径是绝对路径。 */
  #hydrate(item) {
    return { ...item };
  }

  /** 同目录重名时加 `-2`、`-3`… */
  #uniqueFile(dir, wanted) {
    const ext = extname(wanted);
    const stem = wanted.slice(0, wanted.length - ext.length);
    let name = wanted;
    let n = 1;
    while (existsSync(join(dir, name))) {
      n += 1;
      name = `${stem}-${n}${ext}`;
    }
    return name;
  }

  #unlink(path) {
    try {
      rmSync(path, { force: true });
    } catch {
      /* 文件已经不在了，或者被别的程序占着；索引照删。 */
    }
  }

  /** 超出上限只清理插件自己写的图；外来图留在磁盘上，索引里也不再无限涨。 */
  #prune() {
    if (!this.autoKeep || !this.keep || this.#items.length <= this.keep) return;
    const dropped = this.#items.splice(this.keep);
    for (const item of dropped) {
      if (OWNED_ORIGINS.has(item.origin)) this.#unlink(item.path);
    }
  }

  #load() {
    if (this.#loaded) return;
    this.#loaded = true;
    const file = this.indexFile;
    if (!existsSync(file)) {
      this.#items = [];
      return;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      parsed = null;
    }
    const raw = Array.isArray(parsed) ? parsed : parsed?.items;
    if (!Array.isArray(raw)) {
      this.#items = [];
      return;
    }
    const items = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object' || typeof entry.file !== 'string') continue;
      const folder = safeFolder(entry.folder);
      const rel = typeof entry.rel === 'string' && entry.rel ? entry.rel.replace(/\\/g, '/') : (folder ? `${folder}/${entry.file}` : entry.file);
      const path = typeof entry.path === 'string' && isAbsolute(entry.path)
        ? entry.path
        : join(this.dir, ...rel.split('/'));
      let bytes = intOf(entry.bytes);
      try {
        if (!existsSync(path)) continue;
        bytes = statSync(path).size;
      } catch {
        continue;
      }
      const ext = String(entry.ext ?? path.split('.').pop() ?? 'png').toLowerCase();
      items.push({
        id: typeof entry.id === 'string' && entry.id ? entry.id : newId(),
        file: entry.file,
        rel,
        path,
        folder,
        mime: String(entry.mime ?? MIME_BY_EXT[ext] ?? 'image/png'),
        ext,
        bytes,
        prompt: String(entry.prompt ?? ''),
        note: String(entry.note ?? ''),
        model: String(entry.model ?? ''),
        size: String(entry.size ?? ''),
        source: String(entry.source ?? 'api'),
        origin: String(entry.origin ?? (entry.source === 'disk' ? 'disk' : 'api')),
        name: String(entry.name ?? ''),
        addedBy: String(entry.addedBy ?? ''),
        createdAt: String(entry.createdAt ?? new Date().toISOString()),
      });
    }
    this.#items = items;
    const before = items.length;
    this.#prune();
    if (this.#items.length !== before) this.#save();
  }

  #save() {
    try {
      this.ensure();
      const body = JSON.stringify({ version: VERSION, items: this.#items }, null, 2);
      const tmp = `${this.indexFile}.tmp`;
      writeFileSync(tmp, body);
      renameSync(tmp, this.indexFile);
    } catch {
      /* 磁盘写不进去时不让画图失败；下一次成功写入会覆盖。 */
    }
  }
}
