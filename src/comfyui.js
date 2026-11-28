/**
 * ComfyUI 客户端：把「画一张图」变成一次 `/prompt` 提交 + 轮询 `/history` + `/view` 取图。
 *
 * **模型文件留在 ComfyUI 那侧**：checkpoint（`models/checkpoints/`）与 LoRA
 * （`models/loras/`）在这里只写名字，插件不读、也不该读权重——SD / Flux 的权重是
 * 绑架构的整套张量，必须在 ComfyUI 自己的 Python 进程里加载。
 *
 * 只用 Node 22 自带的 fetch / FormData / Blob，不装任何依赖。
 */
import { randomUUID } from 'node:crypto';
import { ImageApiError, sniffMime } from './api.js';

/** ComfyUI 侧的失败。`status` 沿用 HTTP 语义：0 = 连不上 / 超时。 */
export class ComfyError extends ImageApiError {
  constructor(message, opts = {}) {
    super(message, opts);
    this.name = 'ComfyError';
    this.promptId = String(opts.promptId ?? '');
    this.json = opts.json ?? null;
  }
}

const DEFAULT_NEGATIVE = 'lowres, blurry, jpeg artifacts, watermark, text, extra fingers, deformed';

function base(url) {
  const trimmed = String(url ?? '').trim().replace(/[/\s]+$/, '');
  if (!trimmed) throw new ComfyError('没有配置 ComfyUI 地址（例如 http://127.0.0.1:8188）');
  return trimmed;
}

function at(baseUrl, path) {
  return `${base(baseUrl)}/${String(path).replace(/^\/+/, '')}`;
}

function snippet(value, max = 300) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

/**
 * 一次 JSON 往返。ComfyUI 慢的时候（加载大模型）自己会先挂一会儿，
 * 所以这里的超时只管「这一跳」，整张图的预算由 waitForImages 管。
 */
async function requestJson(target, { method = 'GET', body, timeoutMs = 30000, what = 'ComfyUI' } = {}) {
  let res;
  try {
    res = await fetch(target, {
      method,
      ...(body === undefined ? {} : { body, headers: { 'Content-Type': 'application/json' } }),
      signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
    });
  } catch (err) {
    const detail = err?.name === 'TimeoutError' ? '等太久没响应' : (err?.cause?.message ?? err?.message ?? err);
    throw new ComfyError(`${what}连不上：${snippet(detail, 200)}`, { status: 0 });
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const errObj = json?.error;
    const firstNode = json?.node_errors && typeof json.node_errors === 'object'
      ? json.node_errors[Object.keys(json.node_errors)[0]]
      : null;
    const nodeMsg = firstNode?.errors?.[0]?.message ?? firstNode?.errors?.[0]?.details;
    const raw = (errObj && typeof errObj === 'object' ? (errObj.message ?? errObj.type) : errObj) ?? nodeMsg ?? text;
    const extra = nodeMsg && nodeMsg !== raw ? `（${snippet(nodeMsg, 160)}）` : '';
    throw new ComfyError(`${what}返回 ${res.status}：${snippet(raw, 300)}${extra}`, {
      status: res.status,
      body: snippet(text, 800),
      json,
    });
  }
  if (!json && text.trim()) throw new ComfyError(`${what}没有返回 JSON：${snippet(text, 300)}`, { status: res.status });
  return json;
}

// ---------------------------------------------------------------------------
// 尺寸 / LoRA / 工作流
// ---------------------------------------------------------------------------

const SIZE_MIN = 64;
const SIZE_MAX = 4096;
const SIZE_STEP = 16;

/** 校验单次覆盖，绝不把非法值悄悄修正为默认值。 */
export function validateOverrides(args = {}, { strictSize = true } = {}) {
  const out = {};
  for (const key of ['steps', 'cfg', 'seed', 'negative', 'denoise', 'size']) {
    if (args[key] === undefined) continue;
    const value = args[key];
    if (key === 'negative') {
      if (typeof value !== 'string') throw new ComfyError('negative 必须是字符串', { status: 400 });
    } else if (key === 'size') {
      if (typeof value !== 'string' || (strictSize && !parseSize(value) && !['auto', 'default', ''].includes(value.trim().toLowerCase()))) throw new ComfyError('size 无效：请填写尺寸或比例', { status: 400 });
      if (!value.trim()) continue;
    } else {
      const bounds = { steps: [1, 150], cfg: [0, 30], seed: [0, Number.MAX_SAFE_INTEGER], denoise: [0, 1] }[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < bounds[0] || value > bounds[1]
        || (['steps', 'seed'].includes(key) && !Number.isSafeInteger(value))) {
        throw new ComfyError(`${key} 必须是 ${bounds[0]}–${bounds[1]} 的${['steps', 'seed'].includes(key) ? '整数' : '数字'}`, { status: 400 });
      }
    }
    out[key] = value;
  }
  return out;
}

/**
 * 连通到 SaveImage / PreviewImage 的占位符集合：这才是这次真的会被替换的东西。
 * 只承认上游节点 inputs——元数据和孤立节点不会执行。
 * @returns {Set<string>}
 */
export function reachablePlaceholders(workflow) {
  const used = new Set();
  if (!workflow || typeof workflow !== 'object') return used;
  const pending = Object.entries(workflow).filter(([, node]) => ['SaveImage', 'PreviewImage'].includes(node?.class_type)).map(([id]) => id);
  const visited = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (visited.has(id) || !workflow[id]) continue;
    visited.add(id);
    const inputs = workflow[id].inputs ?? {};
    scanPlaceholders(inputs, used);
    const follow = (value) => {
      if (Array.isArray(value)) {
        if (value.length === 2 && typeof value[0] === 'string' && Number.isInteger(value[1]) && workflow[value[0]]) pending.push(value[0]);
        else value.forEach(follow);
      } else if (value && typeof value === 'object') Object.values(value).forEach(follow);
    };
    follow(inputs);
  }
  return used;
}

