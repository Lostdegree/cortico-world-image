/**
 * 图片工坊 World。
 *
 * 四件事：调 OpenAI 兼容的图片接口作画、把图落盘并记进索引、
 * 把图作为工具回执的 blob 交给 Core（于是进模型上下文与日志）、
 * 在自己的控制台页里实时显示。
 *
 * 只依赖框架契约与 Node 内置模块，服务端不需要编译。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ImageApiError, editImage, generateImage, normalizeCloudSize } from './api.js';
import { ChainError, chainSnapshot, entryLabel, entryState, parseChainEntries, runChain } from './chain.js';
import { comfyDraw, comfyEdit, comfyFree, listModels, literalDenoise, normalizeWorkflow, validateOverrides, workflowUsesPlaceholder, probe as probeComfy } from './comfyui.js';
import { dueTargets, idleMinutes, nextDelay } from './idle.js';
import { DEFAULTS, ID, configGroup, text } from './config.js';
import { Gallery } from './gallery.js';
import { samplePng } from './png.js';
import { TOOL_SPECS } from './tools.js';

/** 扩展包自带的模板；部署侧的覆盖文件由框架自己接在后面。 */
const ENV_PROMPT_FILE = fileURLToPath(new URL('../ENV_PROMPT.md', import.meta.url));

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const msg = (err) => (err instanceof Error ? err.message : String(err));
const asText = (value) => (typeof value === 'string' ? value.trim() : '');

// ---------------------------------------------------------------------------
// QQ 发图：本扩展不碰别人的安装目录了
// ---------------------------------------------------------------------------
//
// 以前这里有一整套「给第三方 QQ 扩展打补丁」的代码（0.3.x–0.6.2）：每次启动重写
// `cortico-world-qq-better-alont1` 与 `cortico-world-qq-final` 的源码，让 `[图片:…]`
// 认绝对路径与工作区相对路径。2026-10-28 起这些补丁搬到了 `cortico-world-patchkit`（补丁台），
// 由那边按版本留备份、按开关打与还原；本模块不再 import、不再写别的扩展的文件。
//
// 本扩展只负责把图和信息说清楚：
// - 旧包 `cortico-world-qq-better-alont1`：`qq_send_image` 填文件绝对路径（不打补丁也能用绝对路径）；
// - 新版 `cortico-world-qq-final` 0.6.35 及更早：打上补丁台那处「发图认路径」后可以写路径；
// - 新版 `cortico-world-qq-final` 0.6.36 起只发 `dist/`：没有源码可打，把它配置里的图片库目录
//   （`worlds.qqbot.imageDir`）指到本扩展的出图目录，正文写 `[图片:文件名]` 就能发。
// 三条都在设置项的说明与 ENV_PROMPT 里写着，模型照着说就行。

export class ImageWorld {
  #host = null;
  #streams = new Set();
  #gallery = null;
  #busy = 0;
  #lastError = '';
  #lastItemAt = '';
  /** 本地 ComfyUI 的「最后一次用」时间：地址 → 毫秒时间戳，空闲卸载靠它算。 */
  #comfyUse = new Map();
  #idleTimer = null;
  /** 参考图库（`refsDir` 下那一套），与作品库分开建索引。 */
  #refs = null;
  /** 磁盘同步的节流时间戳：面板连点刷新时别反复扫目录。 */
  #lastSync = 0;
  #lastRefsSync = 0;
  /** 「新参考图交给桌宠起名」的推送节流：攒一小会儿再叫，30 秒内只叫一次。 */
  #refWake = null;

  constructor(opts = {}) {
    this.id = ID;
    this.cfg = opts.cfg ?? { ...DEFAULTS };
    this.dataDir = opts.dataDir ?? process.cwd();
    this.botDir = opts.botDir ?? process.cwd();
    this.packageDir = opts.packageDir ?? process.cwd();
    this.secret = typeof opts.secret === 'function' ? opts.secret : () => '';
    this.storeSecret = typeof opts.storeSecret === 'function' ? opts.storeSecret : () => {};
    this.language = 'zh';
  }

  // -------------------------------------------------------------------------
  // 配置：config.json 的段被控制台热改，每次用时现读
  // -------------------------------------------------------------------------