/**
 * 工作流里有没有真的吃到某个占位符。面板和回执的软提醒用：
 * 缺占位符不失败（用户可能就是想用工作流里写死的值），但要说出来。
 */
export function workflowUsesPlaceholder(workflow, name) {
  return reachablePlaceholders(workflow).has(name);
}

/** KSampler 这类节点里写死的 denoise（提醒文案里报个准数）。 */
export function literalDenoise(workflow) {
  if (!workflow || typeof workflow !== 'object') return null;
  for (const node of Object.values(workflow)) {
    const value = node?.inputs?.denoise;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

function requireWorkflowOverrides(workflow, overrides = {}) {
  const used = reachablePlaceholders(workflow);
  for (const key of Object.keys(overrides)) {
    const ok = key === 'size' ? used.has('size') || (used.has('width') && used.has('height')) : used.has(key);
    if (!ok) throw new ComfyError(`自定义工作流缺少 ${key} 对应占位符，不能应用本次参数${key === 'size' ? '（需 {{size}} 或同时有 {{width}} 和 {{height}}）' : `（需 {{${key}}}）`}`, { status: 400 });
  }
}

/** 把任意数字掰成 16 的倍数（DiT 的 patch 是 2、latent 是 8，16 两者都够用）。 */
function snapDim(value, step = SIZE_STEP) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(SIZE_MIN, Math.min(SIZE_MAX, Math.round(n / step) * step));
}

/** 常见比例直接给一套对齐好的尺寸（面积都在 1024×1024 上下，SDXL 的常用桶）。 */
const RATIO_SIZES = {
  '1:1': { width: 1024, height: 1024 },
  '4:3': { width: 1152, height: 864 },
  '3:4': { width: 864, height: 1152 },
  '3:2': { width: 1216, height: 832 },
  '2:3': { width: 832, height: 1216 },
  '16:9': { width: 1344, height: 768 },
  '9:16': { width: 768, height: 1344 },
  '21:9': { width: 1536, height: 656 },
  '9:21': { width: 656, height: 1536 },
};

const SIZE_ALIASES = {
  square: '1:1', '方图': '1:1', '正方形': '1:1', '1x1': '1:1',
  landscape: '4:3', '横图': '4:3', '横屏': '4:3', '4x3': '4:3',
  portrait: '3:4', '竖图': '3:4', '竖屏': '3:4', '3x4': '3:4',
  wide: '16:9', '宽屏': '16:9', tall: '9:16', '长图': '9:16',
};

/**
 * 认尺寸的写法：`1024x1536`、`4:3`、`16:9`、`square`/`portrait`/`横图`…
 * `auto`、`default`、空串、认不出的词 → `null`（调用方走默认值）。
 * @returns {{width: number, height: number} | null}
 */
export function parseSize(size) {
  const raw = String(size ?? '').trim().toLowerCase();
  if (!raw) return null;
  const wh = /^(\d{2,5})\s*[x×*]\s*(\d{2,5})$/.exec(raw);
  if (wh) {
    // 用户写死的尺寸只按 latent 的要求对齐到 8，不动他写的整数（800x600 就还是 600）。
    const width = snapDim(wh[1], 8);
    const height = snapDim(wh[2], 8);
    return width && height ? { width, height } : null;
  }
  const ratio = SIZE_ALIASES[raw] ?? (/^\d{1,3}\s*[:：/]\s*\d{1,3}$/.test(raw) ? raw.replace(/[：/]/, ':') : '');
  if (!ratio) return null;
  const preset = RATIO_SIZES[ratio];
  if (preset) return { ...preset };
  // 不常见的比例：按 1024×1024 的面积反推，再对齐到 16。
  const [a, b] = ratio.split(':').map(Number);
  if (!(a > 0 && b > 0)) return null;
  const width = Math.sqrt((1024 * 1024 * a) / b);
  return { width: snapDim(width), height: snapDim(width * (b / a)) };
}

/** `1024x1536` / `16:9` → `{ width, height }`；`auto`、空、写错都退回 `fallback` 的方图。 */
export function sizeToWH(size, fallback = 1024) {
  return parseSize(size) ?? { width: snapDim(fallback), height: snapDim(fallback) };
}

/**
 * 从图片字节里读宽高（PNG / JPEG / WebP / GIF），读不出来返回 `null`。
 * 图生图要靠它按参考图的比例出图，不然一律 1024×1024 会把图拉变形。
 */
export function imageSize(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24) return null;
  // PNG：开头就是 IHDR
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  // GIF
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  // WebP：三种扩展块各有一套字节布局
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    const kind = bytes.toString('latin1', 12, 16);
    if (kind === 'VP8X' && bytes.length >= 30) {
      return {
        width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)),
        height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)),
      };
    }
    if (kind === 'VP8L' && bytes.length >= 25) {
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      return {
        width: 1 + (((b1 & 0x3f) << 8) | bytes[21]),
        height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
      };
    }
    if (kind === 'VP8 ' && bytes.length >= 30) {
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    }
  }
  // JPEG：逐段走到 SOFn
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = bytes.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

/** 按比例缩到 `maxSide` 以内；要缩就对齐到 16，本来就够小就保持原样（只按 latent 对齐 8）。 */
export function fitSize({ width, height }, maxSide = 1536) {
  const w = Math.max(1, Number(width) || 0);
  const h = Math.max(1, Number(height) || 0);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const step = scale < 1 ? SIZE_STEP : 8;
  return { width: snapDim(w * scale, step), height: snapDim(h * scale, step) };
}

/**
 * 图生图尺寸：给了能认的尺寸（`1024x1024`、`4:3`…）就用它；没给、或写的是 `auto`，
 * 就按参考图比例缩到 1536 以内——别一律拉成方图。
 */
export function imageToSize(bytes, size) {
  const explicit = parseSize(size);
  if (explicit) return `${explicit.width}x${explicit.height}`;
  const dim = imageSize(bytes);
  if (!dim) return size;
  const fit = fitSize(dim);
  return `${fit.width}x${fit.height}`;
}

/**
 * LoRA 写法：`"add_detail"`、`"add_detail:0.6"`，或 `{ name, strength, clipStrength }`。
 * 文件名要带扩展名（ComfyUI 的 `lora_name` 就是 `models/loras/` 里的相对文件名）。
 */
export function parseLoras(input) {
  const list = Array.isArray(input) ? input : (input ? [input] : []);
  const out = [];
  for (const raw of list) {
    if (!raw) continue;
    if (typeof raw === 'object') {
      const name = String(raw.name ?? raw.lora ?? '').trim();
      if (!name) continue;
      const strength = Number(raw.strength ?? raw.weight ?? 1);
      const clipStrength = Number(raw.clipStrength ?? raw.clip_strength ?? strength);
      out.push({ name, strength: finite(strength, 1), clipStrength: finite(clipStrength, 1) });
      continue;
    }
    const text = String(raw).trim();
    if (!text) continue;
    const idx = text.lastIndexOf(':');
    const maybeWeight = idx > 0 ? Number(text.slice(idx + 1)) : NaN;
    if (idx > 0 && Number.isFinite(maybeWeight)) {
      out.push({ name: text.slice(0, idx).trim(), strength: maybeWeight, clipStrength: maybeWeight });
    } else {
      out.push({ name: text, strength: 1, clipStrength: 1 });
    }
  }
  return out.filter((x) => x.name);
}

function finite(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

/** 把 LoRA 串成 `LoraLoader` 节点链，返回新的 model / clip 引用。 */
function loraNodes(loras, modelRef, clipRef, startId = 20) {
  const nodes = {};
  let model = modelRef;
  let clip = clipRef;
  loras.forEach((lora, i) => {
    const id = String(startId + i);
    nodes[id] = {
      class_type: 'LoraLoader',
      inputs: {
        model,
        clip,
        lora_name: lora.name,
        strength_model: lora.strength,
        strength_clip: lora.clipStrength,
      },
    };
    model = [id, 0];
    clip = [id, 1];
  });
  return { nodes, model, clip };
}

/** 文生图工作流（ComfyUI 的 API 格式，节点 id 与 ComfyUI 默认模板一致，便于对照）。 */
export function txt2ImgWorkflow(opts = {}) {
  const { width, height } = sizeToWH(opts.size);
  const loras = parseLoras(opts.loras);
  const chain = loraNodes(loras, ['4', 0], ['4', 1]);
  return {
    4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: String(opts.ckpt ?? '') } },
    ...chain.nodes,
    6: { class_type: 'CLIPTextEncode', inputs: { text: String(opts.prompt ?? ''), clip: chain.clip } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: String(opts.negative ?? DEFAULT_NEGATIVE), clip: chain.clip } },
    5: { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    3: {
      class_type: 'KSampler',
      inputs: {
        seed: Math.max(0, Math.floor(finite(Number(opts.seed), Math.random() * 2 ** 31))),
        steps: Math.max(1, Math.min(150, Math.round(finite(Number(opts.steps), 25)))),
        cfg: Math.max(0, Math.min(30, finite(Number(opts.cfg), 7))),
        sampler_name: String(opts.sampler ?? 'euler'),
        scheduler: String(opts.scheduler ?? 'normal'),
        denoise: opts.denoise ?? 1,
        model: chain.model,
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
    8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: String(opts.prefix ?? 'coopanion'), images: ['8', 0] } },
  };
}

/** 图生图 / 改图工作流：`LoadImage` 读上传进 input/ 的那张，`denoise` 决定改得多狠。 */
export function img2ImgWorkflow(opts = {}) {
  const { width, height } = sizeToWH(opts.size);
  const loras = parseLoras(opts.loras);
  const chain = loraNodes(loras, ['4', 0], ['4', 1]);
  const workflow = {
    4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: String(opts.ckpt ?? '') } },
    ...chain.nodes,
    10: { class_type: 'LoadImage', inputs: { image: String(opts.image ?? '') } },
    11: {
      class_type: 'ImageScale',
      inputs: {
        image: ['10', 0],
        upscale_method: 'lanczos',
        width,
        height,
        crop: 'disabled',
      },
    },
    12: { class_type: 'VAEEncode', inputs: { pixels: ['11', 0], vae: ['4', 2] } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: String(opts.prompt ?? ''), clip: chain.clip } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: String(opts.negative ?? DEFAULT_NEGATIVE), clip: chain.clip } },
    3: {
      class_type: 'KSampler',
      inputs: {
        seed: Math.max(0, Math.floor(finite(Number(opts.seed), Math.random() * 2 ** 31))),
        steps: Math.max(1, Math.min(150, Math.round(finite(Number(opts.steps), 25)))),
        cfg: Math.max(0, Math.min(30, finite(Number(opts.cfg), 7))),
        sampler_name: String(opts.sampler ?? 'euler'),
        scheduler: String(opts.scheduler ?? 'normal'),
        denoise: Math.max(0, Math.min(1, finite(Number(opts.denoise), 0.6))),
        model: chain.model,
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['12', 0],
      },
    },
    8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: String(opts.prefix ?? 'coopanion'), images: ['8', 0] } },
  };
  return workflow;
}

/**
 * 裸 UNet 三件套（Anima、Flux 这类不是 all-in-one 的模型）的文生图工作流。
 *
 * 节点照 ComfyUI 官方模板摆：`UNETLoader` + `CLIPLoader` + `VAELoader`，
 * LoRA 用 `LoraLoaderModelOnly`（Anima 的 LoRA 只改 UNet，没有 CLIP 那一半）。
 */
export function unetTxt2ImgWorkflow(opts = {}) {
  const { width, height } = sizeToWH(opts.size);
  return unetGraph(opts, { width, height, image: '' });
}