  #raw(key) {
    const value = this.cfg?.[key];
    return value === undefined || value === null ? DEFAULTS[key] : value;
  }

  #str(key) {
    const value = this.#raw(key);
    const s = typeof value === 'string' ? value.trim() : '';
    return s || String(DEFAULTS[key] ?? '');
  }

  #num(key, min, max) {
    const n = Number(this.#raw(key));
    if (!Number.isFinite(n)) return Number(DEFAULTS[key]) || min;
    return Math.min(Math.max(n, min), max);
  }

  #bool(key) {
    const value = this.#raw(key);
    return typeof value === 'boolean' ? value : Boolean(DEFAULTS[key]);
  }

  // -------------------------------------------------------------------------
  // 本地 ComfyUI：出图前探活、空闲久了自己卸模型
  // -------------------------------------------------------------------------

  /**
   * 出图前先问一句「在跑吗」：`/system_stats` 一问就答。
   * 没跑就把话说清楚，省得用户拿到一句干巴巴的 `fetch failed`。
   */
  async #requireComfy(baseUrl) {
    if (!this.#bool('probeBeforeDraw')) return;
    const got = await probeComfy(baseUrl, { timeoutMs: 4000 });
    if (got.ok) return;
    throw new ImageApiError(
      `本地 ComfyUI 没在跑（${baseUrl} 连不上：${got.error}）。先把 ComfyUI 启动起来（跑它的 main.py，或打开 Comfy Desktop 等它加载完），或者把这一档的地址改成它实际监听的端口。`,
      { status: 503 },
    );
  }

  /** 记一笔「这个地址刚画过一张」，并按空闲分钟数排下一次卸载。 */
  #noteComfyUse(baseUrl) {
    if (!idleMinutes(this.#raw('idleUnloadMinutes'))) return;
    this.#comfyUse.set(baseUrl, Date.now());
    this.#scheduleIdle();
  }

  #scheduleIdle() {
    if (this.#idleTimer) return;
    const minutes = idleMinutes(this.#raw('idleUnloadMinutes'));
    if (!minutes) return;
    const wait = nextDelay(this.#comfyUse, Date.now(), minutes);
    if (!wait) return;
    this.#idleTimer = setTimeout(() => { void this.#unloadIdle(); }, Math.min(wait, 24 * 60 * 60 * 1000));
    // 别为了一个定时器把进程钉住（库里跑的时候尤其重要）。
    if (typeof this.#idleTimer?.unref === 'function') this.#idleTimer.unref();
  }

  /** 到点了：让空闲够久的 ComfyUI 卸掉模型，还回显存；没到点的重新排。 */
  async #unloadIdle() {
    this.#idleTimer = null;
    const minutes = idleMinutes(this.#raw('idleUnloadMinutes'));
    if (!minutes) return;
    for (const baseUrl of dueTargets(this.#comfyUse, Date.now(), minutes)) {
      this.#comfyUse.delete(baseUrl);
      try {
        await comfyFree(baseUrl, { timeoutMs: 8000 });
      } catch {
        // 对方已经关了、或老版本没这条路由：尽力而为，不再纠缠
      }
    }
    if (this.#comfyUse.size) this.#scheduleIdle();
  }

  #text() {
    return text(this.language);
  }

  /**
   * 解析模型链：`worlds.image.models`（JSON 数组）优先，空则退回旧的单档配置。
   * 每次现读，控制台改完即生效。
   */
  #chain() {
    return parseChainEntries(this.#raw('models'), {
      baseUrl: this.#str('baseUrl'),
      model: this.#str('model'),
      apiKeySecret: this.#str('apiKeySecret'),
      size: this.#str('size'),
      quality: this.#str('quality'),
      format: this.#str('format'),
      extraBody: this.#raw('extraBody'),
      timeoutMs: this.#num('timeoutMs', 10000, 900000),
    });
  }

  /** 这一档现在能不能用（ComfyUI 只要地址 + ckpt，OpenAI 兼容还要求有密钥）。 */
  #entryState(entry) {
    return entryState(entry, { apiKey: this.#entryKey(entry) });
  }

  /** 能出图的那些档，顺序不变。 */
  #usableEntries(entries, { forEdit = false } = {}) {
    return entries.filter((entry) => this.#entryState(entry).ok && (!forEdit || entry.edit));
  }

  /** 一档都没有时，把每档差在哪拼成一句话。 */
  #chainReasons(entries) {
    const lines = entries.map((entry) => `- ${entryLabel(entry)}（${entry.preset}）：${this.#entryState(entry).reason || '可用'}`);
    return lines.length ? `\n${lines.join('\n')}` : '模型链是空的，去「图片工坊 → 状态 → 模型链」里配一档';
  }

  /** 图片根目录：配置了就用配置的（相对路径按 bot 目录解析），否则 <dataDir>/images。 */
  dir() {
    const raw = String(this.#raw('saveDir') ?? '').trim();
    if (!raw) return join(this.dataDir, 'images');
    return isAbsolute(raw) ? raw : resolve(this.botDir, raw);
  }

  /**
   * 密钥只在内存里过一手，不写 config.json。
   *
   * 只问部署自己的密钥库（`ctx.secret`）：别的扩展目录里的 `.env` 一概不去翻 ——
   * 扩展之间不共享密钥文件，谁家的密钥谁家管。
   */
  #keyLookup(name = this.#str('apiKeySecret')) {
    if (!name) return { name, value: '', from: '', provider: '' };
    let own = '';
    try {
      own = String(this.secret(name) ?? '').trim();
    } catch {
      own = '';
    }
    return { name, value: own, from: own ? 'bot' : '', provider: '' };
  }

  /** 某一档要的密钥：先看这一档的 `apiKeySecret`，没写就用全局那个。 */
  #entryKey(entry) {
    const name = String(entry?.apiKeySecret ?? '').trim() || this.#str('apiKeySecret');
    return name ? this.#keyLookup(name).value : '';
  }

  apiKey() {
    return this.#keyLookup().value;
  }

  /** 参考图库根目录：配置了就用配置的（相对路径按 bot 目录解析），否则 <dataDir>/refs。 */
  refsDir() {
    const raw = String(this.#raw('refsDir') ?? '').trim();
    if (!raw) return join(this.dataDir, 'refs');
    return isAbsolute(raw) ? raw : resolve(this.botDir, raw);
  }

  #galleryFor() {
    const dir = this.dir();
    const keep = this.#num('keep', 0, 5000);
    const scan = this.#bool('galleryScan');
    if (!this.#gallery || this.#gallery.dir !== dir) this.#gallery = new Gallery({ dir, keep, scan });
    else {
      this.#gallery.keep = keep;
      this.#gallery.scan = scan;
    }
    // 磁盘同步有代价：最多每两秒看一眼目录，面板连点刷新不会反复扫。
    const now = Date.now();
    if (scan && now - this.#lastSync >= 2_000) {
      this.#lastSync = now;
      try {
        this.#gallery.sync();
      } catch {
        // 同步失败不该影响出图：目录读不了，用已经索引到的那份。
      }
    }
    return this.#gallery;
  }

  /** 参考图库：永远与目录对齐（小目录，代价可忽略），不自动清理、不写保留张数。 */
  #refsFor() {
    const dir = this.refsDir();
    if (!this.#refs || this.#refs.dir !== dir) this.#refs = new Gallery({ dir, keep: 0, autoKeep: false, scan: true, depth: 1 });
    const now = Date.now();
    if (now - this.#lastRefsSync >= 2_000) {
      this.#lastRefsSync = now;
      try {
        this.#refs.sync();
      } catch {
        // 同上：同步失败就用旧索引。
      }
    }
    return this.#refs;
  }

  #envState() {
    const t = this.#text();
    const { entries, error } = this.#chain();
    const key = this.#keyLookup();
    const base = {
      name: key.name,
      keySet: Boolean(key.value),
      keyFrom: key.from,
      baseUrl: '',
      model: '',
      chain: [],
      chainError: error,
    };
    if (error) return { ...base, ok: false, detail: `${t.readyChainBad}：${error}` };
    const states = entries.map((entry) => ({ entry, state: this.#entryState(entry) }));
    const chain = states.map(({ entry, state }) => ({
      name: entryLabel(entry),
      preset: entry.preset,
      baseUrl: entry.baseUrl,
      model: entry.preset === 'comfyui' ? entry.ckpt : entry.model,
      ok: state.ok,
      reason: state.reason,
    }));
    const usable = states.filter((s) => s.state.ok).map((s) => s.entry);
    if (!usable.length) {
      const first = entries[0];
      const bare = entries.length === 1 && !first?.baseUrl;
      return {
        ...base,
        chain,
        ok: false,
        baseUrl: first?.baseUrl ?? '',
        model: first ? entryLabel(first) : '',
        detail: bare ? t.readyNoBase : `${t.readyNoChain}${this.#chainReasons(entries)}`,
      };
    }
    const labels = usable.map(entryLabel);
    return {
      ...base,
      chain,
      ok: true,
      baseUrl: usable[0].baseUrl,
      model: labels[0],
      detail: labels.length > 1 ? t.readyChain(labels.join(' → ')) : t.readyOk(labels[0]),
    };
  }

  // -------------------------------------------------------------------------
  // 提示词
  // -------------------------------------------------------------------------

  /** 文本归 ENV_PROMPT.md，这里只报两个占位符的值。 */
  envPromptVars() {
    const env = this.#envState();
    return {
      'image.dir': this.dir(),
      'image.refs': this.refsDir(),
      'image.ready': env.detail,
    };
  }

  // -------------------------------------------------------------------------
  // 工具
  // -------------------------------------------------------------------------

  tools() {
    // 声明在 src/tools.js，definition 的 describe.tools 用的是同一份（框架 0.2 起必需）。
    return TOOL_SPECS.map(({ name, description, parameters, tags }) => ({
      name,
      description,
      parameters,
      tags,
      handler: async (args) => this.#runTool(name, args ?? {}),
    }));
  }

  /** 按名字把 handler 接到各工具的实现上；名字表就是 TOOL_SPECS。 */
  async #runTool(name, args) {
    switch (name) {
      case 'image_models': return this.#models();
      case 'image_draw': return await this.#draw(args);
      case 'image_edit': return await this.#edit(args);
      case 'image_gallery': return await this.#list(args);
      case 'image_ref': return await this.#refsOp(args);
      case 'image_show': return await this.#show(args);
      default: throw new Error(`未知工具：${name}`);
    }
  }

  #models() {
    const { entries, error } = this.#chain();
    if (error) return { text: `模型链配置有误，无法发现模型。`, failed: true };
    const lines = entries.map((entry) => {
      const state = this.#entryState(entry);
      const draw = state.ok ? '配置就绪（未探活）' : state.reason;
      const edit = !state.ok ? state.reason : entry.edit ? '配置就绪（未探活）' : '未启用改图';
      return `- ${entryLabel(entry)}（${entry.preset}）：画图 ${draw}；改图 ${edit}`;
    });
    return { text: `已配置模型档（按优先级；运行时仍可能失败）：\n${lines.join('\n')}` };
  }

  async #draw(args) {
    const prompt = asText(args.prompt);
    if (!prompt) return { text: '[image_draw 没执行] prompt 是空的。不想画就别调用。', failed: true };
    const { entries, error } = this.#chain();
    if (error) return { text: `[image_draw 没执行] ${error}`, failed: true };
    const usable = this.#usableEntries(entries);
    const named = asText(args.model);
    if (!named && !usable.length) return { text: `[image_draw 没执行] 没有能出图的一档：${this.#chainReasons(entries)}`, failed: true };
    const size = asText(args.size);
    const quality = asText(args.quality);
    let overrides;
    try { overrides = validateOverrides(args, { strictSize: false }); } catch (err) { return this.#failure('image_draw', err); }
    this.#busy += 1;
    try {
      const res = await runChain(named ? entries : usable, (entry) => {
        const state = this.#entryState(entry);
        if (!state.ok) throw new ImageApiError(state.reason);
        return this.#generateWith(entry, { prompt, size, quality, overrides });
      }, { only: named, fallback: this.#bool('namedModelFallback'), allowCrossEndpoint: this.#bool('allowCrossEndpointFallback') });
      const used = res.entry;
      const label = entryLabel(used);
      const shown = res.revisedPrompt ? String(res.revisedPrompt) : prompt;
      const note = asText(args.note);
      const sentSize = used.preset === 'openai' ? normalizeCloudSize(size || used.size) : '';
      const dims = res.size || sentSize || size || used.size || 'auto';
      const { item, warning } = this.#saveSafe({
        bytes: res.bytes,
        mime: res.mime,
        prompt: shown,
        note,
        model: label,
        size: dims,
        source: 'api',
      });
      return this.#outcome({
        verb: '画好了。',
        bytes: res.bytes,
        mime: res.mime,
        prompt: shown,
        note,
        model: label,
        size: dims,
        item,
        warning,
        attempts: res.attempts,
        hint: [this.#denoiseHint(used, 'draw'), this.#sizeHint(used, size)].filter(Boolean).join('\n'),
      });
    } catch (err) {
      return this.#failure('image_draw', err);
    } finally {
      this.#busy -= 1;
    }
  }

  async #edit(args) {
    const prompt = asText(args.prompt);
    if (!prompt) return { text: '[image_edit 没执行] prompt 是空的。', failed: true };
    // 参考图可以给一张（image）或多张（images，最多 4 张）
    const asked = Array.isArray(args.images) ? args.images.map((it) => asText(it)).filter(Boolean) : [];
    const refs = asked.length ? asked : (asText(args.image) ? [asText(args.image)] : []);
    if (!refs.length) {
      return {
        text: '[image_edit 没执行] 没给参考图：用 image 给一张，或用 images 给多张（绝对路径，或 image_gallery 里的编号）。',
        failed: true,
      };
    }
    if (refs.length > 4) {
      return { text: `[image_edit 没执行] 一次最多改 4 张，这次给了 ${refs.length} 张。`, failed: true };
    }
    const locals = [];
    const missing = [];
    for (const ref of refs) {
      const local = this.#localOf(ref);
      if (local) locals.push(local);
      else missing.push(ref);
    }
    if (missing.length) {
      return {
        text: `[image_edit 没执行] 找不到${missing.length > 1 ? `这 ${missing.length} 张` : '那张'}图：${missing.join('、')}。可以给：参考图库里的名字、image_gallery 里的编号，或绝对/相对路径（相对路径按图片目录、参考图库目录、bot 工作区、当前工作目录依次找；log: 前缀会自动去掉）。`,
        failed: true,
      };
    }
    const { entries, error } = this.#chain();
    if (error) return { text: `[image_edit 没执行] ${error}`, failed: true };
    const usable = this.#usableEntries(entries, { forEdit: true });
    const named = asText(args.model);
    if (!named && !usable.length) return { text: `[image_edit 没执行] 没有能改图的一档：${this.#chainReasons(entries)}`, failed: true };
    const size = asText(args.size);
    const quality = asText(args.quality);
    let overrides;
    try { overrides = validateOverrides(args, { strictSize: false }); } catch (err) { return this.#failure('image_edit', err); }
    this.#busy += 1;
    try {
      const res = await runChain(named ? entries : usable, (entry) => {
        const state = this.#entryState(entry);
        if (!state.ok) throw new ImageApiError(state.reason);
        if (!entry.edit) throw new ImageApiError('未启用改图');
        return this.#editWith(entry, { prompt, size, quality, locals, overrides });
      }, { only: named, fallback: this.#bool('namedModelFallback'), allowCrossEndpoint: this.#bool('allowCrossEndpointFallback') });
      const used = res.entry;
      const label = entryLabel(used);
      const shown = res.revisedPrompt ? String(res.revisedPrompt) : prompt;
      const note = asText(args.note);
      const sentSize = used.preset === 'openai' ? normalizeCloudSize(size || used.size) : '';
      const dims = res.size || sentSize || size || used.size || 'auto';
      const { item, warning } = this.#saveSafe({
        bytes: res.bytes,
        mime: res.mime,
        prompt: shown,
        note,
        model: label,
        size: dims,
        source: 'edit',
      });
      const hints = [res.notice, this.#denoiseHint(used, 'edit'), this.#sizeHint(used, size)].filter(Boolean);
      return this.#outcome({
        verb: locals.length > 1 ? `改好了（用了 ${locals.length} 张参考图）。` : '改好了。',
        bytes: res.bytes,
        mime: res.mime,
        prompt: shown,
        note,
        model: label,
        size: dims,
        item,
        warning,
        attempts: res.attempts,
        hint: hints.join('\n'),
      });
    } catch (err) {
      return this.#failure('image_edit', err);
    } finally {
      this.#busy -= 1;
    }
  }

  /** 用一档后端画一张新图。 */
  async #generateWith(entry, { prompt, size, quality, overrides }) {
    if (entry.preset !== 'comfyui') {
      const unsupported = Object.keys(overrides).filter((key) => key !== 'size');
      if (unsupported.length) throw new ImageApiError(`这一档不支持参数：${unsupported.join('、')}`, { status: 400 });
    }
    if (entry.preset === 'comfyui') {
      validateOverrides(overrides);
      await this.#requireComfy(entry.baseUrl);
      const res = await comfyDraw({
        baseUrl: entry.baseUrl,
        ckpt: entry.ckpt,
        unet: entry.unet,
        textEncoder: entry.textEncoder,
        textEncoderType: entry.textEncoderType,
        vaeName: entry.vaeName,
        loras: entry.loras,
        negative: overrides.negative ?? entry.negative,
        seed: overrides.seed,
        overrides,
        prompt,
        size: size || entry.size,
        denoise: overrides.denoise,
        steps: overrides.steps ?? entry.steps,
        cfg: overrides.cfg ?? entry.cfg,
        sampler: entry.sampler,
        scheduler: entry.scheduler,
        workflow: entry.workflow ? this.#entryWorkflow(entry) : null,
        prefix: 'coopanion',
        timeoutMs: entry.timeoutMs,
      });
      this.#noteComfyUse(entry.baseUrl);
      return { bytes: res.bytes, mime: res.mime, revisedPrompt: null, promptId: res.promptId, size: res.size };
    }
    const key = this.#entryKey(entry);
    if (!key) {
      throw new ImageApiError(`没有配置 ${entry.apiKeySecret || this.#str('apiKeySecret')}：在「图片工坊 → 状态」里填入密钥，或在部署 .env 里写这个变量`, { status: 401 });
    }
    return await generateImage({
      baseUrl: entry.baseUrl,
      apiKey: key,
      model: entry.model,
      prompt,
      size: size || entry.size,
      quality: quality || entry.quality,
      format: entry.format,
      extraBody: entry.extraBody,
      timeoutMs: entry.timeoutMs,
    });
  }

  /** 用一档后端改图：`locals` 是一张或多张本地参考图（已确认存在）。 */
  async #editWith(entry, { prompt, size, quality, locals, overrides }) {
    if (entry.preset !== 'comfyui') {
      const unsupported = Object.keys(overrides).filter((key) => key !== 'size');
      if (unsupported.length) throw new ImageApiError(`这一档不支持参数：${unsupported.join('、')}`, { status: 400 });
    }
    const refs = locals.map((local) => ({
      bytes: readFileSync(local.path),
      mime: local.mime,
      name: local.path.split(/[\\/]/).pop(),
    }));
    const workflow = entry.workflow ? this.#entryWorkflow(entry) : null;
    if (entry.preset === 'comfyui') {
      validateOverrides(overrides);
      await this.#requireComfy(entry.baseUrl);
      const res = await comfyEdit({
        baseUrl: entry.baseUrl,
        ckpt: entry.ckpt,
        unet: entry.unet,
        textEncoder: entry.textEncoder,
        textEncoderType: entry.textEncoderType,
        vaeName: entry.vaeName,
        loras: entry.loras,
        negative: overrides.negative ?? entry.negative,
        seed: overrides.seed,
        overrides,
        prompt,
        images: refs,
        size: size || entry.size,
        denoise: overrides.denoise ?? entry.denoise,
        steps: overrides.steps ?? entry.steps,
        cfg: overrides.cfg ?? entry.cfg,
        sampler: entry.sampler,
        scheduler: entry.scheduler,
        workflow,
        prefix: 'coopanion',
        timeoutMs: entry.timeoutMs,
      });
      this.#noteComfyUse(entry.baseUrl);
      return { bytes: res.bytes, mime: res.mime, revisedPrompt: null, promptId: res.promptId, size: res.size };
    }
    const key = this.#entryKey(entry);
    if (!key) {
      throw new ImageApiError(`没有配置 ${entry.apiKeySecret || this.#str('apiKeySecret')}`, { status: 401 });
    }
    const res = await editImage({
      baseUrl: entry.baseUrl,
      apiKey: key,
      model: entry.model,
      prompt,
      images: refs,
      size: size || entry.size,
      quality: quality || entry.quality,
      format: entry.format,
      extraBody: entry.extraBody,
      timeoutMs: entry.timeoutMs,
    });
    return { ...res, notice: res.notice ?? '' };
  }

  /** 这一档的自定义工作流：贴进来的可能是对象，也可能是整份 JSON 字符串；脏的话直接讲清楚。 */
  #entryWorkflow(entry) {
    const { workflow, error } = normalizeWorkflow(entry.workflow);
    if (error) throw new ImageApiError(`这一档的自定义工作流用不了：${error}`, { status: 400 });
    return workflow;
  }

  /**
   * image_ref：参考图库的增删改查。
   *
   * add 用本地图片（绝对/相对路径都行）——桌宠自己收纳图用；
   * rename 让桌宠把用户随手起的名字改成短名字。
   */
  async #refsOp(args) {
    const action = asText(args.action);
    const refs = this.#refsFor();
    if (action === 'add') {
      const path = asText(args.path);
      if (!path) return { text: '[image_ref 没执行] add 要给 path：本地图片的绝对路径或相对路径。', failed: true };
      const hit = this.#localOf(path);
      if (!hit) return { text: `[image_ref 没执行] 找不到这张图：${path}`, failed: true };
      try {
        const item = refs.importFile(hit.path, {
          name: asText(args.name),
          folder: asText(args.folder),
          origin: 'api',
          addedBy: 'pet',
          source: hit.from || '桌宠导入',
        });
        this.#pushRefAdded(item);
        return { text: `已加进参考图库：${item.name || item.file}${item.folder ? `（文件夹「${item.folder}」）` : ''}\n  路径：${item.path}` };
      } catch (err) {
        return { text: `[image_ref 没执行] ${msg(err)}`, failed: true };
      }
    }
    if (action === 'list') {
      const raw = Number(args.limit);
      const limit = Number.isFinite(raw) ? Math.max(1, Math.min(Math.round(raw), 60)) : 20;
      const folder = asText(args.folder);
      const items = refs.list(limit, folder || undefined);
      const folders = refs.folders().filter((f) => f.name);
      const head = folder ? `文件夹「${folder}」里的参考图` : '参考图库';
      if (!items.length) return `${head}是空的。`;
      const lines = items.map((it) => {
        const from = it.source || it.origin || '';
        return `- ${it.name || it.file} · ${it.folder ? `[${it.folder}] ` : ''}${from}\n  路径：${it.path}`;
      });
      const tail = folders.length ? `\n文件夹：${folders.map((f) => `${f.name}(${f.count})`).join('、')}。` : '';
      return `${head} ${items.length} 张（名字可以给 image_edit 当参考图）：\n${lines.join('\n')}${tail}`;
    }
    if (action === 'rename') {
      const ref = asText(args.ref);
      const name = asText(args.name);
      if (!ref || !name) return { text: '[image_ref 没执行] rename 要同时给 ref（改哪张）和 name（新名字）。', failed: true };
      const item = refs.update(ref, { name });
      if (!item) return { text: `[image_ref 没执行] 参考图库里没有：${ref}`, failed: true };
      return { text: `改好了：${item.name || item.file}${item.folder ? `（文件夹「${item.folder}」）` : ''}` };
    }
    if (action === 'remove') {
      const ref = asText(args.ref) || asText(args.name);
      if (!ref) return { text: '[image_ref 没执行] remove 要给 ref。', failed: true };
      const ok = refs.remove(ref);
      return ok ? { text: `已从参考图库移除：${ref}` } : { text: `[image_ref 没执行] 参考图库里没有：${ref}`, failed: true };
    }
    return { text: `[image_ref 没执行] 不认识的 action：${action || '（空）'}（支持 add / list / rename / remove）。`, failed: true };
  }

  async #list(args) {
    const raw = Number(args.limit);
    const limit = Number.isFinite(raw) ? Math.max(1, Math.min(Math.round(raw), 50)) : 12;
    const gallery = this.#galleryFor();
    const folder = asText(args.folder);
    const items = gallery.list(limit, folder || undefined);
    const folders = gallery.folders().filter((f) => f.name);
    const where = folder ? `文件夹「${folder}」里的` : '最近';
    if (!items.length) return folder ? `文件夹「${folder}」里没有图。` : '作品列表是空的。可以用 image_draw 画第一张。';
    const lines = items.map((it) => {
      const label = it.note || (it.prompt.length > 40 ? `${it.prompt.slice(0, 40)}…` : it.prompt);
      return `- ${it.id} · ${it.createdAt} · ${it.size || '?'} · ${it.folder ? `[${it.folder}] ` : ''}${label}\n  路径：${it.path}`;
    });
    const tail = folders.length ? `\n文件夹：${folders.map((f) => `${f.name}(${f.count})`).join('、')}。传 folder 只看其中一个。` : '';
    return `${where} ${items.length} 张（编号可以给 image_show 或 image_edit）：\n${lines.join('\n')}${tail}`;
  }

  async #show(args) {
    const ref = asText(args.id);
    if (!ref) return { text: '[image_show 没执行] 要给编号或路径。', failed: true };
    const local = this.#localOf(ref);
    if (!local) return { text: `[image_show 没执行] 找不到：${ref}。`, failed: true };
    let bytes = null;
    try {
      bytes = readFileSync(local.path);
    } catch (err) {
      return { text: `[image_show 没执行] 读不了这张图：${msg(err)}`, failed: true };
    }
    const item = local.item;
    if (item) this.#emit({ t: 'focus', id: item.id });
    return this.#outcome({
      verb: '把这张图重新拿出来了。',
      bytes,
      mime: local.mime,
      prompt: item?.prompt ?? '',
      note: item?.note ?? '',
      model: item?.model ?? '',
      size: item?.size ?? '',
      item,
      warning: '',
    });
  }

  #failure(tool, err) {
    const detail = err instanceof ImageApiError ? err.message : msg(err);
    this.#lastError = `${new Date().toISOString()} ${detail}`;
    this.#emit({ t: 'error', message: detail, tool }, true);
    return { text: `[${tool} 失败] ${detail}`, failed: true };
  }

  // -------------------------------------------------------------------------
  // 落盘与回执
  // -------------------------------------------------------------------------

  #saveSafe(payload) {
    try {
      return { item: this.#storeBytes(payload), warning: '' };
    } catch (err) {
      return { item: null, warning: `（存盘失败，图只在这次回执里：${msg(err)}）` };
    }
  }

  #storeBytes(payload) {
    const item = this.#galleryFor().add(payload);
    this.#lastItemAt = item.createdAt;
    this.#emit({ t: 'item', item });
    return item;
  }

  /**
   * 云端那档只认「宽x高」：别名会被换成三档之一，认不出来的干脆不发。
   * 换掉的不吭声（结果就是你要的方向），**没发**的必须在回执里说一句，否则用户会以为尺寸生效了。
   */
  #sizeHint(entry, sizeArg) {
    if (entry?.preset !== 'openai') return '';
    const asked = asText(sizeArg) || asText(entry.size);
    if (!asked || normalizeCloudSize(asked)) return '';
    return `提示：云端这档不认 size「${asked}」，这次没带 size、按它的默认尺寸出图；要指定就写「1024x1536」或「16:9」。`;
  }

  /**
   * 自定义工作流里没接 `{{denoise}}` 时，档位上的 denoise 是白设的——以前这属于静默失效，
   * 用户改完没反应，会以为插件把值锁死在 0.6。这里只说清楚，不失败。
   */
  #denoiseHint(entry, mode) {
    if (entry?.preset !== 'comfyui' || !entry.workflow) return '';
    // 「高级：JSON」里 workflow 可能是一整串 JSON，先按提交时的口径归一。
    const { workflow } = normalizeWorkflow(entry.workflow);
    if (!workflow) return '';
    if (workflowUsesPlaceholder(workflow, 'denoise')) return '';
    if (entry.denoise === undefined || entry.denoise === null) return '';
    const literal = literalDenoise(workflow);
    if (mode === 'draw') {
      const runs = literal === null ? '出图（无参考图）固定按 1 跑' : `出图（无参考图）不读它，工作流写死的是 ${literal}，出图就按这个跑`;
      return `提示：这一档设了 denoise = ${entry.denoise}，但${runs}。改图要调节就把工作流里的 denoise 换成 {{denoise}}。`;
    }
    if (literal !== null && Math.abs(literal - entry.denoise) < 1e-9) return '';
    return `提示：这一档设了 denoise = ${entry.denoise}，但自定义工作流里没有 {{denoise}}，${literal === null ? '这个值没生效' : `实际用的是工作流写死的 ${literal}`}。把工作流里的 denoise 换成 {{denoise}} 才会生效。`;
  }

  /** 工具回执：文本给模型读，blob 交给 Core 进上下文。 */
  #outcome(spec) {
    const bytes = spec.bytes;
    const kb = bytes.length >= 102400 ? String(Math.round(bytes.length / 1024)) : (bytes.length / 1024).toFixed(1);
    const name = spec.item?.file ?? `image-${Date.now().toString(36)}.png`;
    const lines = [spec.verb];
    if (spec.item) lines.push(`文件：${spec.item.path}`);
    lines.push(`参数：${spec.size || '默认尺寸'} · ${spec.model || '默认模型'} · ${kb} KB`);
    if (spec.hint) lines.push(spec.hint);
    if (Array.isArray(spec.attempts) && spec.attempts.length) {
      lines.push(`前几档没成：${spec.attempts.map((it) => `${it.name}（${it.message}）`).join('；')}`);
    }
    if (spec.note) lines.push(`名字：${spec.note}`);
    if (spec.prompt) lines.push(`画面：${spec.prompt}`);
    if (spec.warning) lines.push(spec.warning);
    lines.push(
      '图已进入本次对话，也显示在「图片工坊」页。要发给某人或某个群：'
      + '官方 QQ 扩展（world `qq`）把上面那行 `[blob …]` 句柄交给 `qq_draft` 的 `image`；'
      + '旧版第三方 QQ 扩展（`cortico-world-qq-better-alont1`）用 `qq_send_image` 填文件的绝对路径；'
      + '新版第三方 QQ 扩展（`cortico-world-qq-final`）在正文里写 `[图片:文件名]`，'
      + `这次就是 [图片:${name}]——`
      + '0.6.35 及更早的版本要靠补丁台的「发图认路径」补丁才能写路径，'
      + '0.6.36 起只发编译产物、没有源码可打，需要把 QQ 扩展配置里的图片库目录（`worlds.qqbot.imageDir`）'
      + '指到本扩展的出图目录（设置页「保存目录」那一项）。',
    );
    return {
      text: lines.join('\n'),
      blobs: [{
        bytes,
        mime: spec.mime,
        name,
        fallbackText: `[图片 ${name}｜${spec.size || ''} ${kb}KB]`,
      }],
    };
  }

  /**
   * 作品编号、参考图名字、绝对路径、相对路径都认。
   *
   * 相对路径依次试四站：图片目录 → 参考图库目录 → bot 工作区（workspace，含 blobs）
   * → 当前工作目录（进程 cwd，兜底再试会话媒体目录 data/media）。
   * 桌宠常把回执里的 `log:xxxx.jpg` 整串抄回来，所以先剥掉 `log:` / `[图片:…]` 这类前缀再找。
   */
  #localOf(ref) {
    const raw = this.#cleanRef(ref);
    if (!raw) return null;
    const works = this.#galleryFor().get(raw);
    if (works && existsSync(works.path) && this.#isFile(works.path)) {
      return { path: works.path, mime: works.mime, item: works, from: '作品' };
    }
    const refItem = this.#refsFor().get(raw);
    if (refItem && existsSync(refItem.path) && this.#isFile(refItem.path)) {
      return { path: refItem.path, mime: refItem.mime, item: null, ref: refItem, from: '参考图库' };
    }
    if (isAbsolute(raw)) {
      const hit = this.#fileOfPath(raw);
      return hit ? { ...hit, from: '绝对路径' } : null;
    }
    const stations = [
      ['图片目录', [this.dir()]],
      ['参考图库目录', [this.refsDir()]],
      ['bot 工作区', [join(this.botDir, 'workspace', 'blobs'), join(this.botDir, 'workspace'), this.botDir]],
      ['当前工作目录', [process.cwd(), join(this.dataDir, 'media')]],
    ];
    for (const [from, dirs] of stations) {
      for (const base of dirs) {
        const hit = this.#fileOfPath(resolve(base, raw));
        if (hit) return { ...hit, from };
      }
    }
    return null;
  }

  /** 把桌宠抄回来的引用洗干净：`log:`、`[图片:…]`、引号都剥掉。 */
  #cleanRef(ref) {
    let raw = asText(ref);
    for (let i = 0; i < 3; i += 1) {
      const before = raw;
      raw = raw
        .trim()
        .replace(/^log:\s*/i, '')
        .replace(/^\[图片[:：]([\s\S]*)\]$/, '$1')
        .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
        .trim();
      if (raw === before) break;
    }
    return raw;
  }

  #isFile(path) {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  }

  #fileOfPath(path) {
    if (!this.#isFile(path)) return null;
    const mime = MIME_BY_EXT[extname(path).toLowerCase()] ?? null;
    if (!mime) return null;
    return { path, mime, item: null };
  }

  // -------------------------------------------------------------------------
  // 控制台
  // -------------------------------------------------------------------------

  webUi(language = 'zh') {
    this.language = language === 'en' ? 'en' : 'zh';
    const t = this.#text();
    const env = this.#envState();
    const gallery = this.#galleryFor();
    const refs = this.#refsFor();
    return {
      label: t.label,
      lamps: [{
        label: t.lamp,
        state: env.ok ? 'online' : (env.baseUrl ? 'error' : 'offline'),
        hint: env.detail,
      }],
      badges: [
        { label: t.badgeWorks, value: String(gallery.count), tone: gallery.count ? 'on' : 'off' },
        { label: t.badgeRefs, value: String(refs.count), tone: refs.count ? 'on' : 'off' },
        { label: t.badgeKey, value: env.keySet ? t.keySet : t.keyUnset, tone: env.keySet ? 'on' : 'off' },
      ],
      panels: [
        { id: 'gallery', title: t.panelGalleryTitle, description: t.panelGalleryDesc, getMethods: ['list', 'locate'] },
        { id: 'refs', title: t.panelRefsTitle, description: t.panelRefsDesc, getMethods: ['list'] },
        { id: 'status', title: t.panelStatusTitle, description: t.panelStatusDesc, getMethods: ['state', 'selftest'] },
      ],
      config: [configGroup(this.language)],
      promptDocs: [{
        key: `worlds.${ID}.envPrompt`,
        title: t.promptDocTitle,
        description: t.promptDocDesc,
        path: ENV_PROMPT_FILE,
        role: 'envPrompt',
        vars: [
          { name: 'image.dir', description: t.varDir },
          { name: 'image.refs', description: t.varRefs },
          { name: 'image.ready', description: t.varReady },
        ],
      }],
      invoke: (panel, method, args) => this.invoke(panel, method, args),
      stream: (panel, socket) => this.stream(panel, socket),
    };
  }

  async invoke(panel, method, args = []) {
    const list = Array.isArray(args) ? args : [args];
    if (panel === 'gallery') {
      switch (method) {
        case 'list': return this.#galleryFor().summary(list[0], list[1], list[2]);
        case 'locate': return this.#galleryFor().indexOf(list[0]);
        case 'rescan': return this.#rescanGallery();
        case 'blob': return this.#fileResult(list[0]);
        case 'remove': return this.#remove(list[0]);
        case 'clear': return this.#clearAll();
        case 'openFolder': return this.#openFolder();
        case 'selftest': return this.#selfTest();
        default: throw new Error(`未知面板方法：gallery.${method}`);
      }
    }
    if (panel === 'refs') {
      switch (method) {
        case 'list': return this.#refsFor().summary(list[0], 0, list[1]);
        case 'rescan': return this.#rescanRefs();
        case 'blob': return this.#fileResult(list[0], this.#refsFor());
        case 'add': return this.#refAdd(list[0], list[1]);
        case 'rename': return this.#refRename(list[0], list[1]);
        case 'remove': return this.#refRemove(list[0]);
        case 'openFolder': return this.#openFolder(this.refsDir());
        default: throw new Error(`未知面板方法：refs.${method}`);
      }
    }
    if (panel === 'status') {
      switch (method) {
        case 'state': return this.#state();
        case 'probe': return await this.#probeChain();
        case 'setKey': return this.#setKey(list[0]);
        case 'clearKey': return this.#setKey('');
        // 面板「自检」按钮发的是 status.selftest（旧版挂在 gallery 上），两处都认。
        case 'selftest': return this.#selfTest();
        default: throw new Error(`未知面板方法：status.${method}`);
      }
    }
    throw new Error(`未知面板：${panel}`);
  }

  #state() {
    const env = this.#envState();
    const gallery = this.#galleryFor();
    return {
      language: this.language,
      node: process.version,
      platform: process.platform,
      dir: this.dir(),
      refsDir: this.refsDir(),
      indexFile: gallery.indexFile,
      keep: gallery.keep,
      count: gallery.count,
      refsCount: this.#refsFor().count,
      totalBytes: gallery.totalBytes,
      busy: this.#busy > 0,
      lastError: this.#lastError,
      lastItemAt: this.#lastItemAt,
      baseUrl: env.baseUrl,
      model: env.model,
      size: this.#str('size'),
      quality: this.#str('quality'),
      format: this.#str('format'),
      timeoutMs: this.#num('timeoutMs', 10000, 900000),
      keyName: env.name,
      keySet: env.keySet,
      keyFrom: env.keyFrom,
      detail: env.detail,
      models: this.#raw('models'),
      chain: env.chain,
      chainError: env.chainError,
    };
  }

  /**
   * 逐个探活：ComfyUI 看 `/system_stats`（顺带核对 ckpt 在不在），
   * OpenAI 兼容看 `/models`（有的端点没这条路由，当作不判定）。
   * 「状态」页的「测试模型链」用它；只返回结果，不改配置。
   */
  async #probeChain() {
    const { entries, error } = this.#chain();
    const at = new Date().toISOString();
    if (error) return { at, error, items: [] };
    // 探活是给人在面板上点的，宁可「说不清」也不能把 RPC 拖到超时：
    // 每档最多 6 秒、几档并行，最慢一次也就 6 秒出结果。
    const cap = (ms) => Math.max(1000, Math.min(Number(ms) > 0 ? Number(ms) : 6000, 6000));
    const items = await Promise.all(
      entries.map(async (entry) => {
        const name = entryLabel(entry);
        const preset = entry.preset;
        try {
          const state = this.#entryState(entry);
          if (!state.ok) return { name, preset, ok: false, detail: state.reason };
          if (preset === 'comfyui') {
            const probe = await probeComfy(entry.baseUrl, { timeoutMs: cap(entry.timeoutMs) });
            if (!probe.ok) return { name, preset, ok: false, detail: probe.error };
            const where = probe.gpu ? `（${probe.gpu}）` : '';
            // 自定义工作流里的文件名都写在模板里，这里只确认服务在线。
            if (entry.workflow) return { name, preset, ok: true, detail: `在线${where} · 自定义工作流` };
            const files = await listModels(entry.baseUrl, { timeoutMs: cap(entry.timeoutMs) });
            // 拿不到清单（老版本 / 路由没有）就只报在线，不硬说文件不在。
            if (entry.unet) {
              const miss = [];
              const check = (list, value, hint) => {
                if (!value || !list.length || list.includes(value)) return;
                miss.push(`${hint}：${value}`);
              };
              check(files.unets, entry.unet, '没有这个 UNet');
              check(files.textEncoders, entry.textEncoder, '没有这个文本编码器');
              check(files.vaes, entry.vaeName, '没有这个 VAE');
              const label = `${entry.unet} + ${entry.textEncoder || '?'} + ${entry.vaeName || '?'}`;
              return {
                name,
                preset,
                ok: miss.length === 0,
                detail: miss.length
                  ? `在线，但${miss.join('、')}（那边有 ${files.unets.length} 个 UNet / ${files.textEncoders.length} 个文本编码器 / ${files.vaes.length} 个 VAE）`
                  : `在线${where} · ${label}${files.unets.length ? '' : '（没拿到模型清单，未核对）'}`,
              };
            }
            const ckpts = files.checkpoints;
            const has = !ckpts.length || ckpts.includes(entry.ckpt);
            return {
              name,
              preset,
              ok: has,
              detail: has
                ? `在线${where} · ${entry.ckpt || '没写 ckpt'}`
                : `在线，但没有这个 ckpt：${entry.ckpt}（那边装了 ${ckpts.length} 个）`,
            };
          }
          const key = this.#entryKey(entry);
          const target = `${String(entry.baseUrl ?? '').replace(/[/\s]+$/, '')}/models`;
          const res = await fetch(target, {
            headers: key ? { Authorization: `Bearer ${key}` } : {},
            signal: AbortSignal.timeout(cap(entry.timeoutMs)),
          });
          return {
            name,
            preset,
            ok: res.ok || res.status === 404,
            detail: res.ok
              ? `在线 · ${entry.model}`
              : res.status === 404
                ? `端点没有 /models，跳过检查 · ${entry.model}`
                : `返回 ${res.status} · ${entry.model}`,
          };
        } catch (err) {
          return { name, preset, ok: false, detail: `连不上：${msg(err)}` };
        }
      }),
    );
    return { at, error: '', items };
  }

  #setKey(value) {
    const name = this.#str('apiKeySecret');
    const next = typeof value === 'string' ? value.trim() : '';
    try {
      this.storeSecret(name, next);
    } catch (err) {
      throw new Error(`写不进 .env：${msg(err)}`);
    }
    return { ...this.#state(), keyName: name, keySet: Boolean(next), saved: true };
  }

  #fileResult(ref, gallery = this.#galleryFor()) {
    const item = gallery.get(ref);
    if (!item) throw new Error('找不到这张图');
    let stat = null;
    try {
      stat = statSync(item.path);
    } catch {
      throw new Error('图片文件不在了');
    }
    const sha256 = createHash('sha256').update(readFileSync(item.path)).digest('hex');
    return { $file: { mime: item.mime, path: item.path, bytes: stat.size, sha256 } };
  }

  #refAdd(path, meta = {}) {
    // 拖放上传：Electron 44 的渲染进程给不了文件的绝对路径，面板只能把字节
    // （base64 放在 data 字段）发过来，这里直接写进参考图库。
    if (path && typeof path === 'object' && !Buffer.isBuffer(path)) {
      const data = asText(path.data);
      if (!data) throw new Error('没收到图片数据');
      const buf = Buffer.from(data, 'base64');
      if (!buf.length) throw new Error('图片数据是空的');
      if (buf.length > 40 * 1024 * 1024) throw new Error('图片太大（超过 40 MB）');
      const refs = this.#refsFor();
      let item = refs.importBytes(buf, {
        name: asText(path.name) || 'drag.png',
        folder: asText(meta?.folder) || asText(path.folder),
        origin: 'api',
        addedBy: 'user',
        source: asText(meta?.source) || '用户拖放',
      });
      const wanted = asText(meta?.name);
      if (wanted) item = refs.update(item.id, { name: wanted }) || item;
      const renamed = this.#pushRefAdded(item);
      return { ok: true, item, renamed, ...this.#refCounts() };
    }
    const raw = asText(path);
    if (!raw) throw new Error('要给一张图的路径');
    const hit = this.#localOf(raw);
    if (!hit) throw new Error(`找不到这张图：${raw}`);
    const item = this.#refsFor().importFile(hit.path, {
      name: asText(meta?.name),
      folder: asText(meta?.folder),
      origin: 'api',
      addedBy: 'user',
      source: asText(meta?.source) || hit.from || '用户导入',
    });
    const renamed = this.#pushRefAdded(item);
    return { ok: true, item, renamed, ...this.#refCounts() };
  }

  #refRename(ref, name) {
    const item = this.#refsFor().update(asText(ref), { name: asText(name) });
    if (!item) throw new Error(`参考图库里没有：${asText(ref)}`);
    return { ok: true, item, ...this.#refCounts() };
  }

  #refRemove(ref) {
    const ok = this.#refsFor().remove(asText(ref));
    return { ok, ...this.#refCounts() };
  }

  #refCounts() {
    const refs = this.#refsFor();
    return { count: refs.count, totalBytes: refs.totalBytes };
  }

  /**
   * 面板「刷新」：磁盘上新建的文件夹立刻出现在筛选条里。
   *
   * `folders()` 本来就会读一遍目录，所以空文件夹也能列出来；`galleryScan` 开着时再顺手
   * `sync()` 把新落进磁盘的图片收进索引（关着就只同步文件夹，不主动收图）。
   */
  #rescanGallery() {
    const gallery = this.#galleryFor();
    const synced = gallery.sync();
    return { ok: true, synced, ...this.#counts(), folders: gallery.folders() };
  }

  #rescanRefs() {
    const refs = this.#refsFor();
    const synced = refs.sync();
    return { ok: true, synced, ...this.#refCounts(), folders: refs.folders() };
  }

  /**
   * 「新参考图交给桌宠起名」：给桌宠推一条短事件，让它自己 image_ref list/rename。
   *
   * 攒 1.2 秒合并连点，30 秒内最多叫醒一次；宿主不支持 pushEvent 时安静跳过
   * （用户仍然可以在面板里自己改名）。
   */
  #pushRefAdded(item) {
    if (!this.#bool('refsPetRename')) return false;
    const host = this.#host;
    if (!host || typeof host.pushEvent !== 'function') return false;
    const wake = this.#refWake ?? (this.#refWake = { at: 0, ids: [], timer: null });
    wake.ids.push({ id: item.id, name: item.name || item.file, path: item.path, folder: item.folder || '' });
    if (wake.timer) return true;
    const fire = () => {
      wake.timer = null;
      const batch = wake.ids.splice(0);
      if (!batch.length) return;
      wake.at = Date.now();
      const names = batch.map((it) => it.name).join('、');
      const text = `用户刚往参考图库加了 ${batch.length} 张图：${names}。给它们起个短名字（中文或英文都行，要能当文件名），` +
        `起好后用 image_ref rename 写回去（先 image_ref list 看现有名字，别重复）；也可以顺手整理到文件夹里。`;
      Promise.resolve()
        .then(() => host.pushEvent({
          type: 'image.refadded',
          source: ID,
          senderKey: `image.refadded:${Date.now().toString(36)}`,
          ts: new Date().toISOString(),
          text,
          meta: { items: batch },
        }, { trigger: 'flush' }))
        .catch(() => null);
    };
    const wait = Math.max(1_200, 30_000 - (Date.now() - wake.at));
    wake.timer = setTimeout(fire, wait);
    if (typeof wake.timer?.unref === 'function') wake.timer.unref();
    return true;
  }

  #remove(ref) {
    const id = asText(ref);
    const ok = this.#galleryFor().remove(id);
    if (ok) this.#emit({ t: 'removed', id });
    return { ok, ...this.#counts() };
  }

  #clearAll() {
    const removed = this.#galleryFor().clear();
    this.#emit({ t: 'cleared' });
    return { ok: true, removed, ...this.#counts() };
  }

  #counts() {
    const gallery = this.#galleryFor();
    return { count: gallery.count, totalBytes: gallery.totalBytes };
  }

  /** 离线自检：不联网也能验证落盘、索引、$file 取图与页面显示。 */
  #selfTest() {
    const bytes = samplePng(768, 480);
    const item = this.#storeBytes({
      bytes,
      mime: 'image/png',
      prompt: '离线自检样图：没有调用任何图片接口。',
      note: '自检样图',
      model: 'self-test',
      size: '768x480',
      source: 'selftest',
    });
    return { ok: true, item, ...this.#counts() };
  }

  #openFolder(dir = this.dir()) {
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      /* 打不开就算了，返回给面板看。 */
    }
    if (process.platform !== 'win32') return { ok: false, dir, detail: '只会在 Windows 上打开资源管理器' };
    try {
      spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, dir };
    } catch (err) {
      return { ok: false, dir, detail: msg(err) };
    }
  }

  stream(panel, socket) {
    if (panel !== 'gallery') {
      try {
        socket.close(`未知面板：${panel}`);
      } catch {
        /* ignore */
      }
      return;
    }
    const peer = {
      send: (frame) => {
        try {
          if (socket.open) socket.send(JSON.stringify(frame));
        } catch {
          /* 连接断了就算了，面板会自己重连。 */
        }
      },
    };
    this.#streams.add(peer);
    try {
      socket.onClose(() => this.#streams.delete(peer));
      socket.onMessage(() => { /* 面板只用 HTTP 请求，回帧不处理。 */ });
    } catch {
      /* 宿主实现不支持回调也不影响单向推送。 */
    }
    peer.send({ t: 'ready', dir: this.dir(), count: this.#galleryFor().count });
  }

  #emit(frame, force = false) {
    if (!force && !this.#bool('pushToConsole')) return;
    for (const peer of this.#streams) peer.send(frame);
  }

  // -------------------------------------------------------------------------
  // 生命周期
  // -------------------------------------------------------------------------

  async start(host) {
    this.#host = host;
    try {
      this.#galleryFor().ensure();
    } catch (err) {
      this.#host?.log?.warn?.('图片工坊：数据目录建不出来', { err: msg(err) });
    }
    try {
      this.#refsFor().ensure();
    } catch (err) {
      this.#host?.log?.warn?.('图片工坊：参考图库目录建不出来', { err: msg(err) });
    }
    this.#host?.log?.info?.('图片工坊已就绪', {
      dir: this.dir(),
      refs: this.refsDir(),
      model: this.#str('model'),
      key: this.apiKey() ? '已配置' : '未配置',
    });
  }

  async stop() {
    this.#streams.clear();
    if (this.#refWake?.timer) clearTimeout(this.#refWake.timer);
    this.#refWake = null;
    this.#host = null;
  }
}