/** 裸 UNet 的图生图：先把参考图 `LoadImage` → 缩放 → `VAEEncode`，再按 denoise 重画。 */
export function unetImg2ImgWorkflow(opts = {}) {
  const { width, height } = sizeToWH(opts.size);
  return unetGraph(opts, { width, height, image: String(opts.image ?? '') });
}

function unetGraph(opts, { width, height, image }) {
  const loras = parseLoras(opts.loras);
  const nodes = {
    1: {
      class_type: 'UNETLoader',
      inputs: { unet_name: String(opts.unet ?? ''), weight_dtype: String(opts.weightDtype ?? 'default') },
    },
    2: {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: String(opts.textEncoder ?? ''),
        type: String(opts.textEncoderType ?? 'stable_diffusion'),
        device: 'default',
      },
    },
    3: { class_type: 'VAELoader', inputs: { vae_name: String(opts.vaeName ?? '') } },
  };

  let model = ['1', 0];
  loras.forEach((lora, i) => {
    const id = String(20 + i);
    nodes[id] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model, lora_name: lora.name, strength_model: lora.strength },
    };
    model = [id, 0];
  });

  nodes[5] = { class_type: 'CLIPTextEncode', inputs: { text: String(opts.prompt ?? ''), clip: ['2', 0] } };
  nodes[6] = { class_type: 'CLIPTextEncode', inputs: { text: String(opts.negative ?? DEFAULT_NEGATIVE), clip: ['2', 0] } };

  let latent;
  if (image) {
    nodes[10] = { class_type: 'LoadImage', inputs: { image } };
    nodes[11] = {
      class_type: 'ImageScale',
      inputs: { image: ['10', 0], upscale_method: 'lanczos', width, height, crop: 'disabled' },
    };
    nodes[12] = { class_type: 'VAEEncode', inputs: { pixels: ['11', 0], vae: ['3', 0] } };
    latent = ['12', 0];
  } else {
    nodes[7] = { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } };
    latent = ['7', 0];
  }

  nodes[8] = {
    class_type: 'KSampler',
    inputs: {
      seed: Math.max(0, Math.floor(finite(Number(opts.seed), Math.random() * 2 ** 31))),
      steps: Math.max(1, Math.min(150, Math.round(finite(Number(opts.steps), 30)))),
      cfg: Math.max(0, Math.min(30, finite(Number(opts.cfg), 4))),
      sampler_name: String(opts.sampler ?? 'euler'),
      scheduler: String(opts.scheduler ?? 'simple'),
      denoise: image ? Math.max(0, Math.min(1, finite(Number(opts.denoise), 0.6))) : (opts.denoise ?? 1),
      model,
      positive: ['5', 0],
      negative: ['6', 0],
      latent_image: latent,
    },
  };
  nodes[9] = { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } };
  nodes[13] = { class_type: 'SaveImage', inputs: { filename_prefix: String(opts.prefix ?? 'coopanion'), images: ['9', 0] } };
  return nodes;
}

/**
 * 自定义工作流模板的占位符替换：`"{{prompt}}"` 整串等于占位符时直接换成对应**类型**的值，
 * 其余字符串里做文本插值；认不出的占位符原样留着（方便人肉排查）。
 */
export function applyVars(node, vars) {
  if (typeof node === 'string') {
    const exact = /^\{\{\s*([\w.-]+)\s*\}\}$/.exec(node);
    if (exact && Object.prototype.hasOwnProperty.call(vars, exact[1])) return vars[exact[1]];
    return node.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (all, key) => (Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : all));
  }
  if (Array.isArray(node)) return node.map((item) => applyVars(item, vars));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [key, value] of Object.entries(node)) out[key] = applyVars(value, vars);
    return out;
  }
  return node;
}

/** 自定义模板能用的占位符（写进自描述/文档，也在这里当唯一口径）。 */
export const WORKFLOW_VARS = [
  'prompt', 'negative', 'ckpt', 'unet', 'textEncoder', 'textEncoderType', 'vaeName',
  'width', 'height', 'size', 'steps', 'cfg',
  'sampler', 'scheduler', 'seed', 'denoise', 'image', 'image1', 'image2', 'image3', 'image4',
  'images', 'loras', 'prefix', 'filename', 'note',
  // `hasImage` 是真布尔（不是 "false" 字符串），`mode` 是 txt2img / img2img，方便一份工作流里分流。
  'hasImage', 'mode',
];

/** 常见拼错/别名的占位符 → 正确的那个，用来在提示里直接点出来。 */
const VAR_ALIASES = {
  negativePrompt: 'negative', negative_prompt: 'negative', positive: 'prompt', promptText: 'prompt',
  step: 'steps', steps_count: 'steps', cfgScale: 'cfg', cfg_scale: 'cfg',
  ckptName: 'ckpt', checkpoint: 'ckpt', unetName: 'unet', vae: 'vaeName', vaeFile: 'vaeName',
  clip: 'textEncoder', clipName: 'textEncoder', lora: 'loras', loraString: 'loras',
  img: 'image', photo: 'image', picture: 'image', seedValue: 'seed', noise: 'denoise',
};

/** 把模板里出现的 `{{…}}` 全扫出来（字符串里做插值，别的地方原样）。 */
function scanPlaceholders(node, found = new Set()) {
  if (typeof node === 'string') {
    for (const hit of node.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) found.add(hit[1]);
  } else if (Array.isArray(node)) {
    for (const item of node) scanPlaceholders(item, found);
  } else if (node && typeof node === 'object') {
    for (const value of Object.values(node)) scanPlaceholders(value, found);
  }
  return found;
}

/**
 * 把用户从 ComfyUI「Save (API Format)」里粘出来的工作流整成能直接提交的节点表。
 *
 * 认三种写法：纯节点表 `{"3": {"class_type": …, "inputs": …}}`、`/prompt` 的请求体
 * `{"prompt": {…}, "client_id": …}`（自动剥掉外壳）、以及……不认 UI 格式（带 `nodes`/`links`），
 * 那份要拿去 ComfyUI 里另存 API 格式，所以直接给出人话。
 *
 * 永远返回 `{ workflow, error, warnings }`，不抛：面板要能当场把错处说清楚。
 */
export function normalizeWorkflow(raw) {
  const empty = (error) => ({ workflow: null, error, warnings: [] });
  if (raw === null || raw === undefined || raw === '') {
    return empty('工作流是空的：先在 ComfyUI 里把流程跑通，用 ⚙ 菜单的「Save (API Format)」存一份，再把 JSON 整份贴进来。');
  }
  let value = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return empty('工作流是空的：把 ComfyUI 导出的 API JSON 整份贴进来。');
    try {
      value = JSON.parse(text);
    } catch (err) {
      return empty(`这份 JSON 有语法错（${String(err?.message ?? err)}）。注释、行尾省略号、中文引号、多粘了一层括号都会让它解析不了。`);
    }
  }
  if (Array.isArray(value)) return empty('最外层应该是对象（节点 id → 节点），不是数组。');
  if (!value || typeof value !== 'object') return empty('最外层应该是一个 JSON 对象。');

  // `/prompt` 的请求体外壳：{ prompt: {...}, client_id: "..." }
  if (value.prompt && typeof value.prompt === 'object' && !Array.isArray(value.prompt) && !('class_type' in value)) {
    value = value.prompt;
  }
  if (Array.isArray(value.nodes) && (Array.isArray(value.links) || Array.isArray(value.last_node_id))) {
    return empty('这是 ComfyUI 的「界面格式」（带 nodes / links），提交不了。在 ComfyUI 里用 ⚙ 菜单的「Save (API Format)」另存一份，贴那一份。');
  }

  const warnings = [];
  const nodes = {};
  for (const [id, node] of Object.entries(value)) {
    if (id === 'client_id' || id === 'extra_data' || id === 'number' || id === 'front') continue;
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      return empty(`节点 ${id} 不是对象——工作流里每个键都该是「节点 id → {class_type, inputs}」。`);
    }
    const classType = String(node.class_type ?? '').trim();
    if (!classType) return empty(`节点 ${id} 没有 class_type——多半是粘了 UI 格式或别的 JSON。`);
    const inputs = node.inputs ?? {};
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) {
      return empty(`节点 ${id}（${classType}）的 inputs 不是对象。`);
    }
    nodes[id] = { ...(node._meta ? { _meta: node._meta } : {}), class_type: classType, inputs };
  }
  if (!Object.keys(nodes).length) return empty('一个节点都没有：粘进来的这份不是工作流。');

  // 连线必须是 ["<节点id>", 输出序号]
  for (const [id, node] of Object.entries(nodes)) {
    for (const [field, val] of Object.entries(node.inputs)) {
      if (!Array.isArray(val) || val.length !== 2) continue;
      if (typeof val[0] === 'string' && Number.isInteger(val[1])) {
        if (!nodes[val[0]]) warnings.push(`节点 ${id} 的 ${field} 指向节点 ${val[0]}，但模板里没有它。`);
      } else if (typeof val[0] === 'number') {
        warnings.push(`节点 ${id} 的 ${field} 是 [${val[0]}, ${val[1]}]，看着像 UI 格式的连线——提交时第一个值必须是节点 id 字符串。`);
      }
    }
  }

  const used = [...scanPlaceholders(nodes)];
  for (const name of used) {
    if (WORKFLOW_VARS.includes(name) || /^image\d+$/.test(name)) continue;
    const guess = VAR_ALIASES[name];
    warnings.push(`占位符 {{${name}}} 不认识${guess ? `（是不是想写 {{${guess}}}？）` : ''}；它会原样留在提交的工作流里。`);
  }
  if (!used.length) {
    warnings.push('模板里没有 {{…}} 占位符：提示词、尺寸、种子都会用模板里写死的值，改一句话要回去改 JSON。');
  }
  return { workflow: nodes, error: '', warnings };
}

/** 面板与回执里的一行摘要：几个节点、几个采样器、几个 LoadImage、会不会存图。 */
export function workflowStats(workflow) {
  const nodes = workflow && typeof workflow === 'object' ? Object.values(workflow) : [];
  const count = (...names) => nodes.filter((node) => names.includes(String(node?.class_type ?? ''))).length;
  return {
    nodes: nodes.length,
    samplers: count('KSampler', 'KSamplerAdvanced', 'SamplerCustom', 'KSamplerSelect'),
    images: count('LoadImage'),
    saves: count('SaveImage', 'PreviewImage'),
  };
}

// ---------------------------------------------------------------------------
// 提交 / 轮询 / 取图
// ---------------------------------------------------------------------------

/** 提交工作流，拿 `prompt_id`；节点校验不过直接抛（这类错误换后端也救不了）。 */
/** 各类 `*_name` 该放哪个目录（ComfyUI 改过几次目录名，老版本用括号里的）。 */
const MODEL_DIR_HINT = {
  unet_name: 'ComfyUI/models/diffusion_models（老版本是 models/unet）',
  ckpt_name: 'ComfyUI/models/checkpoints',
  clip_name: 'ComfyUI/models/text_encoders（老版本是 models/clip）',
  vae_name: 'ComfyUI/models/vae',
  lora_name: 'ComfyUI/models/loras',
};

/**
 * 把 ComfyUI 的 `node_errors` 翻成人话：点名哪个字段、给了什么值、它认哪些、文件该放哪。
 * 认不出结构时退回原话。没有节点错误返回 `null`。
 */
export function explainNodeErrors(json) {
  const nodeErrors = json?.node_errors;
  if (!nodeErrors || typeof nodeErrors !== 'object' || !Object.keys(nodeErrors).length) return null;
  const nodeId = Object.keys(nodeErrors)[0];
  const first = nodeErrors[nodeId];
  const err = first?.errors?.[0];
  const info = err?.extra_info ?? {};
  const field = String(info.input_name ?? '');
  const allowed = Array.isArray(info.input_config?.[0])
    ? info.input_config[0].filter((v) => typeof v === 'string')
    : [];
  if (field && allowed.length) {
    const head = allowed.slice(0, 12).join('、');
    const tail = allowed.length > 12 ? `${head} …（共 ${allowed.length} 个）` : head;
    const where = MODEL_DIR_HINT[field];
    const got = info.received_value === undefined ? '' : `「${info.received_value}」`;
    return [
      `ComfyUI 里没有这个 ${field}${got}。`,
      `它现在认：${tail || '（空）'}。`,
      where ? `文件要放在 ${where} 下面；放对了却在列表里看不到，就重启一下 ComfyUI。` : '',
      field === 'ckpt_name' ? '如果这是裸 UNet（没有 CLIP / VAE 那种），得放进 diffusion_models 当 UNet 用。' : '',
    ]
      .filter(Boolean)
      .join('');
  }
  const detail = err?.message ?? err?.details ?? first?.class_type ?? JSON.stringify(first);
  return `ComfyUI 不收这份工作流（节点 ${nodeId}${first?.class_type ? ` / ${first.class_type}` : ''}）：${snippet(detail, 240)}`;
}

export async function submitPrompt(baseUrl, workflow, { timeoutMs = 30000 } = {}) {
  let json;
  try {
    json = await requestJson(at(baseUrl, 'prompt'), {
      method: 'POST',
      body: JSON.stringify({ prompt: workflow, client_id: randomUUID() }),
      timeoutMs,
      what: '提交工作流的 ComfyUI',
    });
  } catch (err) {
    // 校验不过时 ComfyUI 会回 400，但正文里有 node_errors——翻成人话再抛，别只剩一句「返回 400」。
    const explained = explainNodeErrors(err?.json);
    if (explained) throw new ComfyError(explained, { status: err.status || 400, body: err.body, json: err.json });
    throw err;
  }
  const explained = explainNodeErrors(json);
  if (explained) throw new ComfyError(explained, { status: 400, json });
  if (!json?.prompt_id) {
    throw new ComfyError(`ComfyUI 没给 prompt_id：${snippet(JSON.stringify(json ?? {}), 240)}`, { status: 0 });
  }
  return String(json.prompt_id);
}

/** 从 `history[<id>].outputs` 里挑出第一张图（优先 `type: output`）。 */
export function pickImage(outputs) {
  if (!outputs || typeof outputs !== 'object') return null;
  const all = [];
  for (const node of Object.values(outputs)) {
    const images = node?.images ?? node?.gifs;
    if (Array.isArray(images)) all.push(...images.filter((it) => it && it.filename));
  }
  if (!all.length) return null;
  return all.find((it) => it.type === 'output') ?? all[0];
}

/** 执行阶段报错的常见成因 → 人话（认不出就空串，用原话）。 */
const EXEC_HINTS = [
  {
    test: /no vae weights detected|no clip\/text encoder weights|clip input is invalid|vae input is invalid|text encoder model will not be loaded/i,
    hint:
      '这个 checkpoint 里没有 CLIP / VAE 权重——它是「裸模型」（Anima、Flux、Qwen-Image 这类都是）。' +
      '改成「模型文件」三件套：UNet 选这个文件、文本编码器选配套的那个（Anima 用 qwen_3_06b_base，编码器类型 qwen_image）、VAE 选配套的；' +
      '文件本身要放在 ComfyUI/models/diffusion_models（老版本 models/unet），不能留在 checkpoints。',
  },
  {
    test: /out of memory|cuda error|allocation on device/i,
    hint: '显存不够：把尺寸、批量或步数调小，或者换更小 / 量化的模型。',
  },
  {
    test: /no module named|cannot import name|missing node|node .* not found/i,
    hint: 'ComfyUI 缺节点或缺 Python 依赖：按报错里的名字在 ComfyUI-Manager 里装，装完重启 ComfyUI。',
  },
];

/**
 * 把执行阶段的报错翻成人话；认不出返回空串。
 * 例：checkpoint 里没有 CLIP/VAE 时 ComfyUI 只丢一句 `clip input is invalid: None`。
 */
export function explainExecError(text) {
  const raw = String(text ?? '');
  const hit = EXEC_HINTS.find((it) => it.test.test(raw));
  if (!hit) return '';
  return `${hit.hint}（ComfyUI 原话：${snippet(raw, 200)}）`;
}

function execErrorText(entry) {
  const messages = Array.isArray(entry?.status?.messages) ? entry.status.messages : [];
  for (const pair of messages) {
    const [kind, payload] = Array.isArray(pair) ? pair : [];
    if (kind === 'execution_error') {
      return snippet(payload?.exception_message ?? payload?.exception_type ?? JSON.stringify(payload ?? {}), 300);
    }
  }
  return 'ComfyUI 的执行状态是 error（原因没写进 history）';
}

/**
 * 轮询 `/history/<id>` 直到出图。超时先 `/interrupt` 再抛——把正在跑的放掉，
 * 免得占着显存让下一张一直排队。
 */
export async function waitForImages(baseUrl, promptId, { timeoutMs = 300000, onTick } = {}) {
  const deadline = Date.now() + Math.max(5000, timeoutMs);
  let delay = 700;
  while (Date.now() < deadline) {
    await sleep(delay);
    delay = Math.min(1500, Math.round(delay * 1.4));
    let history = null;
    try {
      history = await requestJson(at(baseUrl, `history/${encodeURIComponent(promptId)}`), { timeoutMs: 20000 });
    } catch (err) {
      if (Number(err?.status) > 0) throw err;
      continue;
    }
    const entry = history?.[promptId];
    if (!entry) {
      onTick?.();
      continue;
    }
    if (entry.status?.status_str === 'error') {
      const raw = execErrorText(entry);
      throw new ComfyError(`ComfyUI 画图出错：${explainExecError(raw) || raw}`, { status: 400, promptId });
    }
    const picked = pickImage(entry.outputs);
    if (picked) return picked;
    onTick?.();
  }
  await interrupt(baseUrl).catch(() => {});
  throw new ComfyError(`等了 ${Math.round(timeoutMs / 1000)} 秒还没画完，已经让 ComfyUI 中断这张`, { status: 0, promptId });
}

/** 取一张成品图（`/view`）。 */
export async function fetchImage(baseUrl, image, { timeoutMs = 60000 } = {}) {
  const params = new URLSearchParams({
    filename: String(image.filename ?? ''),
    subfolder: String(image.subfolder ?? ''),
    type: String(image.type ?? 'output'),
  });
  let res;
  try {
    res = await fetch(at(baseUrl, `view?${params.toString()}`), { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new ComfyError(`取图时连不上 ComfyUI：${snippet(err?.cause?.message ?? err?.message ?? err, 200)}`, { status: 0 });
  }
  if (!res.ok) throw new ComfyError(`取图失败：ComfyUI 返回 ${res.status}`, { status: res.status });
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length) throw new ComfyError('取回来的图是空的', { status: 0 });
  const header = String(res.headers.get('content-type') ?? '').split(';')[0].trim();
  return { bytes, mime: (header.startsWith('image/') ? header : null) ?? sniffMime(bytes) ?? 'image/png' };
}

/** 把本地图传到 ComfyUI 的 `input/`，返回 `LoadImage` 认的名字（含子目录）。 */
export async function uploadImage(baseUrl, { bytes, mime = 'image/png', name = 'coopanion.png' }, { timeoutMs = 60000 } = {}) {
  const form = new FormData();
  form.set('image', new Blob([bytes], { type: mime || 'image/png' }), name);
  form.set('overwrite', 'true');
  let res;
  try {
    res = await fetch(at(baseUrl, 'upload/image'), { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new ComfyError(`上传参考图时连不上 ComfyUI：${snippet(err?.cause?.message ?? err?.message ?? err, 200)}`, { status: 0 });
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new ComfyError(`上传参考图失败：ComfyUI 返回 ${res.status}：${snippet(json?.error ?? text, 240)}`, { status: res.status });
  }
  const uploaded = String(json?.name ?? '');
  if (!uploaded) throw new ComfyError(`上传参考图没拿到文件名：${snippet(text, 240)}`, { status: 0 });
  const subfolder = String(json?.subfolder ?? '').trim();
  return subfolder ? `${subfolder}/${uploaded}` : uploaded;
}

/** 打断当前任务（超时收尾用）。 */
export async function interrupt(baseUrl, { timeoutMs = 10000 } = {}) {
  return await requestJson(at(baseUrl, 'interrupt'), { method: 'POST', body: '{}', timeoutMs, what: '中断任务的 ComfyUI' });
}

/**
 * 让 ComfyUI 把模型从显存里卸掉（`POST /free`）。空闲自动卸载调用它。
 *
 * 实测 4090：卸载后立刻还回 12.4 GB 显存，代价是下次首图要重新加载（热缓存 15s 上下）。
 * 卸载是「尽力而为」：模型已经不在显存里、或者对方不认这个接口，都不算错。
 */
export async function comfyFree(baseUrl, { unloadModels = true, freeMemory = true, timeoutMs = 10000 } = {}) {
  return await requestJson(at(baseUrl, 'free'), {
    method: 'POST',
    body: JSON.stringify({ unload_models: Boolean(unloadModels), free_memory: Boolean(freeMemory) }),
    timeoutMs,
    what: '卸载模型的 ComfyUI',
  });
}

/** 探活：设置页与状态页用它判断「本地模型在不在」。 */
export async function probe(baseUrl, { timeoutMs = 5000 } = {}) {
  try {
    const json = await requestJson(at(baseUrl, 'system_stats'), { timeoutMs, what: 'ComfyUI' });
    const devices = Array.isArray(json?.devices) ? json.devices : [];
    const gpu = devices[0]?.name ?? '';
    return { ok: true, ready: true, gpu, devices: devices.map((d) => String(d?.name ?? '')).filter(Boolean) };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

/** 列出 ComfyUI 装了哪些 checkpoint（只用来提示「配置的名字对不上」，不阻断）。 */
export async function listCheckpoints(baseUrl, { timeoutMs = 15000 } = {}) {
  try {
    const json = await requestJson(at(baseUrl, 'object_info/CheckpointLoaderSimple'), { timeoutMs });
    const names = json?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
    return Array.isArray(names) ? names.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * 一次性问清 ComfyUI 装了哪些模型文件：all-in-one 的 checkpoint，以及裸 UNet 那三类
 * （`diffusion_models` 的 UNet、`text_encoders` 的文本编码器、`vae`）。
 *
 * 拿不到就返回空数组——探活只当「没核对」，不当失败。
 */
export async function listModels(baseUrl, { timeoutMs = 15000 } = {}) {
  const empty = { checkpoints: [], unets: [], textEncoders: [], vaes: [] };
  try {
    const json = await requestJson(at(baseUrl, 'object_info'), { timeoutMs });
    const pick = (type, field) => {
      const names = json?.[type]?.input?.required?.[field]?.[0];
      return Array.isArray(names) ? names.map(String) : [];
    };
    return {
      checkpoints: pick('CheckpointLoaderSimple', 'ckpt_name'),
      unets: pick('UNETLoader', 'unet_name'),
      textEncoders: pick('CLIPLoader', 'clip_name'),
      vaes: pick('VAELoader', 'vae_name'),
    };
  } catch {
    return empty;
  }
}

// ---------------------------------------------------------------------------
// 组合：一张图 = 模板 → 提交 → 等 → 取
// ---------------------------------------------------------------------------

/**
 * 文生图。`workflow` 给了就用自定义模板（走 `applyVars` 替换占位符），
 * 否则用内置的 SD/SDXL 文本生图工作流。
 * @returns {Promise<{bytes: Buffer, mime: string, revisedPrompt: null, promptId: string, image: object}>}
 */
export async function comfyDraw(opts = {}) {
  if (opts.workflow) requireWorkflowOverrides(opts.workflow, opts.overrides);
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 300000;
  const { width, height } = sizeToWH(opts.size);
  const workflow = opts.workflow
    ? applyVars(opts.workflow, workflowVars(opts, { width, height, image: '', filename: '' }))
    : opts.unet
      ? unetTxt2ImgWorkflow(opts)
      : txt2ImgWorkflow(opts);
  const promptId = await submitPrompt(opts.baseUrl, workflow, { timeoutMs: Math.min(timeoutMs, 30000) });
  const picked = await waitForImages(opts.baseUrl, promptId, { timeoutMs, onTick: opts.onTick });
  const { bytes, mime } = await fetchImage(opts.baseUrl, picked, { timeoutMs: Math.min(timeoutMs, 60000) });
  return { bytes, mime: sniffMime(bytes) ?? mime, revisedPrompt: null, promptId, image: picked, size: `${width}x${height}` };
}

/**
 * 图生图 / 改图：先把参考图传到 `input/`，再用 img2img 工作流。
 * @returns {Promise<{bytes: Buffer, mime: string, revisedPrompt: null, promptId: string, image: object}>}
 */
export async function comfyEdit(opts = {}) {
  if (opts.workflow) requireWorkflowOverrides(opts.workflow, opts.overrides);
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 300000;
  // 参考图可以多张：内置工作流只有一张的位子，多张必须靠自定义模板里的 {{image1}}/{{image2}}…
  const refs = Array.isArray(opts.images) && opts.images.length
    ? opts.images
      .filter((it) => it && (it.bytes || Buffer.isBuffer(it)))
      .map((it) => (Buffer.isBuffer(it) ? { bytes: it, mime: opts.mime, name: opts.name } : it))
    : opts.image ? [{ bytes: opts.image, mime: opts.mime, name: opts.name }] : [];
  if (!refs.length) throw new ComfyError('没给参考图：image 或 images 至少给一个。', { status: 400 });
  if (refs.length > 1 && !opts.workflow) {
    throw new ComfyError(
      `这一档用的是内置图生图工作流，只有一个 LoadImage，装不下 ${refs.length} 张参考图。`
      + '两种办法：① 在这一档贴一份带多个 LoadImage 的自定义工作流（用 {{image1}}、{{image2}} 占位）；'
      + '② 先把几张拼成一张再让我改。',
      { status: 400 },
    );
  }
  // 没指定尺寸就跟着第一张参考图的比例走（最长边 1536），别一律拉成方图。
  const size = imageToSize(refs[0].bytes, opts.size);
  const { width, height } = sizeToWH(size);
  const uploaded = [];
  for (const [index, ref] of refs.entries()) {
    uploaded.push(await uploadImage(
      opts.baseUrl,
      { bytes: ref.bytes, mime: ref.mime, name: ref.name ?? `coopanion-${index + 1}.png` },
      { timeoutMs: Math.min(timeoutMs, 60000) },
    ));
  }
  const shaped = { ...opts, size };
  const workflow = opts.workflow
    ? applyVars(opts.workflow, workflowVars(shaped, { width, height, images: uploaded }))
    : opts.unet
      ? unetImg2ImgWorkflow({ ...shaped, image: uploaded[0] })
      : img2ImgWorkflow({ ...shaped, image: uploaded[0] });
  const promptId = await submitPrompt(opts.baseUrl, workflow, { timeoutMs: Math.min(timeoutMs, 30000) });
  const picked = await waitForImages(opts.baseUrl, promptId, { timeoutMs, onTick: opts.onTick });
  const { bytes, mime } = await fetchImage(opts.baseUrl, picked, { timeoutMs: Math.min(timeoutMs, 60000) });
  return { bytes, mime: sniffMime(bytes) ?? mime, revisedPrompt: null, promptId, image: picked, size: `${width}x${height}` };
}

/** 自定义模板里的占位符取值。`images` 是已经上传到 ComfyUI `input/` 的文件名数组。 */
function workflowVars(opts, { width, height, images = [] }) {
  const loras = parseLoras(opts.loras);
  const list = images.map((name) => String(name)).filter(Boolean);
  const first = list[0] ?? '';
  return {
    prompt: String(opts.prompt ?? ''),
    negative: String(opts.negative ?? DEFAULT_NEGATIVE),
    ckpt: String(opts.ckpt ?? ''),
    unet: String(opts.unet ?? ''),
    textEncoder: String(opts.textEncoder ?? ''),
    textEncoderType: String(opts.textEncoderType ?? 'stable_diffusion'),
    vaeName: String(opts.vaeName ?? ''),
    width,
    height,
    size: `${width}x${height}`,
    steps: Math.round(finite(Number(opts.steps), 25)),
    cfg: finite(Number(opts.cfg), 7),
    sampler: String(opts.sampler ?? 'euler'),
    scheduler: String(opts.scheduler ?? 'normal'),
    seed: Math.max(0, Math.floor(finite(Number(opts.seed), Math.random() * 2 ** 31))),
    // 有参考图才是「重绘幅度」，没参考图就是纯采样：默认 1（和内置 txt2img 一致）。
    denoise: finite(Number(opts.denoise), list.length ? 0.6 : 1),
    image: first,
    filename: first,
    image1: list[0] ?? '',
    image2: list[1] ?? '',
    image3: list[2] ?? '',
    image4: list[3] ?? '',
    images: list.join(','),
    note: String(opts.note ?? ''),
    loras: loras.map((l) => `${l.name}:${l.strength}`).join(','),
    prefix: String(opts.prefix ?? 'coopanion'),
    // 真布尔：整串占位符会原样替换成 true/false，ComfySwitchNode 的 switch 口要的就是它。
    hasImage: list.length > 0,
    mode: list.length > 0 ? 'img2img' : 'txt2img',
  };
}
