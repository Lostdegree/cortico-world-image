/**
 * 图片工坊的离线检查。
 *
 * 不联网、不装 DOM：用一份假 DOM 把 dist/webui.js 的两个面板真的挂起来跑，
 * 服务端那侧则直接调 ImageWorld 的工具与 WebUI 方法。
 *
 *   node tools/check.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url));
const pkgDir = join(here, '..');

// QQ 发图补丁在 cortico-world-patchkit（补丁台）里，这个脚本不碰别人的安装目录。

let failures = 0;
let warnings = 0;

const section = (title) => console.log(`\n${title}`);
const pass = (label) => console.log(`  ok   ${label}`);
const fail = (label, detail = '') => {
  failures += 1;
  console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
};
const warn = (label, detail = '') => {
  warnings += 1;
  console.log(`  warn ${label}${detail ? ` — ${detail}` : ''}`);
};
const check = (cond, label, detail = '') => (cond ? pass(label) : fail(label, detail));

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/** 假 DOM 没实现事件派发，直接调监听器就够了；给了 event 就原样传进去。 */
const fire = (el, type, event) => {
  for (const fn of el?.listeners?.get(type) ?? []) fn(event ?? { target: el, currentTarget: el });
};

// ---------------------------------------------------------------------------
// 假 DOM：只实现两个面板真正用到的那点东西
// ---------------------------------------------------------------------------

function walk(el, out = []) {
  out.push(el);
  for (const kid of el.children ?? []) walk(kid, out);
  return out;
}

const findByText = (root, text) => walk(root).find((el) => el.textContent === text) ?? null;
const findAll = (root, pred) => walk(root).filter(pred);
const findClass = (root, cls) => walk(root).find((el) => String(el.className).split(/\s+/).includes(cls)) ?? null;
const findInputs = (root) => findAll(root, (el) => el.tagName === 'INPUT');

class FakeClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }

  add(...names) {
    for (const name of names) this.set.add(name);
    this.el.className = [...this.set].join(' ');
  }

  remove(...names) {
    for (const name of names) this.set.delete(name);
    this.el.className = [...this.set].join(' ');
  }

  contains(name) {
    return this.set.has(name);
  }
}

class FakeEl {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.dataset = {};
    this.classList = new FakeClassList(this);
    this.className = '';
    this.style = {};
    this.value = '';
    this.placeholder = '';
    this.alt = '';
    this.src = '';
    this.loading = '';
    this._text = '';
    this.listeners = new Map();
    this.__click = null;
  }

  set textContent(value) {
    this._text = String(value ?? '');
    this.children = [];
  }

  get textContent() {
    return this._text;
  }

  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }

  append(...kids) {
    for (const kid of kids) this.appendChild(kid);
  }

  replaceChildren(...kids) {
    this.children = [];
    this._text = '';
    this.append(...kids);
  }

  querySelector(selector) {
    const hit = /\[data-id="([^"]+)"\]/.exec(selector);
    if (!hit) return null;
    return walk(this).find((el) => el.dataset?.id === hit[1]) ?? null;
  }

  scrollIntoView() {}

  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  click() {
    if (this.__click) this.__click({});
  }
}

function makeUi(state) {
  const h = (tag, cls, txt) => {
    const el = new FakeEl(tag);
    if (cls) el.className = cls;
    if (txt !== undefined && txt !== null) el.textContent = txt;
    return el;
  };

  const fmt = {
    count: (n) => String(n ?? 0),
    bytes: (n) => `${n ?? 0}B`,
    percent: (r) => `${Math.round((r ?? 0) * 100)}%`,
    clock: (ts) => String(ts ?? ''),
    money: (n) => String(n ?? 0),
    duration: (ms) => `${ms ?? 0}ms`,
  };

  return {
    fmt,
    h,
    esc: (s) => String(s),
    sheet: (opts) => {
      const el = h('div', 'sheet');
      el.appendChild(h('h3', null, opts.title));
      if (opts.desc) el.appendChild(h('div', 'sh-desc', opts.desc));
      const body = h('div', 'sheetbody');
      el.appendChild(body);
      return { el, body, note: h('div', 'note'), desc: null };
    },
    foldSheet: (id, opts) => ({ el: h('div', 'sheet'), body: h('div'), note: h('div'), desc: null }),
    rowbar: () => h('div', 'rowbar'),
    section: (title, desc) => {
      const el = h('div', 'section');
      el.appendChild(h('h4', null, title));
      if (desc) el.appendChild(h('div', 'sh-desc', desc));
      return el;
    },
    actions: () => h('div', 'actions'),
    button: (label, opts = {}) => {
      const el = h('button', 'btn', label);
      el.__click = opts.onClick ?? null;
      return el;
    },
    copyButton: (text, opts = {}) => {
      const el = h('button', 'btn', opts.label ?? 'copy');
      el.__copy = typeof text === 'function' ? text : () => String(text);
      return el;
    },
    pill: (text, tone = 'plain') => {
      const el = h('span', `pill ${tone}`, text);
      return el;
    },
    chip: (text, tone = 'plain') => h('span', `chip ${tone}`, text),
    msgline: (text = '', bad = false) => h('div', bad ? 'msgline bad' : 'msgline', text),
    placeholder: (text) => h('div', 'placeholder', text),
    input: (opts = {}) => {
      const el = h('input', opts.cls ?? '');
      el.tagName = 'INPUT';
      el.value = opts.value ?? '';
      el.placeholder = opts.placeholder ?? '';
      el.type = opts.type ?? 'text';
      return el;
    },
    select: (opts = {}) => h('select', opts.cls ?? ''),
    textarea: (opts = {}) => h('textarea', opts.cls ?? ''),
    checkbox: (label, opts = {}) => ({ el: h('label', 'check', label), input: h('input'), checked: !!opts.checked, setChecked() {} }),
    field: (label, control) => {
      const el = h('label', 'field');
      el.appendChild(h('span', null, label));
      el.appendChild(control);
      return el;
    },
    segmented: (items, opts = {}) => ({ el: h('div', 'segwrap'), value: opts.value ?? '', setValue() {} }),
    table: (opts = {}) => {
      const el = h('div', 'tablewrap');
      const body = h('tbody');
      el.appendChild(body);
      const addRow = (cells) => {
        const tr = h('tr');
        for (const cell of cells) {
          const td = h('td');
          if (cell && typeof cell === 'object' && cell.el) td.appendChild(cell.el);
          else td.textContent = String(cell?.text ?? cell ?? '');
          tr.appendChild(td);
        }
        body.appendChild(tr);
        return tr;
      };
      return { el, body, addRow, clear: (empty) => { body.replaceChildren(); if (empty) addRow([empty]); } };
    },
    kv: (rows) => {
      const el = h('table', 'kv');
      el.__rows = rows;
      for (const row of rows) {
        const tr = h('tr');
        tr.appendChild(h('td', 'k', row.k));
        const td = h('td', 'v');
        if (row.v && typeof row.v === 'object' && row.v.tagName) td.appendChild(row.v);
        else td.textContent = String(row.v ?? '');
        tr.appendChild(td);
        el.appendChild(tr);
      }
      return el;
    },
    log: (opts = {}) => ({ el: h('div', 'logview'), append: (line) => h('div', 'logline', line), clear() {}, count: 0, stuck: true, scrollToEnd() {} }),
    stat: (item) => {
      const el = h('div', 'stat');
      el.__stat = item;
      el.appendChild(h('div', 'k', item.k));
      const v = h('div', 'v');
      if (item.v && typeof item.v === 'object' && item.v.tagName) v.appendChild(item.v);
      else v.textContent = String(item.v ?? '');
      el.appendChild(v);
      return el;
    },
    statgrid: () => h('div', 'statgrid'),
    progress: (opts = {}) => ({ el: h('div', 'progress'), value: opts.value ?? 0, max: opts.max ?? 1, setValue() {}, setLabel() {} }),
    toast: (text, tone = 'ok') => {
      state.toasts.push({ text, tone });
      return { dispose() {} };
    },
    confirm: (opts) => {
      state.confirms.push(opts);
      return Promise.resolve(state.confirmAnswer);
    },
    drawer: (title, body) => {
      state.drawers.push({ title, body });
      return { dispose() {} };
    },
    busy: (title, text) => {
      state.busy.push({ title, text });
      return { dispose() {} };
    },
    disable: () => ({ dispose() {} }),
  };
}

function makeEnv(world, panelId, options = {}) {
  const state = {
    toasts: [],
    drawers: [],
    busy: [],
    confirms: [],
    configWrites: [],
    confirmAnswer: options.confirmAnswer !== false,
  };
  const root = new FakeEl('div');
  const streams = [];
  const ctx = {
    pageId: 'world:image',
    panelId,
    language: options.language ?? 'zh',
    root,
    signal: new AbortController().signal,
    invoke: (method, args) => world.invoke(panelId, method, args),
    invokeBinary: async (method, args) => {
      const res = await world.invoke(panelId, method, args);
      if (!res || typeof res !== 'object' || !res.$file) throw new Error('不是二进制结果');
      const bytes = readFileSync(res.$file.path);
      return new Blob([bytes], { type: res.$file.mime });
    },
    pickPath: async () => null,
    setConfig: async (groupId, values) => {
      state.configWrites.push({ groupId, values });
      return '';
    },
    stream: (handlers) => {
      const handle = { send() {}, open: true, dispose() {} };
      streams.push({ handlers, handle });
      return handle;
    },
    interval: () => ({ dispose() {} }),
    timeout: () => ({ dispose() {} }),
    frame: () => ({ dispose() {} }),
    own: (d) => d,
    memo: { get: (_k, fallback) => fallback, set() {} },
    guardLeave: () => ({ dispose() {} }),
    scope: {},
    mountSlot: async () => ({ dispose() {} }),
    ui: makeUi(state),
    refresh: async () => {},
  };
  return { ctx, root, state, streams };
}

// ---------------------------------------------------------------------------
// 开始
// ---------------------------------------------------------------------------

const work = mkdtempSync(join(tmpdir(), 'image-check-'));
const botDir = join(work, 'bot');
const dataDir = join(work, 'data');
mkdirSync(botDir, { recursive: true });
mkdirSync(dataDir, { recursive: true });

/** 仿框架：storeSecret 写进 .env，secret() 立刻能从环境里读到。 */
const envStore = new Map();
let stored = null;

try {
  const mod = await import(pathToFileURL(join(pkgDir, 'src', 'index.js')).href);
  const definition = mod.default;

  section('模块形状');
  check(definition && typeof definition === 'object', 'index.js 默认导出 WorldDefinition');
  check(definition?.id === 'image', 'id 是 image', String(definition?.id));
  check(typeof definition?.label === 'string' && definition.label !== '', 'label 非空', String(definition?.label));
  check(mod.imageDefinition === definition, '具名导出 imageDefinition 与默认导出一致');

  section('defaults / create（对齐 dry-mount）');
  const defaults = definition.defaults();
  check(Object.getPrototypeOf(defaults) === Object.prototype, 'defaults() 是普通对象');
  check(defaults.enabled === false, 'defaults().enabled === false');

  let world = null;
  try {
    world = definition.create({
      cfg: definition.defaults(),
      dataDir,
      botDir,
      packageDir: pkgDir,
      secret: (name) => envStore.get(name) ?? '',
      storeSecret: (name, value) => {
        envStore.set(name, value);
        stored = { name, value };
      },
    });
    pass('默认配置 + 空密钥下 create() 不抛');
  } catch (err) {
    fail('create() 在默认配置下抛错', String(err && err.message));
  }

  if (!world) throw new Error('没有 World 可继续检查');

  check(world.id === definition.id, 'world.id 与 def.id 一致');
  check(typeof world.envPromptVars === 'function', '有 envPromptVars()');
  check(typeof world.tools === 'function', '有 tools()');
  check(typeof world.webUi === 'function', '有 webUi()');

  section('工具声明');
  const tools = world.tools();
  check(Array.isArray(tools), 'tools() 返回数组');
  const names = tools.map((t) => t.name);
  check(new Set(names).size === names.length, '工具名不重复', names.join(','));
  for (const tool of tools) {
    const where = `工具 ${tool.name}`;
    check(typeof tool.name === 'string' && tool.name !== '', `${where} 有 name`);
    check(/^[a-z0-9]+_/.test(tool.name), `${where} name 匹配工具前缀`, tool.name);
    check(tool.parameters && typeof tool.parameters === 'object', `${where} parameters 是对象`);
    check(typeof tool.handler === 'function', `${where} handler 是函数`);
    check(Array.isArray(tool.tags) && tool.tags.length > 0, `${where} tags 非空`, JSON.stringify(tool.tags));
    check(typeof tool.description === 'string' && tool.description.length > 10, `${where} 有描述`);
  }
  check(tools.length === 6, '工具数量是 6', String(tools.length));

  section('提示词变量');
  const vars = world.envPromptVars();
  check(vars && typeof vars === 'object', 'envPromptVars() 返回对象');
  check(isAbsolute(String(vars?.['image.dir'] ?? '')), 'image.dir 是绝对路径', String(vars?.['image.dir']));
  check(typeof vars?.['image.ready'] === 'string' && vars['image.ready'] !== '', 'image.ready 非空', String(vars?.['image.ready']));

  section('WebUI 声明（对齐 dry-mount）');
  const declined = world.webUi('zh');
  check(declined && typeof declined === 'object', 'webUi() 返回对象');
  check(typeof declined.invoke === 'function', 'webUi().invoke 是函数');
  check(typeof declined.stream === 'function', 'webUi().stream 是函数');
  const panelIds = (declined.panels ?? []).map((p) => p.id);
  check(panelIds.length > 0, '声明了面板');
  check(panelIds.every((id) => /^[a-z0-9-]+$/.test(id)), '面板 id 合法', panelIds.join(','));
  check(new Set(panelIds).size === panelIds.length, '面板 id 不重复');
  check(panelIds.includes('gallery') && panelIds.includes('status'), 'gallery 与 status 都声明了', panelIds.join(','));
  for (const group of declined.config ?? []) {
    check(group.owner === 'world:image', '配置组 owner 是 world:image', String(group.owner));
    const props = group.schema?.properties ?? {};
    for (const key of Object.keys(props)) {
      if (!key.startsWith('worlds.image.')) {
        fail('配置路径不在 worlds.image. 段里', key);
        continue;
      }
      const leaf = key.slice('worlds.image.'.length);
      if (defaults[leaf] === undefined) fail('配置路径在 defaults 里没有默认值', key);
    }
    const declared = Object.keys(props).map((k) => k.slice('worlds.image.'.length));
    for (const key of Object.keys(defaults)) {
      if (!declared.includes(key)) warn('defaults 里的键没有对应的配置字段', key);
    }
    pass(`配置组 ${group.id}：${declared.length} 个字段全部落在段内且有默认值`);
  }
  const docKeys = (declined.promptDocs ?? []).map((d) => d.key);
  check(new Set(docKeys).size === docKeys.length, 'promptDocs key 不重复');
  for (const doc of declined.promptDocs ?? []) {
    if (doc.role === 'envPrompt') check(existsSync(doc.path), `环境提示词模板存在（${doc.key}）`, String(doc.path));
  }
  check(Array.isArray(declined.lamps) && declined.lamps.length > 0, 'lamps 非空');
  check(Array.isArray(declined.badges) && declined.badges.length > 0, 'badges 非空');

  section('工具回执');
  const draw = tools.find((t) => t.name === 'image_draw');
  const noKey = await draw.handler({ prompt: '一只鲸鱼' });
  check(noKey && noKey.failed === true, '没配密钥时 image_draw 失败得明明白白', JSON.stringify(noKey).slice(0, 120));
  check(String(noKey.text).includes('没有密钥'), '失败文案说明缺少密钥', String(noKey.text));
  const noPrompt = await draw.handler({});
  check(noPrompt && noPrompt.failed === true, '空 prompt 直接拒绝');
  const edit = tools.find((t) => t.name === 'image_edit');
  const noImage = await edit.handler({ prompt: '改一下', image: join(work, '并不存在.png') });
  check(noImage && noImage.failed === true, '找不到源图时 image_edit 失败');
  const galleryTool = tools.find((t) => t.name === 'image_gallery');
  const emptyList = await galleryTool.handler({});
  check(typeof emptyList === 'string' && emptyList.includes('空'), '空列表给一句话而不是报错', emptyList);
  const showMissing = await tools.find((t) => t.name === 'image_show').handler({ id: 'deadbeef' });
  check(showMissing && showMissing.failed === true, 'image_show 找不到编号时失败');

  section('改图请求的两种走法（stub fetch）');
  const api = await import(pathToFileURL(join(pkgDir, 'src', 'api.js')).href);
  const tinyPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
  const tinyB64 = tinyPng.toString('base64');
  const jsonResponse = (obj, status = 200) => new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json' },
  });
  /** 按 path 后缀分发的 fetch 替身；返回记下每次调用的 calls 数组。 */
  const stubFetch = (routes) => {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const call = { url: String(url), init };
      calls.push(call);
      const path = new URL(String(url)).pathname;
      for (const [suffix, handler] of routes) {
        if (path.endsWith(suffix)) return await handler(call);
      }
      return new Response('not found', { status: 404 });
    };
    return calls;
  };
  const realFetch = globalThis.fetch;
  const editOpts = {
    baseUrl: 'https://img.example.test/v1',
    apiKey: 'sk-x',
    model: 'gpt-image-1',
    prompt: '把它改成水彩',
    image: tinyPng,
    mime: 'image/png',
    name: 'src.png',
  };
  try {
    // 1. 端点有 /images/edits：multipart 一次就够，不碰 generations。
    let calls = stubFetch([['/images/edits', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    let out = await api.editImage(editOpts);
    check(calls.length === 1 && calls[0].url.endsWith('/images/edits'), '/images/edits 能走通时只发一次 multipart', calls.map((c) => c.url).join(' '));
    check(calls[0].init.body instanceof FormData && calls[0].init.body.get('prompt') === '把它改成水彩', 'multipart 里带着 prompt');
    check(out.bytes.equals(tinyPng) && out.mime === 'image/png', 'multipart 的图正常取回');

    // 2. 端点没有 /images/edits（阿里云百炼：404）：退回 generations 的 image 字段。
    calls = stubFetch([
      ['/images/edits', () => jsonResponse({ error: { message: 'not found' } }, 404)],
      ['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })],
    ]);
    out = await api.editImage(editOpts);
    check(calls.length === 2 && calls[1].url.endsWith('/images/generations'), '404 后退回 /images/generations', calls.map((c) => c.url).join(' '));
    const fallbackBody = JSON.parse(String(calls[1].init.body));
    check(fallbackBody.image === `data:image/png;base64,${tinyB64}`, '原图编成 data URI 塞进 image 字段', String(fallbackBody.image).slice(0, 40));
    check(fallbackBody.prompt === '把它改成水彩' && fallbackBody.model === 'gpt-image-1' && fallbackBody.n === 1, '退路请求体带着 model / prompt / n');
    check(calls[1].init.headers.Authorization === 'Bearer sk-x', '退路也带着密钥');
    check(out.bytes.equals(tinyPng), '退路的图正常取回');

    // 2b. 405（没有这条方法）同样算「没这条路由」。
    calls = stubFetch([
      ['/images/edits', () => jsonResponse({ error: { message: 'method not allowed' } }, 405)],
      ['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })],
    ]);
    out = await api.editImage(editOpts);
    check(calls.length === 2 && out.bytes.equals(tinyPng), '405 也退回 /images/generations');

    // 3. 端点报别的错（500）：不试退路，原样抛。
    calls = stubFetch([['/images/edits', () => jsonResponse({ error: { message: 'boom' } }, 500)]]);
    let caught = null;
    try {
      await api.editImage(editOpts);
    } catch (err) {
      caught = err;
    }
    check(caught instanceof api.ImageApiError && caught.status === 500, '500 不会被当成「没这条路由」', String(caught?.status));
    check(calls.length === 1 && !calls.some((c) => c.url.endsWith('/images/generations')), '500 不触发退路');

    // 4. 两条路都失败：错误里交代清楚先试了什么。
    calls = stubFetch([
      ['/images/edits', () => jsonResponse({ error: { message: 'not found' } }, 404)],
      ['/images/generations', () => jsonResponse({ error: { message: 'model not exist' } }, 400)],
    ]);
    caught = null;
    try {
      await api.editImage(editOpts);
    } catch (err) {
      caught = err;
    }
    check(String(caught?.message).includes('model not exist') && String(caught?.message).includes('/images/edits'), '退路也失败时错误里带两条线索', String(caught?.message).slice(0, 120));

    // 5. 画图那条路不带 image，别把文生图带歪。
    calls = stubFetch([['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    await api.generateImage({ ...editOpts, image: undefined });
    check(!('image' in JSON.parse(String(calls[0].init.body))), 'image_draw 的请求体里没有 image 字段');

    // 6. size 别名（issue #3）：云端只吃「宽x高」，别名必须换掉；认不出来的干脆不发。
    const cloudSizeCases = [
      ['square', '1024x1024'],
      ['1:1', '1024x1024'],
      ['方图', '1024x1024'],
      ['portrait', '1024x1536'],
      ['9:16', '1024x1536'],
      ['landscape', '1536x1024'],
      ['16:9', '1536x1024'],
      ['4:3', '1536x1024'],
      ['21:9', '1536x1024'],
      ['1024x1536', '1024x1536'],
      ['1792x1024', '1792x1024'],
      ['1024×1024', '1024x1024'],
      ['auto', ''],
      ['', ''],
      ['超大图', ''],
    ];
    let badSize = null;
    for (const [input, want] of cloudSizeCases) {
      const got = api.normalizeCloudSize(input);
      if (got !== want) badSize = `${input} → ${got || '(空)'}，期望 ${want || '(空)'}`;
    }
    check(!badSize, '云端尺寸归一化：别名换成宽x高、字面尺寸原样、认不出来不发', badSize ?? '');

    calls = stubFetch([['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    await api.generateImage({ ...editOpts, image: undefined, size: 'square' });
    check(JSON.parse(String(calls[0].init.body)).size === '1024x1024', 'size=square 发给云端前换成 1024x1024（以前原样发、必 503）', String(JSON.parse(String(calls[0].init.body)).size));

    calls = stubFetch([['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    await api.generateImage({ ...editOpts, image: undefined, size: '16:9' });
    check(JSON.parse(String(calls[0].init.body)).size === '1536x1024', 'size=16:9 换成 1536x1024');

    calls = stubFetch([['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    await api.generateImage({ ...editOpts, image: undefined, size: '怪尺寸' });
    check(!('size' in JSON.parse(String(calls[0].init.body))), '认不出的 size 不发，交给服务端默认（不再 503）');

    calls = stubFetch([['/images/edits', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    await api.editImage({ ...editOpts, size: 'portrait' });
    check(calls[0].init.body.get('size') === '1024x1536', 'multipart 那条路的 size 也换成长宽', String(calls[0].init.body.get('size')));

    // 6b. 多参考图：能走 multipart 的端点用 image[]，退路只吃得下第一张、得说清楚。
    const twoRefs = [
      { bytes: Buffer.from([1, 2, 3]), mime: 'image/png', name: 'a.png' },
      { bytes: Buffer.from([4, 5, 6]), mime: 'image/png', name: 'b.png' },
    ];
    calls = stubFetch([['/images/edits', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    await api.editImage({ ...editOpts, image: undefined, images: twoRefs });
    const multiForm = calls[0].init.body;
    check(multiForm instanceof FormData && multiForm.getAll('image[]').length === 2, '两张参考图按 image[] 提交', String(multiForm?.getAll?.('image[]')?.length));
    check(!multiForm.has('image'), '多张时不混着发单数 image');
    check(multiForm.getAll('image[]')[1].name === 'b.png', '第二张的文件名跟着走');

    calls = stubFetch([
      ['/images/edits', () => jsonResponse({ error: { message: 'not found' } }, 404)],
      ['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })],
    ]);
    const viaGen = await api.editImage({ ...editOpts, image: undefined, images: twoRefs });
    const genBody = JSON.parse(String(calls[1].init.body));
    check(String(genBody.image).startsWith('data:image/png;base64,'), '退路把第一张编成 data URI 放进 image', String(genBody.image).slice(0, 30));
    check(Array.isArray(genBody.images) && genBody.images.length === 2, '退路同时把全量放进 images（兼容端点能收）');
    check(String(viaGen.notice).includes('只认第一张'), '退路在回执上说明后面几张没参与', String(viaGen.notice));

    let noRef = null;
    try {
      await api.editImage({ baseUrl: 'https://img.example.test/v1', apiKey: 'sk-x', prompt: 'x' });
    } catch (err) {
      noRef = err;
    }
    check(noRef && noRef.status === 400 && String(noRef.message).includes('没给参考图'), '一张参考图都没给时直接抛，别发空请求');

    // 7. 世界层：云端那档 + 认不出的 size，回执照实说一句（以前是静默按默认尺寸出图）。
    const cloudWorld = definition.create({
      cfg: {
        ...definition.defaults(),
        enabled: true,
        models: JSON.stringify([{ name: 'cloud', preset: 'openai', baseUrl: 'https://api.test/v1', model: 'gpt-image-1', apiKeySecret: 'IMAGE_API_KEY' }]),
      },
      dataDir,
      botDir,
      packageDir: pkgDir,
      secret: (name) => (name === 'IMAGE_API_KEY' ? 'sk-x' : ''),
      storeSecret: () => {},
    });
    calls = stubFetch([['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    const drewOdd = await cloudWorld.tools().find((t) => t.name === 'image_draw').handler({ prompt: '猫', size: '怪尺寸' });
    check(drewOdd && !drewOdd.failed, '云端那档能出图', JSON.stringify(drewOdd).slice(0, 100));

    // 7b. issue #5：档位上的 extraBody 原样并进出图请求体（以前 generationBody 根本不发格式字段）
    const makeWorld = (cfg) => definition.create({
      cfg,
      dataDir,
      botDir,
      packageDir: pkgDir,
      secret: (name) => (name === 'IMAGE_API_KEY' ? 'sk-x' : ''),
      storeSecret: () => {},
    });
    const bodyWorld = makeWorld({
      ...definition.defaults(),
      enabled: true,
      size: 'auto',
      models: JSON.stringify([{
        name: 'cloud',
        preset: 'openai',
        baseUrl: 'https://api.test/v1',
        model: 'gpt-image-1',
        apiKeySecret: 'IMAGE_API_KEY',
        extraBody: { output_format: 'gif' },
      }]),
    });
    calls = stubFetch([['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    const drewGif = await bodyWorld.tools().find((t) => t.name === 'image_draw').handler({ prompt: '猫' });
    const gifBody = JSON.parse(String(calls[0].init.body));
    check(drewGif && !drewGif.failed, '带 extraBody 的档照样能出图', JSON.stringify(drewGif).slice(0, 100));
    check(gifBody.output_format === 'gif', '档位上的 extraBody 并进云端出图请求体', JSON.stringify(gifBody));
    check(!('size' in gifBody), 'size=auto 时请求体里没有 size（动图别被接口插值放大）', JSON.stringify(gifBody));

    // 7c. 全局 worlds.image.extraBody 也生效（JSON 字符串写法），单档自己的优先
    calls = stubFetch([['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    const globalWorld = makeWorld({
      ...definition.defaults(),
      enabled: true,
      size: 'auto',
      extraBody: '{"output_format":"gif","background":"transparent"}',
      models: JSON.stringify([{ name: 'cloud', preset: 'openai', baseUrl: 'https://api.test/v1', model: 'gpt-image-1', apiKeySecret: 'IMAGE_API_KEY' }]),
    });
    await globalWorld.tools().find((t) => t.name === 'image_draw').handler({ prompt: '猫' });
    const globalBody = JSON.parse(String(calls[0].init.body));
    check(globalBody.output_format === 'gif' && globalBody.background === 'transparent', '全局 extraBody 写 JSON 字符串也并进请求体', JSON.stringify(globalBody));

    calls = stubFetch([['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    const bothWorld = makeWorld({
      ...definition.defaults(),
      enabled: true,
      size: 'auto',
      extraBody: '{"output_format":"gif"}',
      models: JSON.stringify([{
        name: 'cloud',
        preset: 'openai',
        baseUrl: 'https://api.test/v1',
        model: 'gpt-image-1',
        apiKeySecret: 'IMAGE_API_KEY',
        extraBody: { output_format: 'webp' },
      }]),
    });
    await bothWorld.tools().find((t) => t.name === 'image_draw').handler({ prompt: '猫' });
    check(JSON.parse(String(calls[0].init.body)).output_format === 'webp', '单档的 extraBody 盖过全局那份');

    // 8. 世界层：多张参考图（image_edit 的 images）——两张都交给云端，回执照实说用了两张。
    const refA = join(dataDir, 'ref-a.png');
    const refB = join(dataDir, 'ref-b.png');
    writeFileSync(refA, tinyPng);
    writeFileSync(refB, tinyPng);
    calls = stubFetch([['/images/edits', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    const multiEdit = await cloudWorld.tools().find((t) => t.name === 'image_edit').handler({ prompt: '合在一起', images: [refA, refB] });
    check(multiEdit && !multiEdit.failed, '多张参考图能改图', JSON.stringify(multiEdit).slice(0, 120));
    check(String(multiEdit.text).includes('用了 2 张参考图'), '回执点名用了几张参考图', String(multiEdit.text).split('\n')[0]);

    check(calls[0]?.init?.body instanceof FormData && calls[0].init.body.getAll('image[]').length === 2, '两张参考图都进了 multipart（image[]）');

    // 8b. issue #5：改图两条路（multipart 与退回 /images/generations）都要带上 extraBody
    calls = stubFetch([['/images/edits', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })]]);
    const gifEdit = await bodyWorld.tools().find((t) => t.name === 'image_edit').handler({ prompt: '重画', image: refA });
    const gifForm = calls[0].init.body;
    check(gifEdit && !gifEdit.failed, '带 extraBody 的档照样能改图', JSON.stringify(gifEdit).slice(0, 100));
    check(gifForm instanceof FormData && gifForm.get('output_format') === 'gif', '改图的 multipart 也带上 extraBody', String(gifForm?.get?.('output_format')));

    calls = stubFetch([
      ['/images/edits', () => jsonResponse({ error: { message: 'not found' } }, 404)],
      ['/images/generations', () => jsonResponse({ data: [{ b64_json: tinyB64 }] })],
    ]);
    await bodyWorld.tools().find((t) => t.name === 'image_edit').handler({ prompt: '重画', image: refA });
    check(JSON.parse(String(calls[1].init.body)).output_format === 'gif', '改图退回 /images/generations 也带上 extraBody');

    calls = stubFetch([['/images/edits', () => jsonResponse({ error: { message: 'only one image' } }, 400)]]);
    const multiRejected = await cloudWorld.tools().find((t) => t.name === 'image_edit').handler({ prompt: '合在一起', images: [refA, refB] });
    check(multiRejected?.failed === true, '端点不吃多图时如实失败');
    check(/400|only one image/.test(String(multiRejected.text)), '失败文案里带上端点原话/状态码', String(multiRejected.text).split('\n').slice(0, 2).join(' '));
    check(String(drewOdd.text).includes('不认 size'), '认不出的 size 在回执里说了一句，不是静默', String(drewOdd.text).split('\n')[2]);
  } finally {
    globalThis.fetch = realFetch;
  }

  section('离线自检样图（落盘 → 索引 → 取图）');
  const self = await world.invoke('gallery', 'selftest', []);
  check(self?.ok === true && self.item?.id, 'selftest 返回条目');
  // 面板「自检」按钮发的是 status.selftest（issue #3：以前只挂在 gallery 上，点了必报未知方法）。
  const selfStatus = await world.invoke('status', 'selftest', []);
  check(selfStatus?.ok === true && selfStatus.item?.id, 'status 面板也能自检（面板按钮走的就是这条）');
  check(existsSync(selfStatus.item.path), 'status 自检的图也真落盘了', String(selfStatus.item?.path));
  await world.invoke('gallery', 'remove', [selfStatus.item.id]); // 别影响后面「只有一张」的断言
  check(existsSync(self.item.path), '图片真的落盘了', String(self.item?.path));
  const bytes = readFileSync(self.item.path);
  check(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'PNG 魔术字节正确');
  const ihdrWidth = bytes.readUInt32BE(16);
  const ihdrHeight = bytes.readUInt32BE(20);
  check(ihdrWidth === 768 && ihdrHeight === 480, 'IHDR 里的尺寸是 768x480', `${ihdrWidth}x${ihdrHeight}`);
  let inflated = null;
  try {
    const idatStart = bytes.indexOf(Buffer.from('IDAT')) + 4;
    inflated = inflateSync(bytes.subarray(idatStart, bytes.length - 12));
  } catch (err) {
    fail('IDAT 解不开', String(err && err.message));
  }
  check(inflated !== null && inflated.length >= 480 * (1 + 768 * 4), '像素数据能解出来', String(inflated?.length));
  check(existsSync(join(world.dir(), 'index.json')), '索引写在了图片目录里', join(world.dir(), 'index.json'));

  const listed = await world.invoke('gallery', 'list', [10]);
  check(listed?.count === 1 && listed.items?.length === 1, '作品列表里有这一张');
  check(listed.items[0].path === self.item.path, '列表里的路径与落盘一致');
  check(listed.items[0].bytes === bytes.length, '列表里的字节数与文件一致');

  const blobResult = await world.invoke('gallery', 'blob', [self.item.id]);
  check(blobResult?.$file && isAbsolute(blobResult.$file.path), 'blob 方法返回 $file 结果');
  check(blobResult.$file.bytes === bytes.length, '$file.bytes 与文件大小一致', `${blobResult.$file?.bytes} vs ${bytes.length}`);
  check(
    blobResult.$file.sha256 === createHash('sha256').update(bytes).digest('hex'),
    '$file.sha256 与文件内容一致',
  );
  check(/^[0-9a-f]{64}$/.test(blobResult.$file.sha256), 'sha256 是 64 位小写十六进制');

  const state = await world.invoke('status', 'state', []);
  check(state.count === 1 && state.totalBytes === bytes.length, '状态页读数跟着索引走');
  check(state.dir === world.dir(), '状态页目录与 world.dir() 一致');
  check(state.keySet === false, '空密钥时报未配置');

  section('密钥写入');
  await world.invoke('status', 'setKey', ['sk-check-123']);
  check(stored?.name === 'IMAGE_API_KEY' && stored?.value === 'sk-check-123', 'setKey 走 storeSecret', JSON.stringify(stored));
  const afterKey = await world.invoke('status', 'state', []);
  check(afterKey.keySet === true, '填完密钥后状态页变已配置');
  await world.invoke('status', 'clearKey', []);
  check(stored?.value === '', 'clearKey 把值写空');

  section('浏览器面板 bundle');
  const webUiSrc = readFileSync(join(pkgDir, 'dist', 'webui.js'), 'utf8');
  const bundle = (await import(pathToFileURL(join(pkgDir, 'dist', 'webui.js')).href)).default;
  check(!!bundle?.panels?.gallery?.mount, 'bundle 提供 gallery.mount');
  check(!!bundle?.panels?.status?.mount, 'bundle 提供 status.mount');
  const declaredIds = panelIds.slice().sort().join(',');
  const bundleIds = Object.keys(bundle?.panels ?? {}).sort().join(',');
  check(declaredIds === bundleIds, '面板 id 与服务端声明一致', `${declaredIds} vs ${bundleIds}`);

  section('文案完整性');
  const dictKeys = (name) => {
    const start = webUiSrc.indexOf(`const ${name} = {`);
    const end = webUiSrc.indexOf('\n};', start);
    const body = webUiSrc.slice(start, end);
    return new Set([...body.matchAll(/^\s*([A-Za-z0-9_]+):/gm)].map((m) => m[1]));
  };
  const zhKeys = dictKeys('ZH');
  const enKeys = dictKeys('EN');
  const usedKeys = new Set([...webUiSrc.matchAll(/\btx\.([A-Za-z0-9_]+)/g)].map((m) => m[1]));
  for (const key of usedKeys) {
    if (!zhKeys.has(key)) fail('中文文案缺键', `tx.${key}`);
    if (!enKeys.has(key)) fail('英文文案缺键', `tx.${key}`);
  }
  for (const key of zhKeys) if (!enKeys.has(key)) fail('中文有、英文没有的键', key);
  for (const key of enKeys) if (!zhKeys.has(key)) fail('英文有、中文没有的键', key);
  pass(`文案键：中文 ${zhKeys.size}、英文 ${enKeys.size}，代码用到 ${usedKeys.size}`);

  section('契约与自描述（框架 0.2）');
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  const manifest = pkg.cortico ?? {};
  check(/^0\.\d+\.\d+$/.test(pkg.version), 'version 是正常的 0.x 版本号', String(pkg.version));
  check(manifest.api === 6, 'cortico.api 是 6', String(manifest.api));
  check(manifest.webUiClient === 'dist/webui.js', 'webUiClient 指向 dist/webui.js', String(manifest.webUiClient));
  check(manifest.describe === 'describe.json', 'describe 指向 describe.json', String(manifest.describe));
  for (const need of ['dist', 'describe.json']) {
    check((pkg.files ?? []).includes(need), `files 带上 ${need}`);
  }
  check(existsSync(join(pkgDir, 'dist', 'webui.js')), 'dist/webui.js 在包里');
  check(!existsSync(join(pkgDir, 'dist', 'console.js')), '旧的 dist/console.js 已经清掉');
  check(/export default/.test(webUiSrc), '面板脚本有 export default');
  check(!/^\s*import\s/m.test(webUiSrc), '面板脚本不 import 任何东西');
  check(/\bctx\.ui\./.test(webUiSrc) && /\bctx\.invoke\(/.test(webUiSrc), '面板只用 ctx.ui / ctx.invoke');

  const describeDecl = definition.describe;
  check(!!describeDecl, 'definition 带上 describe');
  check(Array.isArray(describeDecl?.tools), 'describe.tools 是数组');
  check(Array.isArray(describeDecl?.events), 'describe.events 是数组');
  const descToolNames = (describeDecl?.tools ?? []).map((t) => t.name);
  check(
    descToolNames.join(',') === names.slice().join(','),
    'describe 里的工具名与 tools() 完全一致',
    `${descToolNames.join(',')} vs ${names.join(',')}`,
  );

  const describePath = manifest.describe ?? 'describe.json';
  let describeFile = null;
  try {
    describeFile = JSON.parse(readFileSync(join(pkgDir, describePath), 'utf8'));
    pass(`${describePath} 是合法 JSON`);
  } catch (err) {
    fail(`${describePath} 读不了或不是合法 JSON`, String(err?.message ?? err));
  }
  if (describeFile) {
    const fileToolNames = (describeFile.tools ?? []).map((t) => t.name);
    check(
      fileToolNames.join(',') === names.slice().join(','),
      'describe.json 里的工具名与定义一致',
      `${fileToolNames.join(',')} vs ${names.join(',')}`,
    );
    check((describeFile.events ?? []).length === (describeDecl?.events ?? []).length, 'describe.json 的事件条数与定义一致');
    const envPrompt = (describeFile.prompts ?? []).find((p) => p.role === 'envPrompt');
    check(!!envPrompt, 'describe.json 带上 envPrompt 角色');
    check(/image_draw/.test(envPrompt?.content ?? ''), 'envPrompt 正文里有工具说明');
  }

  section('作品页挂载');
  const gallery = makeEnv(world, 'gallery');
  bundle.panels.gallery.mount(gallery.ctx);
  await tick(20);
  let grid = findClass(gallery.root, 'iw-grid');
  check(!!grid, '画出了作品网格');
  check(grid.children.length === 1, '网格里有一张卡片', String(grid?.children.length));
  const firstCard = grid.children[0];
  const thumb = firstCard.children[0];
  check(typeof URL.createObjectURL === 'function' ? String(thumb.src).startsWith('blob:') : true, '缩略图挂上了 blob URL', String(thumb.src).slice(0, 24));
  const statgrid = findClass(gallery.root, 'statgrid');
  check(statgrid.children.length === 3, '读数格子有三个', String(statgrid?.children.length));
  check(!!gallery.streams.length, '订阅了推送通道');

  // 作品页：磁盘上新建的空文件夹，点「刷新」后也要出现在筛选条里。
  const galDir = (await world.invoke('gallery', 'list', [1])).dir;
  mkdirSync(join(galDir, '相册新夹'), { recursive: true });
  findByText(gallery.root, '刷新').click();
  await tick(60);
  const galChips = findAll(gallery.root, (el) => String(el.className).split(/\s+/).includes('iw-chip')).map((el) => el.textContent);
  check(galChips.some((t) => t.includes('相册新夹')), '作品页点「刷新」后出现磁盘新建的文件夹', galChips.join(' | '));
  rmSync(join(galDir, '相册新夹'), { recursive: true, force: true });

  const stream = gallery.streams[0];
  stream.handlers.open?.();
  stream.handlers.message('这不是 JSON');
  stream.handlers.message(JSON.stringify({ t: 'error', message: '接口 500' }));
  check(gallery.state.toasts.some((t) => t.text.includes('接口 500')), '推送里的错误变成了提示');
  check(gallery.state.toasts.some((t) => t.tone === 'bad'), '错误提示走警示色');

  const selfBtn = findByText(gallery.root, '插入自检样图');
  check(!!selfBtn, '有「插入自检样图」按钮');
  selfBtn.click();
  await tick(30);
  check(grid.children.length === 2, '自检样图插进来了', String(grid.children.length));

  const removeBtn = findByText(gallery.root, '删除');
  check(!!removeBtn, '卡片上有删除按钮');
  gallery.state.confirmAnswer = false;
  removeBtn.click();
  await tick(20);
  check(grid.children.length === 2, '确认框点「否」就不删', String(grid.children.length));
  gallery.state.confirmAnswer = true;
  removeBtn.click();
  await tick(30);
  check(grid.children.length === 1, '确认后删掉一张', String(grid.children.length));

  const clearBtn = findByText(gallery.root, '清空作品');
  check(!!clearBtn, '有「清空作品」按钮');
  clearBtn.click();
  await tick(30);
  check(grid.children.length === 1 && String(grid.children[0].className).includes('iw-empty'), '清空后回到空态');
  const emptyState = await world.invoke('gallery', 'list', [10]);
  check(emptyState.count === 0, '清空后索引也空了', String(emptyState.count));

  findByText(gallery.root, '插入自检样图').click();
  await tick(30);
  const big = findByText(gallery.root, '看大图');
  check(!!big, '新画的那张又有「看大图」');
  big.click();
  await tick(20);
  check(gallery.state.drawers.length === 1, '看大图打开了抽屉', String(gallery.state.drawers.length));
  check(String(gallery.state.drawers[0].title).length > 0, '抽屉有标题');

  section('作品页翻页');
  const pageLabel = () => {
    const el = findAll(gallery.root, (x) => String(x.className).split(/\s+/).includes('iw-sub'))
      .find((x) => /第 \d+ \/ \d+ 页/.test(x.textContent));
    return el ? el.textContent : '';
  };
  const sizeSelect = findAll(gallery.root, (el) => el.tagName === 'SELECT')[0];
  check(!!sizeSelect, '有每页张数选择器');
  check((sizeSelect?.children ?? []).map((o) => o.value).join(',') === '15,30,45', '每页可选 15/30/45', String(sizeSelect?.children?.length));
  const nextBtn = findByText(gallery.root, '下一页');
  const prevBtn = findByText(gallery.root, '上一页');
  check(!!nextBtn && !!prevBtn, '有上一页 / 下一页');
  for (let i = 0; i < 15; i += 1) await world.invoke('gallery', 'selftest', []);
  findByText(gallery.root, '刷新').click();
  await tick(40);
  check(grid.children.length === 15, '第一页 15 张', String(grid.children.length));
  check(pageLabel() === '第 1 / 2 页', '页码写的是第 1 / 2 页', pageLabel());
  nextBtn.click();
  await tick(40);
  check(grid.children.length === 1, '第二页只剩 1 张', String(grid.children.length));
  check(pageLabel() === '第 2 / 2 页', '翻到最后一页', pageLabel());
  nextBtn.click();
  await tick(20);
  check(pageLabel() === '第 2 / 2 页', '最后一页再点「下一页」不动', pageLabel());
  prevBtn.click();
  await tick(40);
  check(grid.children.length === 15 && pageLabel() === '第 1 / 2 页', '「上一页」回到第一页', `${grid.children.length} 张 ${pageLabel()}`);
  sizeSelect.value = '45';
  fire(sizeSelect, 'change');
  await tick(40);
  check(grid.children.length === 16 && pageLabel() === '第 1 / 1 页', '改成每页 45 张后一页装下', `${grid.children.length} 张 ${pageLabel()}`);
  const paged = await world.invoke('gallery', 'list', [15, 15]);
  check(paged?.count === 16 && paged?.offset === 15 && paged?.items?.length === 1, '第二页只回这一页的条目', `${paged?.count}/${paged?.offset}/${paged?.items?.length}`);
  const idx = await world.invoke('gallery', 'locate', [paged.items[0].id]);
  check(idx === 15, 'locate 报得出这张排第几', String(idx));
  const missingIdx = await world.invoke('gallery', 'locate', ['deadbeef']);
  check(missingIdx === -1, 'locate 找不到时回 -1', String(missingIdx));

  section('参考图库与相对路径（0.12.0）');
  check(!!bundle.panels.refs && typeof bundle.panels.refs.mount === 'function', 'bundle 导出了参考图面板');
  const refTool = tools.find((t) => t.name === 'image_ref');
  check(!!refTool, '声明了 image_ref 工具');
  writeFileSync(join(botDir, 'ref-src.png'), tinyPng);
  writeFileSync(join(botDir, 'ref-second.png'), tinyPng);
  const addedRef = await refTool.handler({ action: 'add', path: 'ref-src.png', name: '雨中街道', folder: '角色' });
  check(!addedRef?.failed, 'image_ref add 成功', JSON.stringify(addedRef).slice(0, 140));
  const refList = await refTool.handler({ action: 'list' });
  const refListText = typeof refList === 'string' ? refList : String(refList?.text);
  check(refListText.includes('雨中街道'), 'list 里看得到名字', refListText.slice(0, 140));
  check(refListText.includes('角色'), 'list 里看得到文件夹');
  const refFolderList = await world.invoke('refs', 'list', [10, '角色']);
  check(refFolderList?.count === 1 && refFolderList?.items?.[0]?.folder === '角色', '按文件夹筛选参考图', `${refFolderList?.count}/${refFolderList?.items?.[0]?.folder}`);
  const emptyFolder = await world.invoke('refs', 'list', [10, '没有这个']);
  check(emptyFolder?.count === 0, '不存在的文件夹回空', String(emptyFolder?.count));
  const renamedRef = await refTool.handler({ action: 'rename', ref: '雨中街道', name: '街道' });
  check(String(renamedRef?.text).includes('街道'), 'rename 改得动名字', String(renamedRef?.text).slice(0, 80));
  const renameMissing = await refTool.handler({ action: 'rename', ref: '没有这张', name: 'x' });
  check(renameMissing?.failed === true, 'rename 找不到时失败');
  const showRel = await tools.find((t) => t.name === 'image_show').handler({ id: 'ref-second.png' });
  check(!!showRel && !showRel.failed, 'image_show 认相对路径（按 bot 工作区找）', JSON.stringify(showRel).slice(0, 140));

  // 0.12.1：相对路径多认两站（bot 工作区 blobs、会话媒体目录），回执里的 log: 前缀自动剥掉。
  mkdirSync(join(botDir, 'workspace', 'blobs'), { recursive: true });
  writeFileSync(join(botDir, 'workspace', 'blobs', 'blob-ref.png'), tinyPng);
  const showBlob = await tools.find((t) => t.name === 'image_show').handler({ id: 'blob-ref.png' });
  check(!!showBlob && !showBlob.failed, 'image_show 认 bot 工作区（workspace/blobs）里的相对路径', JSON.stringify(showBlob).slice(0, 140));
  mkdirSync(join(dataDir, 'media'), { recursive: true });
  writeFileSync(join(dataDir, 'media', 'logged.png'), tinyPng);
  const showLog = await tools.find((t) => t.name === 'image_show').handler({ id: 'log:logged.png' });
  check(!!showLog && !showLog.failed, 'image_show 认 log: 前缀（文件在会话媒体目录）', JSON.stringify(showLog).slice(0, 140));
  const editLog = await tools.find((t) => t.name === 'image_edit').handler({ image: 'log:logged.png', prompt: '改成夜景' });
  check(!String(editLog?.text).includes('找不到'), 'image_edit 也认 log: 前缀（不报找不到）', String(editLog?.text).slice(0, 140));

  const refsEnv = makeEnv(world, 'refs');
  bundle.panels.refs.mount(refsEnv.ctx);
  await tick(20);
  const refGrid = findClass(refsEnv.root, 'iw-grid');
  check(!!refGrid && refGrid.children.length === 1, '参考图网格有一张卡片', String(refGrid?.children?.length));
  const chipsBox = findClass(refsEnv.root, 'iw-chips');
  check(!!chipsBox && chipsBox.children.length >= 2, '有文件夹筛选条', String(chipsBox?.children?.length));
  check(!!findByText(refsEnv.root, '＋ 添加参考图'), '有添加区');
  const refInputs = findInputs(refsEnv.root);
  // 前两个是路径/名字；第三个是隐藏的 <input type=file multiple>（「选多张…」用）。
  check(refInputs.length === 3, '添加区有路径和名字两个输入框（外加隐藏的多选 input）', String(refInputs.length));
  refInputs[0].value = 'ref-second.png';
  refInputs[1].value = '第二张';
  findByText(refsEnv.root, '添加').click();
  await tick(30);
  const afterAdd = await world.invoke('refs', 'list', [120, null]);
  check(refGrid.children.length === 2, '从面板添加成功', `${refGrid?.children?.length} | 库内 ${afterAdd?.count}/${afterAdd?.total} [${(afterAdd?.items || []).map((i) => `${i.name}@${i.folder}`).join(',')}] | ${refsEnv.state.toasts.map((t) => t.text).join(' / ')}`);
  check(afterAdd?.count === 2, '面板添加后库里有两张', String(afterAdd?.count));
  check(refsEnv.state.toasts.some((t) => t.text.includes('第二张')), '添加后给了提示');

  // 0.13.0：chip 不再拆成「名字 + 野数字」，根目录 chip 的数量来自 folders 里 name==='' 那条。
  const chipBtns = chipsBox.children.filter((el) => String(el.className).includes('iw-chip'));
  const chipTexts = chipBtns.map((el) => el.textContent);
  check(chipBtns.length === 3, '三个 chip：全部/根目录/角色', chipTexts.join(' | '));
  check(chipBtns.every((el) => String(el.textContent).trim() !== ''), '没有空标签的 chip');
  const rootChip = chipBtns[1];
  check(rootChip.textContent === '根目录' && rootChip.children.some((n) => n.textContent === '1'), '根目录 chip 名字和数量在同一颗里', `${rootChip.textContent} | ${rootChip.children.map((n) => n.textContent)}`);
  check(String(chipBtns[0].textContent) === '全部' && chipBtns[0].children.some((n) => n.textContent === '2'), '全部 chip 带总数', `${chipBtns[0].textContent} | ${chipBtns[0].children.map((n) => n.textContent)}`);

  // 0.13.0：拖放添加（多张），落到当前选中的文件夹。
  writeFileSync(join(botDir, 'ref-drop-a.png'), tinyPng);
  writeFileSync(join(botDir, 'ref-drop-b.png'), tinyPng);
  const uri = (p) => `file:///${String(p).replace(/\\/g, '/')}`;
  const dropData = (paths) => ({
    preventDefault() {},
    dataTransfer: {
      dropEffect: 'copy',
      getData: (kind) => (kind === 'text/uri-list' ? paths.map(uri).join('\r\n') : ''),
    },
  });
  fire(refGrid, 'drop', dropData([join(botDir, 'ref-drop-a.png'), join(botDir, 'ref-drop-b.png')]));
  await tick(60);
  const afterDrop = await world.invoke('refs', 'list', [120, null]);
  check(afterDrop?.count === 4, '一次拖两张都进库了', String(afterDrop?.count));
  check((afterDrop?.items || []).some((i) => i.file === 'ref-drop-a.png'), '拖进来的记在库里');
  fire(chipBtns[2], 'click');
  await tick(30);
  writeFileSync(join(botDir, 'ref-drop-c.png'), tinyPng);
  fire(refGrid, 'drop', dropData([join(botDir, 'ref-drop-c.png')]));
  await tick(60);
  const inFolder = await world.invoke('refs', 'list', [120, '角色']);
  check(inFolder?.count === 2 && inFolder.items.some((i) => i.file === 'ref-drop-c.png'), '选中文件夹后拖进来的落到该文件夹', `${inFolder?.count}/${(inFolder?.items || []).map((i) => i.file)}`);
  fire(refGrid, 'drop', dropData([]));
  await tick(20);
  check(refsEnv.state.toasts.some((t) => t.text.includes('没收到图片')), '拖了不带路径的东西会提示');

  // 0.13.2：Electron 32+ 的渲染进程拿不到 File.path，拖放改成把字节发过来。
  globalThis.FileReader = class {
    readAsDataURL(file) {
      void file.arrayBuffer().then((buf) => {
        this.result = `data:${file.type};base64,${Buffer.from(buf).toString('base64')}`;
        this.onload();
      });
    }
  };
  const droppedFile = (name) => ({ name, type: 'image/png', arrayBuffer: async () => tinyPng });
  fire(refGrid, 'drop', {
    preventDefault() {},
    dataTransfer: { dropEffect: 'copy', getData: () => '', files: [droppedFile('拖字节甲.png'), droppedFile('拖字节乙.png')] },
  });
  await tick(120);
  const afterBytes = await world.invoke('refs', 'list', [200, null]);
  check((afterBytes?.items || []).some((i) => i.file === '拖字节甲.png' && i.folder === '角色'), '拖进来的字节落到当前文件夹', `${afterBytes?.count}/${(afterBytes?.items || []).map((i) => `${i.file}@${i.folder}`).join(',')}`);
  check((afterBytes?.items || []).some((i) => i.file === '拖字节乙.png'), '一次拖两张字节图都在库里');
  const removedRef = await refTool.handler({ action: 'remove', ref: '第二张' });
  check(String(removedRef?.text).includes('移除'), 'remove 移得出参考图', String(removedRef?.text).slice(0, 80));

  // 刷新：磁盘上新建的空文件夹，点「刷新」后要出现在筛选条里。
  const refsInfo = await world.invoke('refs', 'list', [1]);
  mkdirSync(join(refsInfo.dir, '新建分类'), { recursive: true });
  const rescan = await world.invoke('refs', 'rescan', []);
  check(rescan?.ok === true && rescan.folders.some((f) => f.name === '新建分类' && f.count === 0), 'rescan 列得出磁盘上新建的空文件夹', JSON.stringify(rescan?.folders));
  findByText(refsEnv.root, '刷新').click();
  await tick(60);
  const chipTextsAfter = findAll(refsEnv.root, (el) => String(el.className).split(/\s+/).includes('iw-chip')).map((el) => el.textContent);
  check(chipTextsAfter.some((t) => t.includes('新建分类')), '点「刷新」后筛选条里出现新文件夹', chipTextsAfter.join(' | '));
  rmSync(join(refsInfo.dir, '新建分类'), { recursive: true, force: true });
  const galInfo = await world.invoke('gallery', 'list', [1]);
  mkdirSync(join(galInfo.dir, '磁盘分类'), { recursive: true });
  const galRescan = await world.invoke('gallery', 'rescan', []);
  check(galRescan?.ok === true && galRescan.folders.some((f) => f.name === '磁盘分类' && f.count === 0), '作品页 rescan 也列得出磁盘上新建的空文件夹', JSON.stringify(galRescan?.folders));
  rmSync(join(galInfo.dir, '磁盘分类'), { recursive: true, force: true });

  section('状态页挂载');
  const status = makeEnv(world, 'status');
  bundle.panels.status.mount(status.ctx);
  await tick(20);
  const kvBoxes = findAll(status.root, (el) => String(el.className).split(/\s+/).includes('kv'));
  check(kvBoxes.length >= 1 && kvBoxes.every((el) => Array.isArray(el.__rows)), '状态页画出了键值表', String(kvBoxes.length));
  const rowKeys = kvBoxes.flatMap((el) => (el.__rows ?? []).map((r) => r.k));
  check(rowKeys.includes('目录'), '列出了目录', rowKeys.join(','));
  check(rowKeys.includes('接口地址'), '列出了接口地址');
  check(rowKeys.includes('最近错误'), '列出了最近错误');
  const inputs = findInputs(status.root);
  check(inputs.length === 1 && inputs[0].type === 'password', '有且只有一个密码输入框', `${inputs.length}`);
  inputs[0].value = 'sk-typed-in-panel';
  findByText(status.root, '保存密钥').click();
  await tick(20);
  check(stored?.value === 'sk-typed-in-panel', '面板保存把密钥交给 storeSecret', JSON.stringify(stored));
  check(status.state.toasts.some((t) => t.text.includes('已保存')), '保存后有提示');
  check(inputs[0].value === '', '保存后输入框清空');
  status.state.confirmAnswer = true;
  findByText(status.root, '清除密钥').click();
  await tick(20);
  check(stored?.value === '', '面板清除把密钥写空');

  section('模型链（纯逻辑）');
  const chainMod = await import(pathToFileURL(join(pkgDir, 'src', 'chain.js')).href);
  const onlyLegacy = chainMod.parseChainEntries('', { baseUrl: 'https://api.example/v1', model: 'gpt-image-1', timeoutMs: 4000 });
  check(onlyLegacy.error === '' && onlyLegacy.entries.length === 1, '没配链时退成旧单档', JSON.stringify(onlyLegacy.entries.map((e) => e.name)));
  check(onlyLegacy.entries[0].preset === 'openai' && onlyLegacy.entries[0].model === 'gpt-image-1', '旧单档是 openai、模型名照旧');
  check(onlyLegacy.entries[0].timeoutMs === 10000, '旧单档的超时被抬到下限 10000', String(onlyLegacy.entries[0].timeoutMs));
  check(chainMod.parseChainEntries('[oops').error.includes('不是合法 JSON'), '坏 JSON 整份报错');
  check(chainMod.parseChainEntries('{"a":1}').error.includes('JSON 数组'), '不是数组也整份报错');
  const noUsable = chainMod.parseChainEntries('[{"name":"x","preset":"openai"}]');
  check(!noUsable.error && noUsable.entries.length === 1 && !chainMod.entryState(noUsable.entries[0]).ok, '缺地址的档保留并报告不可用');

  const chain = chainMod.parseChainEntries(
    JSON.stringify([
      { name: 'local', preset: 'comfyui', baseUrl: 'http://127.0.0.1:8188', ckpt: 'sd_xl_base_1.0.safetensors', steps: 999, cfg: 99 },
      { name: 'cloud', preset: 'openai', baseUrl: 'https://api.example/v1', model: 'gpt-image-1' },
      { name: 'broken', preset: 'openai' },
      { name: 'local', preset: 'comfyui', baseUrl: 'http://127.0.0.1:8189', ckpt: 'other.safetensors' },
    ]),
  );
  check(chain.error === '' && chain.entries.length === 4 && !chainMod.entryState(chain.entries[2]).ok, '保留缺地址的档以便报告原因', String(chain.entries.length));
  check(chain.entries[0].preset === 'comfyui' && chain.entries[0].ckpt === 'sd_xl_base_1.0.safetensors' && chain.entries[0].model === '', 'comfyui 档带 ckpt、不用模型名');
  check(chain.entries[0].steps === 150 && chain.entries[0].cfg === 30, 'steps / cfg 夹到上限', `${chain.entries[0].steps}/${chain.entries[0].cfg}`);
  check(chain.entries[3].name === 'local#4', '重名的档自动改名', chain.entries[3].name);
  check(chain.entries[1].apiKeySecret === 'IMAGE_API_KEY', 'openai 档的密钥变量名默认 IMAGE_API_KEY', chain.entries[1].apiKeySecret);

  const local = chain.entries[0];
  const cloud = chain.entries[1];
  check(chainMod.entryState(local).ok, 'comfyui 档配齐了就能用');
  check(!chainMod.entryState({ ...local, ckpt: '' }).ok, '缺 ckpt 的 comfyui 档不能用');
  check(!chainMod.entryState({ ...local, enabled: false }).ok, '停用的档不能用');
  check(!chainMod.entryState({ ...local, baseUrl: '' }).ok, '没地址的档不能用');
  const unetEntry = {
    ...local,
    name: 'anima',
    ckpt: '',
    unet: 'anima-base-v1.0.safetensors',
    textEncoder: 'qwen_3_06b_base.safetensors',
    vaeName: 'qwen_image_vae.safetensors',
  };
  check(chainMod.entryState(unetEntry).ok, '裸 UNet 三件套齐了也能用（不需要 ckpt）');
  check(!chainMod.entryState({ ...unetEntry, vaeName: '' }).ok, '裸 UNet 缺 VAE 不能用');
  check(!chainMod.entryState({ ...unetEntry, textEncoder: '' }).ok, '裸 UNet 缺文本编码器不能用');
  const parsedUnet = chainMod.parseChainEntries(
    JSON.stringify([{ name: 'anima', baseUrl: 'http://127.0.0.1:8188', unet: 'anima-base-v1.0.safetensors', textEncoder: 'qwen_3_06b_base.safetensors', textEncoderType: 'qwen_image', vaeName: 'qwen_image_vae.safetensors' }]),
  );
  const pu = parsedUnet.entries[0] ?? {};
  check(
    parsedUnet.error === '' && pu.preset === 'comfyui' && pu.ckpt === '' && pu.unet === 'anima-base-v1.0.safetensors'
      && pu.textEncoderType === 'qwen_image' && pu.vaeName === 'qwen_image_vae.safetensors',
    '只有 unet 也算 comfyui 档（preset 自动推出来）',
    JSON.stringify(pu),
  );
  check(!chainMod.entryState(cloud).ok && chainMod.entryState(cloud).reason.includes('密钥'), 'openai 档没密钥不能用');
  check(chainMod.entryState(cloud, { apiKey: 'sk-x' }).ok, '给了密钥就能用');

  const order = [];
  const chainHit = await chainMod.runChain([{ ...local, name: 'a' }, { ...local, name: 'b' }], async (entry) => {
    order.push(entry.name);
    if (entry.name === 'a') throw Object.assign(new Error('连不上'), { status: 502 });
    return { value: 'ok' };
  });
  check(order.join(',') === 'a,b' && chainHit.entry.name === 'b', '前档失败自动换下一档', order.join(','));
  check(chainHit.attempts.length === 1 && chainHit.attempts[0].status === 502, '失败的一档记下状态码', JSON.stringify(chainHit.attempts));

  let fatalTried = 0;
  let fatalErr = null;
  try {
    await chainMod.runChain([{ ...local, name: 'a' }, { ...local, name: 'b' }], async () => {
      fatalTried += 1;
      throw Object.assign(new Error('blocked by content policy'), { status: 400 });
    });
  } catch (err) {
    fatalErr = err;
  }
  check(fatalErr && fatalTried === 1, '内容审核类错误不换下一档（换谁都一样）', String(fatalTried));

  let onlyTried = [];
  const onlyHit = await chainMod.runChain(
    [{ ...local, name: 'a' }, { ...local, name: 'b' }],
    async (entry) => {
      onlyTried.push(entry.name);
      return { value: entry.name };
    },
    { only: 'b' },
  );
  check(onlyTried.join(',') === 'b' && onlyHit.entry.name === 'b', '点名一档时只试那一档', onlyTried.join(','));

  let allErr = null;
  try {
    await chainMod.runChain([{ ...local, name: 'a' }, { ...local, name: 'b' }], async () => {
      throw new Error('连不上');
    });
  } catch (err) {
    allErr = err;
  }
  check(allErr && String(allErr.message).includes('都失败了') && String(allErr.message).includes('- a'), '全失败时逐档列原因', String(allErr?.message).split('\n')[0]);

  const snap = chainMod.chainSnapshot([{ ...local, name: 'a' }, { ...cloud, name: 'b' }]);
  check(snap.length === 2 && snap[0].model === 'sd_xl_base_1.0.safetensors' && snap[1].ok === false, '快照里 comfyui 展示 ckpt、openai 缺密钥标不能用', JSON.stringify(snap));

  section('ComfyUI 适配器（纯逻辑）');
  const comfy = await import(pathToFileURL(join(pkgDir, 'src', 'comfyui.js')).href);
  const wh = comfy.sizeToWH('1024x768');
  check(wh.width === 1024 && wh.height === 768, '1024x768 原样');
  const wh2 = comfy.sizeToWH('1001x777');
  check(wh2.width % 8 === 0 && wh2.height % 8 === 0 && wh2.width >= 64, '尺寸对齐到 8 的倍数', `${wh2.width}x${wh2.height}`);
  const wh8 = comfy.sizeToWH('800x600');
  check(wh8.width === 800 && wh8.height === 600, '写死的尺寸原样用（只按 latent 对齐）', `${wh8.width}x${wh8.height}`);
  const wh3 = comfy.sizeToWH('nonsense');
  check(wh3.width === 1024 && wh3.height === 1024, '写坏了退回 1024 方图');
  check(comfy.sizeToWH('auto').width === 1024 && comfy.parseSize('auto') === null, 'size=auto 当成「没指定」');

  // 图生图靠图片字节认比例
  const pngBytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBytes, 0);
  pngBytes.writeUInt32BE(1600, 16);
  pngBytes.writeUInt32BE(1200, 20);
  const pngDim = comfy.imageSize(pngBytes);
  check(pngDim?.width === 1600 && pngDim?.height === 1200, 'PNG 能从字节里读出宽高', JSON.stringify(pngDim));

  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0x38, 0x07, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const jpegDim = comfy.imageSize(jpegBytes);
  check(jpegDim?.width === 1920 && jpegDim?.height === 1080, 'JPEG 能走到 SOF0 读出宽高', JSON.stringify(jpegDim));

  const webpBytes = Buffer.alloc(30);
  webpBytes.write('RIFF', 0, 'latin1');
  webpBytes.write('WEBP', 8, 'latin1');
  webpBytes.write('VP8X', 12, 'latin1');
  webpBytes[24] = 0x7f; // 128-1
  webpBytes[27] = 0x5f; // 96-1
  const webpDim = comfy.imageSize(webpBytes);
  check(webpDim?.width === 128 && webpDim?.height === 96, 'WebP(VP8X) 能读出宽高', JSON.stringify(webpDim));
  check(comfy.imageSize(Buffer.from('not an image at all, really not')) === null, '认不出来就返回 null');

  const fitted = comfy.fitSize({ width: 1600, height: 1200 });
  check(fitted.width === 1536 && fitted.height === 1152, '比例不变、最长边压到 1536', JSON.stringify(fitted));
  const smallFit = comfy.fitSize({ width: 800, height: 600 });
  check(smallFit.width === 800 && smallFit.height === 600, '小图不放大', JSON.stringify(smallFit));
  check(comfy.imageToSize(pngBytes, '512x512') === '512x512', '图生图给了尺寸就用给的');
  check(comfy.imageToSize(pngBytes, '') === '1536x1152', '图生图没给尺寸就跟参考图比例');
  check(comfy.imageToSize(Buffer.from('nope, definitely not an image'), '') === '', '认不出图就不猜');

  // 尺寸还能写比例 / 常用别名
  const ratio169 = comfy.parseSize('16:9');
  check(ratio169?.width === 1344 && ratio169?.height === 768, '比例 16:9 换成对齐好的 1344x768', JSON.stringify(ratio169));
  const portrait = comfy.parseSize('竖图');
  check(portrait?.width === 864 && portrait?.height === 1152, '「竖图」按 3:4 出 864x1152', JSON.stringify(portrait));
  check(comfy.parseSize('Square')?.width === 1024, '别名不分大小写（Square）');
  const oddRatio = comfy.parseSize('7:5');
  check(oddRatio?.width === 1216 && oddRatio?.height % 16 === 0, '少见比例按面积反推再对齐', JSON.stringify(oddRatio));
  check(comfy.imageToSize(pngBytes, '4:3') === '1152x864', '图生图指定比例就按比例，不再跟原图');
  check(
    comfy.imageToSize(pngBytes, 'auto') === '1536x1152',
    'size=auto 时图生图按参考图比例（旧配置里写的 auto 不会再压成方图）',
    comfy.imageToSize(pngBytes, 'auto'),
  );
  const wf43 = comfy.img2ImgWorkflow({ ckpt: 'ck.safetensors', prompt: '猫', image: 'up.png', size: '4:3' });
  check(wf43['11'].inputs.width === 1152 && wf43['11'].inputs.height === 864, '比例尺寸真的进了 ImageScale', JSON.stringify(wf43['11'].inputs));

  const loras = comfy.parseLoras(['add_detail:0.6', { name: 'x.safetensors', strength: 0.4 }]);
  check(loras.length === 2 && loras[0].strength === 0.6 && loras[1].strength === 0.4, 'LoRA 两种写法都认', JSON.stringify(loras));

  const wf = comfy.txt2ImgWorkflow({ ckpt: 'ck.safetensors', prompt: '猫', size: '512x512', loras: ['l.safetensors:0.5'], seed: 7 });
  check(wf['4'].class_type === 'CheckpointLoaderSimple' && wf['4'].inputs.ckpt_name === 'ck.safetensors', '文生图工作流带 ckpt');
  check(wf['20']?.class_type === 'LoraLoader' && wf['3'].inputs.model[0] === '20', 'LoRA 串进 KSampler 的 model');
  check(wf['6'].inputs.text === '猫' && wf['3'].inputs.seed === 7 && wf['5'].inputs.width === 512, '提示词 / 种子 / 尺寸进了节点');
  const wf2 = comfy.img2ImgWorkflow({ ckpt: 'ck.safetensors', prompt: '猫', image: 'uploaded.png', denoise: 0.5 });
  check(wf2['10'].class_type === 'LoadImage' && wf2['10'].inputs.image === 'uploaded.png', '改图工作流读上传的图');
  check(wf2['3'].inputs.denoise === 0.5, 'denoise 透传到 KSampler');

  // 裸 UNet 三件套（Anima、Flux 这类不是 all-in-one 的模型）
  const wfU = comfy.unetTxt2ImgWorkflow({
    unet: 'anima-base-v1.0.safetensors',
    textEncoder: 'qwen_3_06b_base.safetensors',
    textEncoderType: 'qwen_image',
    vaeName: 'qwen_image_vae.safetensors',
    prompt: '猫',
    seed: 5,
    loras: ['zoda.safetensors:0.9'],
  });
  check(wfU['1'].class_type === 'UNETLoader' && wfU['1'].inputs.unet_name === 'anima-base-v1.0.safetensors', '裸 UNet 工作流用 UNETLoader 装 unet');
  check(wfU['2'].class_type === 'CLIPLoader' && wfU['2'].inputs.clip_name === 'qwen_3_06b_base.safetensors' && wfU['2'].inputs.type === 'qwen_image', '裸 UNet 工作流带文本编码器与类型');
  check(wfU['3'].class_type === 'VAELoader' && wfU['3'].inputs.vae_name === 'qwen_image_vae.safetensors', '裸 UNet 工作流带 VAE');
  check(wfU['20']?.class_type === 'LoraLoaderModelOnly' && wfU['8'].inputs.model[0] === '20', '裸 UNet 的 LoRA 用 LoraLoaderModelOnly 串在 model 上');
  check(wfU['5'].inputs.clip[0] === '2' && !wfU['20'].inputs.clip, '裸 UNet 的 LoRA 不动文本编码器（没有 CLIP 那一半）');
  const wfU2 = comfy.unetImg2ImgWorkflow({ unet: 'u.safetensors', textEncoder: 'c.safetensors', vaeName: 'v.safetensors', prompt: '改', image: 'up.png', denoise: 0.45 });
  check(wfU2['10'].class_type === 'LoadImage' && wfU2['12'].class_type === 'VAEEncode' && wfU2['8'].inputs.denoise === 0.45, '裸 UNet 的改图走 LoadImage → VAEEncode → 图生图');
  check(comfy.WORKFLOW_VARS.includes('prompt') && comfy.WORKFLOW_VARS.includes('seed'), '自定义模板的占位符清单里有 prompt / seed');
  const applied = comfy.applyVars({ a: '{{prompt}}', b: ['{{seed}}', 3], c: 'x {{ nope }} y' }, { prompt: '猫', seed: 42 });
  check(applied.a === '猫' && applied.b[0] === 42 && applied.c === 'x {{ nope }} y', '模板变量替换：认识的换成值、不认识的留着', JSON.stringify(applied));

  // 自定义工作流：整份 API JSON 贴进来
  const wfRaw = {
    3: { class_type: 'KSampler', inputs: { seed: '{{seed}}', steps: '{{steps}}', positive: ['5', 0] } },
    5: { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
  };
  const nw = comfy.normalizeWorkflow(JSON.stringify(wfRaw));
  check(!nw.error && nw.workflow?.['3']?.inputs.seed === '{{seed}}', '自定义工作流：字符串 JSON 能收下且原样保留占位符', nw.error);
  check(nw.warnings.length === 0, '自定义工作流：占位符都认识时不报警', JSON.stringify(nw.warnings));
  const nwWrapped = comfy.normalizeWorkflow({ prompt: wfRaw, client_id: 'abc' });
  check(!nwWrapped.error && nwWrapped.workflow?.['5'], '自定义工作流：{prompt:{…}, client_id} 这种外壳会自动剥掉', nwWrapped.error);
  const nwUi = comfy.normalizeWorkflow({ nodes: [], links: [] });
  check(/界面格式|Save \(API Format\)/.test(nwUi.error), '自定义工作流：界面格式（nodes/links）直接拒，并告诉去哪另存', nwUi.error);
  check(/class_type/.test(comfy.normalizeWorkflow({ 1: { inputs: {} } }).error), '自定义工作流：缺 class_type 报错');
  check(/不是数组/.test(comfy.normalizeWorkflow([]).error), '自定义工作流：最外层是数组报错');
  const nwAlias = comfy.normalizeWorkflow({ 1: { class_type: 'KSampler', inputs: { text: '{{promptText}}' } } });
  check(nwAlias.warnings.some((w) => w.includes('promptText') && w.includes('prompt')), '自定义工作流：不认识的占位符给出最接近的名字', JSON.stringify(nwAlias.warnings));
  const nwBadLink = comfy.normalizeWorkflow({ 1: { class_type: 'KSampler', inputs: { model: ['9', 0] } } });
  check(nwBadLink.warnings.some((w) => w.includes('9')), '自定义工作流：连线指向不存在的节点会提醒', JSON.stringify(nwBadLink.warnings));
  const nwEmpty = comfy.normalizeWorkflow({ 1: { class_type: 'PreviewImage', inputs: {} } });
  check(nwEmpty.warnings.some((w) => w.includes('{{')), '自定义工作流：没有任何占位符会提醒（全用模板里写死的值）', JSON.stringify(nwEmpty.warnings));
  const stats = comfy.workflowStats(nw.workflow);
  check(stats.nodes === 2 && stats.samplers === 1, '自定义工作流：统计节点数与采样器数', JSON.stringify(stats));

  section('ComfyUI 整条链路（stub fetch）');
  const comfyCalls = [];
  // 一张 1600×1200 的「PNG」：图生图该照着它的比例出图，不该拉成方图。
  const comfyPng = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(comfyPng, 0);
  comfyPng.writeUInt32BE(1600, 16);
  comfyPng.writeUInt32BE(1200, 20);
  const stubComfy = (overrides = {}) => {
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(String(url));
      comfyCalls.push({ path: u.pathname, method: init.method ?? 'GET', body: init.body ?? null });
      if (u.pathname.endsWith('/prompt') && init.method === 'POST') {
        return overrides.prompt ? overrides.prompt(init) : jsonResponse({ prompt_id: 'p-1', number: 1 });
      }
      if (u.pathname.startsWith('/history/')) {
        if (overrides.history) return overrides.history();
        return jsonResponse({
          'p-1': { status: { status_str: 'success', completed: true }, outputs: { 9: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } },
        });
      }
      if (u.pathname.endsWith('/view')) return new Response(comfyPng, { status: 200, headers: { 'content-type': 'image/png' } });
      if (u.pathname.endsWith('/upload/image')) return jsonResponse({ name: 'uploaded.png', subfolder: '' });
      return new Response('nope', { status: 404 });
    };
  };
  try {
    stubComfy();
    const drawn = await comfy.comfyDraw({ baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', prompt: '猫', size: '512x512', seed: 1, timeoutMs: 5000 });
    check(drawn.bytes.equals(comfyPng) && drawn.mime === 'image/png' && drawn.promptId === 'p-1', '提交 → 等 → 取图整条走通', `${drawn.promptId}`);
    check(drawn.size === '512x512', '结果里带实际出的尺寸（作品页按它记）', drawn.size);
    check(comfyCalls.some((c) => c.path === '/prompt' && c.method === 'POST'), '提交走 POST /prompt');
    check(comfyCalls.some((c) => c.path.startsWith('/history/')), '等结果查 /history/<id>');
    check(comfyCalls.some((c) => c.path === '/view'), '取图走 /view');

    comfyCalls.length = 0;
    const edited = await comfy.comfyEdit({ baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', prompt: '改成水彩', image: comfyPng, mime: 'image/png', timeoutMs: 8000 });
    check(edited.bytes.equals(comfyPng), '改图：上传 → 提交 → 取图');
    check(comfyCalls.some((c) => c.path === '/upload/image'), '改图先传到 input/');
    const editWf = JSON.parse(comfyCalls.filter((c) => c.path === '/prompt').at(-1).body).prompt;
    check(
      editWf['11']?.inputs?.width === 1536 && editWf['11']?.inputs?.height === 1152,
      '图生图没给尺寸时按参考图比例缩到 1536 以内，不拉成方图',
      JSON.stringify(editWf['11']?.inputs),
    );
    check(
      editWf['10']?.class_type === 'LoadImage' && editWf['12']?.class_type === 'VAEEncode',
      '图生图是 LoadImage → VAEEncode → KSampler',
      Object.values(editWf).map((n) => n.class_type).join(','),
    );

    comfyCalls.length = 0;
    const editedSized = await comfy.comfyEdit({ baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', prompt: '改成水彩', image: comfyPng, mime: 'image/png', size: '768x768', timeoutMs: 8000 });
    const sizedWf = JSON.parse(comfyCalls.filter((c) => c.path === '/prompt').at(-1).body).prompt;
    check(
      editedSized.bytes.length > 0 && sizedWf['11'].inputs.width === 768 && sizedWf['11'].inputs.height === 768,
      '图生图给了尺寸就听给的',
      JSON.stringify(sizedWf['11'].inputs),
    );

    // 旧配置里 `size: "auto"` 会被带进每一档——不能再把图生图压成方图
    comfyCalls.length = 0;
    await comfy.comfyEdit({ baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', prompt: '改成水彩', image: comfyPng, mime: 'image/png', size: 'auto', timeoutMs: 8000 });
    const autoWf = JSON.parse(comfyCalls.filter((c) => c.path === '/prompt').at(-1).body).prompt;
    check(
      autoWf['11'].inputs.width === 1536 && autoWf['11'].inputs.height === 1152,
      'size=auto 的图生图跟参考图比例（1600×1200 → 1536×1152）',
      JSON.stringify(autoWf['11'].inputs),
    );

    comfyCalls.length = 0;
    const editedRatio = await comfy.comfyEdit({ baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', prompt: '改成水彩', image: comfyPng, mime: 'image/png', size: '16:9', timeoutMs: 8000 });
    const ratioWf = JSON.parse(comfyCalls.filter((c) => c.path === '/prompt').at(-1).body).prompt;
    check(
      editedRatio.size === '1344x768' && ratioWf['11'].inputs.width === 1344 && ratioWf['11'].inputs.height === 768,
      '图生图写比例 16:9 按比例出图',
      `${editedRatio.size} / ${JSON.stringify(ratioWf['11'].inputs)}`,
    );

    comfyCalls.length = 0;
    await comfy.comfyEdit({
      baseUrl: 'http://comfy.test',
      unet: 'anima-base-v1.0.safetensors',
      textEncoder: 'qwen_3_06b_base.safetensors',
      textEncoderType: 'qwen_image',
      vaeName: 'qwen_image_vae.safetensors',
      prompt: '改成水彩',
      image: comfyPng,
      mime: 'image/png',
      denoise: 0.45,
      timeoutMs: 8000,
    });
    const unetEditWf = JSON.parse(comfyCalls.filter((c) => c.path === '/prompt').at(-1).body).prompt;
    check(
      unetEditWf['1']?.class_type === 'UNETLoader'
        && unetEditWf['10']?.class_type === 'LoadImage'
        && unetEditWf['12']?.class_type === 'VAEEncode'
        && unetEditWf['8']?.class_type === 'KSampler'
        && unetEditWf['8']?.inputs?.denoise === 0.45,
      '裸 UNet 也能图生图（UNETLoader + LoadImage + denoise）',
      Object.values(unetEditWf).map((n) => n.class_type).join(','),
    );

    // 多图：内置的图生图只带得动一张，多张时要说清「这档得写自定义工作流」。
    stubComfy();
    comfyCalls.length = 0;
    let manyErr = null;
    try {
      await comfy.comfyEdit({ baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', prompt: '合在一起', images: [comfyPng, comfyPng], timeoutMs: 8000 });
    } catch (err) {
      manyErr = err;
    }
    check(
      manyErr?.status === 400 && String(manyErr.message).includes('自定义工作流'),
      '本地这档不吃多图时报错直接指路「自定义工作流」',
      String(manyErr?.message),
    );

    // 自定义工作流吃多图：{{image1}}/{{image2}} 各换成上传后的文件名，图传两次。
    comfyCalls.length = 0;
    const wfMulti = {
      1: { class_type: 'LoadImage', inputs: { image: '{{image1}}' } },
      2: { class_type: 'LoadImage', inputs: { image: '{{image2}}' } },
      3: { class_type: 'ImageBatch', inputs: { image1: ['1', 0], image2: ['2', 0] } },
      4: { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: '{{prefix}}' } },
    };
    const multiComfy = await comfy.comfyEdit({
      baseUrl: 'http://comfy.test',
      prompt: '合在一起',
      images: [comfyPng, comfyPng],
      workflow: wfMulti,
      timeoutMs: 8000,
    });
    check(multiComfy.bytes.equals(comfyPng), '自定义工作流 + 两张参考图能出图');
    check(comfyCalls.filter((c) => c.path === '/upload/image').length === 2, '两张参考图都先上传到 input/');
    const multiWf = JSON.parse(comfyCalls.filter((c) => c.path === '/prompt').at(-1).body).prompt;
    check(!JSON.stringify(multiWf).includes('{{'), '提交前占位符全部换掉了', JSON.stringify(multiWf['1']));
    check(multiWf['1'].inputs.image === 'uploaded.png' && multiWf['2'].inputs.image === 'uploaded.png', '两处 LoadImage 都换成了上传后的文件名');

    // 一份工作流兼出图与改图：{{hasImage}} 必须是真布尔，才能直接接 ComfySwitchNode 的 switch。
    const wfBoth = {
      1: { class_type: 'LoadImage', inputs: { image: '{{image1}}' } },
      2: { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
      3: { class_type: 'VAEEncode', inputs: { pixels: ['1', 0], vae: ['9', 0] } },
      4: { class_type: 'ComfySwitchNode', inputs: { switch: '{{hasImage}}', on_false: ['2', 0], on_true: ['3', 0] } },
      5: { class_type: 'KSampler', inputs: { model: ['9', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['4', 0], seed: '{{seed}}', steps: '{{steps}}', cfg: '{{cfg}}', sampler_name: '{{sampler}}', scheduler: '{{scheduler}}', denoise: '{{denoise}}' } },
      6: { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['9', 0] } },
      7: { class_type: 'CLIPTextEncode', inputs: { text: '{{negative}}', clip: ['9', 0] } },
      8: { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: '{{prefix}}' } },
      9: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{ckpt}}' } },
    };
    check(comfy.WORKFLOW_VARS.includes('hasImage') && comfy.WORKFLOW_VARS.includes('mode'), '占位符表里有 hasImage / mode');
    check(
      comfy.applyVars({ s: '{{hasImage}}' }, { hasImage: false }).s === false
        && comfy.applyVars({ s: '{{hasImage}}' }, { hasImage: true }).s === true,
      '整串占位符保留布尔类型（false 不是 "false" 字符串）',
    );
    check(comfy.applyVars({ s: '模式={{mode}}' }, { mode: 'img2img' }).s === '模式=img2img', 'mode 占位符按字符串拼进去');

    comfyCalls.length = 0;
    await comfy.comfyDraw({ baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', prompt: '鲸鱼', workflow: wfBoth, timeoutMs: 8000 });
    const drawBoth = JSON.parse(comfyCalls.filter((c) => c.path === '/prompt').at(-1).body).prompt;
    check(drawBoth['4'].inputs.switch === false, '出图时 {{hasImage}} 是 false（走 on_false 那条空 latent）', String(drawBoth['4'].inputs.switch));
    check(drawBoth['5'].inputs.denoise === 1, '出图 + {{denoise}}：默认 1，不再是 0.6', String(drawBoth['5'].inputs.denoise));

    comfyCalls.length = 0;
    await comfy.comfyEdit({ baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', prompt: '改成水彩', image: comfyPng, mime: 'image/png', workflow: wfBoth, timeoutMs: 8000 });
    const editBoth = JSON.parse(comfyCalls.filter((c) => c.path === '/prompt').at(-1).body).prompt;
    check(
      editBoth['4'].inputs.switch === true && editBoth['1'].inputs.image === 'uploaded.png',
      '改图时 {{hasImage}} 是 true，LoadImage 也换成了上传后的文件名',
      `${editBoth['4'].inputs.switch} / ${editBoth['1'].inputs.image}`,
    );

    stubComfy({ prompt: () => jsonResponse({ error: { type: 'invalid_prompt' }, node_errors: { 4: { errors: [{ message: 'ckpt_name not in list' }] } } }, 400) });
    let comfyErr = null;
    try {
      await comfy.comfyDraw({ baseUrl: 'http://comfy.test', ckpt: 'nope.safetensors', prompt: '猫', timeoutMs: 5000 });
    } catch (err) {
      comfyErr = err;
    }
    check(comfyErr?.status === 400 && String(comfyErr.message).includes('ckpt_name'), 'ComfyUI 拒绝时带上原话与状态码', String(comfyErr?.message));

    // 「文件放错目录 / 名字不对」这类最常踩的坑：要把可用清单和该放的目录说出来。
    const notInList = {
      error: { type: 'invalid_prompt', message: 'Prompt outputs failed validation' },
      node_errors: {
        1: {
          errors: [
            {
              type: 'value_not_in_list',
              message: 'Value not in list',
              details: "unet_name: 'anima-turbo-v1.1.safetensors' not in ['anima-base-v1.0.safetensors']",
              extra_info: {
                input_name: 'unet_name',
                received_value: 'anima-turbo-v1.1.safetensors',
                input_config: [['anima-base-v1.0.safetensors', 'anima-turbo-v1.1.safetensors']],
              },
            },
          ],
          class_type: 'UNETLoader',
          dependent_outputs: [13],
        },
      },
    };
    const explained = comfy.explainNodeErrors(notInList) ?? '';
    check(
      explained.includes('unet_name') && explained.includes('anima-turbo-v1.1.safetensors') && explained.includes('diffusion_models'),
      '「文件不在列表里」要说清是哪个字段、它认哪些、该放哪个目录',
      explained,
    );
    check(explained.includes('anima-base-v1.0.safetensors'), '报错里列出 ComfyUI 现有可用的名字', explained);
    check(comfy.explainNodeErrors({ prompt_id: 'x' }) === null, '没有节点错误时不瞎编');

    const clipInvalid = String(comfy.explainExecError('ERROR: clip input is invalid: None'));
    check(
      clipInvalid.includes('裸模型') && clipInvalid.includes('diffusion_models') && clipInvalid.includes('qwen_3_06b_base'),
      'checkpoint 里没有 CLIP/VAE 时说清「是裸模型、改用三件套、文件要放对目录」',
      clipInvalid,
    );
    check(
      String(comfy.explainExecError('No VAE weights detected, VAE not initalized.')).includes('三件套'),
      '只缺 VAE 的那半句也能认出来',
    );
    check(String(comfy.explainExecError('CUDA out of memory. Tried to allocate 2.00 GiB')).includes('显存'), '显存不足单独给提示');
    check(comfy.explainExecError('Prompt outputs failed validation') === '', '认不出的报错不乱翻译');

    stubComfy({
      history: () =>
        jsonResponse({
          'p-1': {
            status: {
              status_str: 'error',
              completed: false,
              messages: [['execution_error', { exception_message: 'ERROR: clip input is invalid: None' }]],
            },
            outputs: {},
          },
        }),
    });
    let bareModelErr = null;
    try {
      await comfy.comfyDraw({ baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', prompt: '猫', size: '512x512', seed: 1, timeoutMs: 5000 });
    } catch (err) {
      bareModelErr = err;
    }
    check(
      bareModelErr?.status === 400 && String(bareModelErr.message).includes('裸模型'),
      '执行阶段的报错同样翻成人话再交给工具回执',
      String(bareModelErr?.message),
    );

    stubComfy({ prompt: () => jsonResponse(notInList, 400) });
    let notListedErr = null;
    try {
      await comfy.comfyDraw({ baseUrl: 'http://comfy.test', unet: 'anima-turbo-v1.1.safetensors', prompt: '猫', timeoutMs: 5000 });
    } catch (err) {
      notListedErr = err;
    }
    check(
      notListedErr?.status === 400 && String(notListedErr.message).includes('diffusion_models'),
      '这条提示会跟着报错一起交给工具回执',
      String(notListedErr?.message),
    );

    comfyCalls.length = 0;
    const probed = await comfy.probe('http://comfy.test', { timeoutMs: 3000 });
    check(probed.ok === false && String(probed.error).includes('404'), '探活失败要说清原因', JSON.stringify(probed));

    // 一次性问清装了哪些模型文件（探活用它核对名字对不对）
    globalThis.fetch = async (url) => {
      const u = new URL(String(url));
      if (u.pathname.startsWith('/object_info')) {
        return jsonResponse({
          CheckpointLoaderSimple: { input: { required: { ckpt_name: [['sd_xl_base_1.0.safetensors', 'juggernaut.safetensors']] } } },
          UNETLoader: { input: { required: { unet_name: [['anima-base-v1.0.safetensors']] } } },
          CLIPLoader: { input: { required: { clip_name: [['qwen_3_06b_base.safetensors']] } } },
          VAELoader: { input: { required: { vae_name: [['qwen_image_vae.safetensors']] } } },
        });
      }
      return new Response('nope', { status: 404 });
    };
    const listed = await comfy.listModels('http://comfy.test', { timeoutMs: 3000 });
    check(
      listed.checkpoints.length === 2 && listed.unets[0] === 'anima-base-v1.0.safetensors'
        && listed.textEncoders[0] === 'qwen_3_06b_base.safetensors' && listed.vaes[0] === 'qwen_image_vae.safetensors',
      'listModels 一次问清 checkpoint / UNet / 文本编码器 / VAE 四类文件',
      JSON.stringify(listed),
    );
    globalThis.fetch = async () => new Response('nope', { status: 404 });
    const listedNone = await comfy.listModels('http://comfy.test', { timeoutMs: 2000 });
    check(listedNone.checkpoints.length === 0 && listedNone.unets.length === 0, '拿不到清单就返回空，不报错', JSON.stringify(listedNone));
  } finally {
    globalThis.fetch = realFetch;
  }

  section('模型链编辑器（面板）');
  const chainEnv = makeEnv(world, 'status');
  bundle.panels.status.mount(chainEnv.ctx);
  await tick(30);
  const chainRoot = chainEnv.root;
  const chainRowsOf = () => findAll(chainRoot, (el) => String(el.className).split(/\s+/).includes('iw-chainrow'));
  const chainInputsOf = (row) => findAll(row, (el) => el.tagName === 'INPUT');
  const chainNameOf = (row) => chainInputsOf(row)[0]?.value;
  const chainKindOfRow = (row) => findAll(row, (el) => el.tagName === 'SELECT')[0];

  check(!!findByText(chainRoot, '＋ 本地 ComfyUI'), '有「＋ 本地 ComfyUI」按钮');
  check(!!findByText(chainRoot, '＋ 云端接口'), '有「＋ 云端接口」按钮');
  check(!findByText(chainRoot, '用下面的单档配置生成一档'), '「用下面的单档配置生成一档」按钮已去掉');
  check(!!findByText(chainRoot, '高级：JSON'), '有「高级：JSON」入口');
  check(chainRowsOf().length === 0, '没配链时不画行', String(chainRowsOf().length));

  // 「高级：JSON」空着打开时给一份现成范例（本地 ComfyUI 带 LoRA + 云端各一档）
  const exampleEnv = makeEnv(world, 'status');
  bundle.panels.status.mount(exampleEnv.ctx);
  await tick(30);
  const exRoot = exampleEnv.root;
  const exRowsOf = () => findAll(exRoot, (el) => String(el.className).split(/\s+/).includes('iw-chainrow'));
  const exTextarea = () => findAll(exRoot, (el) => el.tagName === 'TEXTAREA')[0];
  findByText(exRoot, '高级：JSON')?.click();
  await tick(30);
  const exValue = String(exTextarea()?.value ?? '');
  check(
    exValue.includes('"preset": "comfyui"') && exValue.includes('"loras"'),
    '空链打开「高级：JSON」自带本地 ComfyUI + LoRA 的范例',
    exValue.slice(0, 120),
  );
  check(
    exValue.includes('sd_xl_base_1.0.safetensors') && exValue.includes('"preset": "openai"'),
    '范例里既有 ckpt / 采样参数，也有云端一档',
    exValue.slice(0, 120),
  );
  findByText(exRoot, '应用 JSON')?.click();
  await tick(30);
  check(exRowsOf().length === 2, '范例「应用 JSON」后变成两档', String(exRowsOf().length));
  check(
    exampleEnv.state.toasts.some((t) => t.text.includes('JSON 已读进来')),
    '应用范例有提示（还没写进配置）',
    JSON.stringify(exampleEnv.state.toasts.map((t) => t.text)),
  );
  findByText(exRoot, '保存模型链')?.click();
  await tick(40);
  let exSaved = null;
  try {
    exSaved = JSON.parse(exampleEnv.state.configWrites[0]?.values?.['worlds.image.models'] ?? '');
  } catch {
    exSaved = null;
  }
  check(
    Array.isArray(exSaved) && Array.isArray(exSaved[0]?.loras) && exSaved[0].loras.some((it) => String(JSON.stringify(it)).includes('add_detail')),
    '范例里的 loras（含简写与对象写法）原样存进配置',
    JSON.stringify(exSaved?.[0]?.loras),
  );

  findByText(chainRoot, '＋ 本地 ComfyUI')?.click();
  await tick(30);
  check(chainRowsOf().length === 1, '点一下多出一档', String(chainRowsOf().length));
  check(chainInputsOf(chainRowsOf()[0]).length === 3, '一行有名称 / 地址 / ckpt 三个输入框', String(chainInputsOf(chainRowsOf()[0]).length));
  check(chainKindOfRow(chainRowsOf()[0])?.value === 'comfyui', '默认就是本地 ComfyUI 档', chainKindOfRow(chainRowsOf()[0])?.value);

  let rowInputs = chainInputsOf(chainRowsOf()[0]);
  rowInputs[1].value = 'http://127.0.0.1:8188';
  fire(rowInputs[1], 'input');
  rowInputs[2].value = 'sd_xl_base_1.0.safetensors';
  fire(rowInputs[2], 'input');
  findByText(chainRoot, '保存模型链')?.click();
  await tick(40);
  const chainWrite = chainEnv.state.configWrites[0];
  check(chainWrite?.groupId === 'world:image', '保存写的是 world:image 配置组', JSON.stringify(chainEnv.state.configWrites.map((w) => w.groupId)));
  let savedChain = null;
  try {
    savedChain = JSON.parse(chainWrite?.values?.['worlds.image.models'] ?? '');
  } catch {
    savedChain = null;
  }
  check(
    Array.isArray(savedChain) && savedChain[0]?.preset === 'comfyui' && savedChain[0]?.ckpt === 'sd_xl_base_1.0.safetensors',
    '存进去的还是标准 models JSON（面板只是换了编辑方式）',
    JSON.stringify(savedChain),
  );

  // 保存后重新读配置，再加一档云端，验证排序按钮
  findByText(chainRoot, '＋ 云端接口')?.click();
  await tick(30);
  check(chainRowsOf().length === 1, '保存后链重新从配置读回来，再加云端还是一档', String(chainRowsOf().length));
  check(!findByText(chainRowsOf()[0], '高级参数'), '云端档没有「高级参数」按钮');
  const cloudInputs = chainInputsOf(chainRowsOf()[0]);
  cloudInputs[1].value = 'https://api.openai.com/v1';
  fire(cloudInputs[1], 'input');
  cloudInputs[2].value = 'gpt-image-1';
  fire(cloudInputs[2], 'input');

  findByText(chainRoot, '＋ 本地 ComfyUI')?.click();
  await tick(30);
  check(chainRowsOf().length === 2, '两档并排', String(chainRowsOf().length));
  const orderBefore = chainRowsOf().map(chainNameOf).join(',');
  findByText(chainRowsOf()[0], '下移')?.click();
  await tick(30);
  const orderAfter = chainRowsOf().map(chainNameOf).join(',');
  check(orderAfter === 'local,cloud' && orderBefore === 'cloud,local', '「下移」把两档换了位置', `${orderBefore} → ${orderAfter}`);

  // 「高级参数」：只有本地 ComfyUI 档有，能加多行 LoRA 与采样参数
  const comfyRow = chainRowsOf().find((row) => chainKindOfRow(row)?.value === 'comfyui');
  const comfyInputs = chainInputsOf(comfyRow);
  comfyInputs[2].value = 'sd_xl_base_1.0.safetensors';
  fire(comfyInputs[2], 'input');
  check(!!findByText(comfyRow, '高级参数'), '本地 ComfyUI 档有「高级参数」按钮');
  findByText(comfyRow, '高级参数')?.click();
  await tick(30);
  const advBox = findAll(chainRoot, (el) => String(el.className).split(/\s+/).includes('iw-chainadv'))[0];
  check(!!advBox, '点「高级参数」展开高级面板');
  check(!!findByText(advBox, '还没加 LoRA；只用 checkpoint 出图就留空。'), '高级面板里先说清「没有 LoRA」');
  const advNumInputs = advBox ? findAll(advBox, (el) => el.tagName === 'INPUT') : [];
  check(
    ['25', '7', '0.4'].every((ph) => advNumInputs.some((el) => el.placeholder === ph)),
    '高级面板里有 steps / cfg / denoise 三个数字框',
    JSON.stringify(advNumInputs.map((el) => el.placeholder)),
  );
  check(advBox ? findAll(advBox, (el) => el.tagName === 'SELECT').length === 3 : false, '高级面板里有采样器 / 调度器 / 编码器类型三个下拉');
  check(advBox ? findAll(advBox, (el) => el.tagName === 'TEXTAREA').length === 1 : false, '高级面板里有负面提示词输入区');
  check(
    advBox ? findAll(advBox, (el) => String(el.className).split(/\s+/).includes('iw-sub')).some((el) => el.textContent.includes('denoise 只影响')) : false,
    '高级面板说明了 denoise 只影响改图、要接 {{denoise}}',
    advBox ? findAll(advBox, (el) => String(el.className).split(/\s+/).includes('iw-sub')).map((el) => el.textContent).join(' | ') : '',
  );

  findByText(advBox, '＋ LoRA')?.click();
  await tick(30);
  const loraRows = findAll(advBox, (el) => String(el.className).split(/\s+/).includes('iw-lorarow'));
  check(loraRows.length === 1, '「＋ LoRA」加出一行', String(loraRows.length));
  const loraInputs = findAll(loraRows[0], (el) => el.tagName === 'INPUT');
  check(loraInputs.length === 3, '一行 LoRA 是 文件名 / 强度 / CLIP 强度', String(loraInputs.length));
  loraInputs[0].value = 'add_detail.safetensors';
  fire(loraInputs[0], 'input');
  loraInputs[1].value = '0.6';
  fire(loraInputs[1], 'input');
  loraInputs[2].value = '0.3';
  fire(loraInputs[2], 'input');

  findByText(advBox, '＋ LoRA')?.click();
  await tick(30);
  check(findAll(advBox, (el) => String(el.className).split(/\s+/).includes('iw-lorarow')).length === 2, '能加第二行 LoRA', String(findAll(advBox, (el) => String(el.className).split(/\s+/).includes('iw-lorarow')).length));

  const advInputs = findAll(advBox, (el) => el.tagName === 'INPUT');
  const stepsInput = advInputs.find((el) => el.placeholder === '25');
  const cfgInput = advInputs.find((el) => el.placeholder === '7');
  const denoiseInput = advInputs.find((el) => el.placeholder === '0.4');
  stepsInput.value = '32';
  fire(stepsInput, 'input');
  cfgInput.value = '6.5';
  fire(cfgInput, 'input');
  denoiseInput.value = '0.55';
  fire(denoiseInput, 'input');
  const negArea = findAll(advBox, (el) => el.tagName === 'TEXTAREA')[0];
  negArea.value = 'lowres, watermark';
  fire(negArea, 'input');
  const samplerSel = findAll(advBox, (el) => el.tagName === 'SELECT')[0];
  samplerSel.value = 'dpmpp_2m';
  fire(samplerSel, 'change');

  // 裸 UNet 三件套（Anima、Flux 这类）：高级参数里填三个文件名 + 编码器类型
  const advAllInputs = findAll(advBox, (el) => el.tagName === 'INPUT');
  const byPh = (ph) => advAllInputs.find((el) => el.placeholder === ph);
  const unetInput = byPh('anima-base-v1.0.safetensors');
  const teInput = byPh('qwen_3_06b_base.safetensors');
  const vaeInput = byPh('qwen_image_vae.safetensors');
  check(!!unetInput && !!teInput && !!vaeInput, '高级面板里有 UNet / 文本编码器 / VAE 三个输入框', JSON.stringify(advAllInputs.map((el) => el.placeholder)));
  check(!!findByText(advBox, '模型文件'), '高级面板里有「模型文件」一节');
  unetInput.value = 'anima-base-v1.0.safetensors';
  fire(unetInput, 'input');
  teInput.value = 'qwen_3_06b_base.safetensors';
  fire(teInput, 'input');
  vaeInput.value = 'qwen_image_vae.safetensors';
  fire(vaeInput, 'input');
  const advSelects = findAll(advBox, (el) => el.tagName === 'SELECT');
  const teTypeSel = advSelects[2];
  check(advSelects.length === 3 && teTypeSel?.value === 'stable_diffusion', '第三个下拉是编码器类型，默认 stable_diffusion', JSON.stringify(advSelects.map((el) => el.value)));
  teTypeSel.value = 'qwen_image';
  fire(teTypeSel, 'change');

  findByText(chainRoot, '保存模型链')?.click();
  await tick(40);
  let advSaved = null;
  try {
    advSaved = JSON.parse(chainEnv.state.configWrites.at(-1)?.values?.['worlds.image.models'] ?? '');
  } catch {
    advSaved = null;
  }
  const advEntry = Array.isArray(advSaved) ? advSaved.find((it) => it.preset === 'comfyui') : null;
  check(
    Array.isArray(advEntry?.loras) && advEntry.loras.length === 1
      && advEntry.loras[0]?.name === 'add_detail.safetensors'
      && advEntry.loras[0]?.strength === 0.6
      && advEntry.loras[0]?.clipStrength === 0.3,
    'LoRA 行写进 loras（没文件名的第二行被丢掉）',
    JSON.stringify(advEntry?.loras),
  );
  check(
    advEntry?.steps === 32 && advEntry?.cfg === 6.5 && advEntry?.denoise === 0.55
      && advEntry?.negative === 'lowres, watermark' && advEntry?.sampler === 'dpmpp_2m',
    'steps / cfg / denoise / negative / sampler 都存进了那一档',
    JSON.stringify({ steps: advEntry?.steps, cfg: advEntry?.cfg, denoise: advEntry?.denoise, negative: advEntry?.negative, sampler: advEntry?.sampler }),
  );
  check(
    advEntry?.unet === 'anima-base-v1.0.safetensors'
      && advEntry?.textEncoder === 'qwen_3_06b_base.safetensors'
      && advEntry?.textEncoderType === 'qwen_image'
      && advEntry?.vaeName === 'qwen_image_vae.safetensors',
    '裸 UNet 三件套与编码器类型也存进那一档',
    JSON.stringify({ unet: advEntry?.unet, te: advEntry?.textEncoder, type: advEntry?.textEncoderType, vae: advEntry?.vaeName }),
  );

  // 「参数」：云端档才有，写进去的是 extraBody 对象（issue #5：动图字段走这里，档位白名单不再丢它）
  // 保存会 await load() 从真状态重读，而这份假状态里 models 一直是空的，所以每次现补一档云端。
  const addCloudRow = async () => {
    findByText(chainRoot, '＋ 云端接口')?.click();
    await tick(30);
    const row = chainRowsOf().find((it) => chainKindOfRow(it)?.value === 'openai');
    const inputs = chainInputsOf(row);
    inputs[1].value = 'https://api.openai.com/v1';
    fire(inputs[1], 'input');
    inputs[2].value = 'gpt-image-1';
    fire(inputs[2], 'input');
    return row;
  };
  const openBody = async (row) => {
    findByText(row, '参数')?.click();
    await tick(30);
    const box = findAll(chainRoot, (el) => String(el.className).split(/\s+/).includes('iw-chainextra'))[0];
    return { box, area: box ? findAll(box, (el) => el.tagName === 'TEXTAREA')[0] : null };
  };
  const savedModels = () => {
    try {
      return JSON.parse(chainEnv.state.configWrites.at(-1)?.values?.['worlds.image.models'] ?? '');
    } catch {
      return null;
    }
  };

  const bodyRow = await addCloudRow();
  check(!!bodyRow && !findByText(bodyRow, '高级参数'), '云端档没有「高级参数」，只有「参数」');
  const bodyFirst = await openBody(bodyRow);
  check(!!bodyFirst.box, '点「参数」展开额外请求参数面板');
  check(!!bodyFirst.box && walk(bodyFirst.box).some((el) => String(el.textContent ?? '').includes('原样并进请求体')), '面板里说清字段是原样并进请求体的');
  check(!!bodyFirst.area, '面板里是写 JSON 的框');
  bodyFirst.area.value = '{"output_format":"gif"}';
  fire(bodyFirst.area, 'input');
  await tick(20);
  findByText(chainRoot, '保存模型链')?.click();
  await tick(40);
  const bodySaved = savedModels();
  const bodyEntry = Array.isArray(bodySaved) ? bodySaved.find((it) => it.preset === 'openai') : null;
  check(bodyEntry?.extraBody?.output_format === 'gif', '额外参数存进 models JSON 的 extraBody（是对象，不是字符串）', JSON.stringify(bodyEntry));

  // 读不出来的 JSON 只提示、不落盘：别把上一份能用的额外参数冲掉
  const bodyRow2 = await addCloudRow();
  const bodySecond = await openBody(bodyRow2);
  bodySecond.area.value = '{"output_format":"gif"}';
  fire(bodySecond.area, 'input');
  await tick(20);
  bodySecond.area.value = '{"output_format": ';
  fire(bodySecond.area, 'input');
  await tick(20);
  const bodyText = bodySecond.box ? walk(bodySecond.box).map((el) => String(el.textContent ?? '')).join('\n') : '';
  check(/JSON 对象/.test(bodyText), '写坏的 JSON 给红字提示', bodyText.split('\n').filter((it) => it.includes('JSON')).join(' | '));
  findByText(chainRoot, '保存模型链')?.click();
  await tick(40);
  const keptModels = savedModels();
  const keptEntry = Array.isArray(keptModels) ? keptModels.find((it) => it.preset === 'openai') : null;
  check(keptEntry?.extraBody?.output_format === 'gif', '坏 JSON 不会把上一份额外参数冲掉', JSON.stringify(keptEntry));

  // 「清空」真的把这一档的额外参数删掉
  const bodyRow3 = await addCloudRow();
  const bodyThird = await openBody(bodyRow3);
  bodyThird.area.value = '{"output_format":"gif"}';
  fire(bodyThird.area, 'input');
  await tick(20);
  findByText(bodyThird.box, '清空')?.click();
  await tick(20);
  check(bodyThird.area.value === '', '「清空」把框里的 JSON 也清掉', String(bodyThird.area.value));
  findByText(chainRoot, '保存模型链')?.click();
  await tick(40);
  const clearedModels = savedModels();
  check(!Array.isArray(clearedModels) || !clearedModels.some((it) => it.preset === 'openai' && it.extraBody), '「清空」把额外参数从那一档删掉', JSON.stringify(clearedModels));

  // 「工作流」：本地 ComfyUI 档才有，能粘 API 格式 JSON、校验、保存、清空
  // （保存会 await load() 从真状态重读一遍，所以这里先自己加一档本地档）
  findByText(chainRoot, '＋ 本地 ComfyUI')?.click();
  await tick(30);
  const comfyRow2 = chainRowsOf().filter((row) => chainKindOfRow(row)?.value === 'comfyui').at(-1);
  check(!!comfyRow2, '加出的本地档在行里');
  const comfy2Inputs = chainInputsOf(comfyRow2);
  comfy2Inputs[2].value = 'sd_xl_base_1.0.safetensors';
  fire(comfy2Inputs[2], 'input');
  check(!!findByText(comfyRow2, '工作流'), '本地 ComfyUI 档有「工作流」按钮');
  findByText(comfyRow2, '工作流')?.click();
  await tick(30);
  const wfBoxes = findAll(chainRoot, (el) => String(el.className).split(/\s+/).includes('iw-chainadv'));
  const wfBox = wfBoxes
    .filter((el) => walk(el).some((it) => String(it.textContent ?? '').includes('自定义工作流')))
    .at(-1);
  check(!!wfBox, '点「工作流」展开弹窗');
  check(!!wfBox && walk(wfBox).some((el) => String(el.textContent ?? '').includes('Save (API Format)')), '弹窗里说清 JSON 从哪来');
  const wfArea = wfBox ? findAll(wfBox, (el) => el.tagName === 'TEXTAREA')[0] : null;
  check(!!wfArea, '弹窗里是粘 JSON 的大框');
  const wfText = () => (wfBox ? walk(wfBox).map((el) => String(el.textContent ?? '')).join('\n') : '');

  wfArea.value = '{"1":{"class_type":"LoadImage","inputs":{"image":"{{image1}}"}},"2":{"class_type":"SaveImage","inputs":{"images":["1",0]}}}';
  fire(wfArea, 'input');
  findByText(wfBox, '校验')?.click();
  await tick(30);
  check(/看着能跑：2 个节点/.test(wfText()), '校验通过时说出几个节点', wfText().split('\n').filter((it) => it.includes('看着能跑')).join(''));

  // 面板的占位符表要和后端同一口径：{{hasImage}} / {{mode}} 不能被判成「不认识」。
  wfArea.value = '{"1":{"class_type":"ComfySwitchNode","inputs":{"switch":"{{hasImage}}","on_false":["2",0],"on_true":["3",0]}},"2":{"class_type":"EmptyLatentImage","inputs":{"width":"{{width}}"}},"3":{"class_type":"VAEEncode","inputs":{"pixels":["2",0],"vae":["2",0]}}}';
  fire(wfArea, 'input');
  findByText(wfBox, '校验')?.click();
  await tick(30);
  check(
    /看着能跑：3 个节点/.test(wfText()) && !/不认识/.test(wfText()),
    '面板也认 {{hasImage}} / {{mode}}（和后端同一份占位符表）',
    wfText().split('\n').filter((it) => it.includes('看着能跑') || it.includes('不认识')).join(''),
  );

  // 0.10.1：这一档设了 denoise、工作流里却没有 {{denoise}} → 校验时橙字点名（以前是静默失效）。
  findByText(comfyRow2, '高级参数')?.click();
  await tick(30);
  const denAdvBox = findAll(chainRoot, (el) => String(el.className).split(/\s+/).includes('iw-chainadv'))
    .filter((el) => walk(el).some((it) => String(it.textContent ?? '').includes('LoRA'))).at(-1);
  const denAdvInput = denAdvBox ? findAll(denAdvBox, (el) => el.tagName === 'INPUT').find((el) => el.placeholder === '0.4') : null;
  check(!!denAdvInput, '高级面板里能找到 denoise 数字框');
  denAdvInput.value = '0.9';
  fire(denAdvInput, 'input');
  findByText(comfyRow2, '工作流')?.click();
  await tick(30);
  const wfBoxDen = findAll(chainRoot, (el) => String(el.className).split(/\s+/).includes('iw-chainadv'))
    .filter((el) => walk(el).some((it) => String(it.textContent ?? '').includes('自定义工作流'))).at(-1);
  const denArea = wfBoxDen ? findAll(wfBoxDen, (el) => el.tagName === 'TEXTAREA')[0] : null;
  denArea.value = '{"1":{"class_type":"KSampler","inputs":{"denoise":0.6,"seed":"{{seed}}"}},"2":{"class_type":"SaveImage","inputs":{"images":["1",0]}}}';
  fire(denArea, 'input');
  findByText(wfBoxDen, '校验')?.click();
  await tick(30);
  const denText = () => (wfBoxDen ? walk(wfBoxDen).map((el) => String(el.textContent ?? '')).join('\n') : '');
  check(
    denText().includes('0.9') && denText().includes('0.6') && /denoise/.test(denText()),
    '校验时点名「这一档的 denoise 没生效」，还报出写死的值',
    denText().split('\n').filter((it) => it.includes('denoise')).join(''),
  );

  wfArea.value = '{"nodes":[],"links":[]}';
  fire(wfArea, 'input');
  findByText(wfBox, '校验')?.click();
  await tick(30);
  check(/Save \(API Format\)/.test(wfText()), '粘成界面格式时直接指路 API Format', wfText().split('\n').filter((it) => it.includes('API')).join(''));

  wfArea.value = '{"1":{"class_type":"LoadImage","inputs":{"image":"{{image1}}"}},"2":{"class_type":"SaveImage","inputs":{"images":["1",0]}}}';
  fire(wfArea, 'input');
  const wfBox2 = () => findAll(chainRoot, (el) => String(el.className).split(/\s+/).includes('iw-chainadv'))
    .filter((el) => walk(el).some((it) => String(it.textContent ?? '').includes('自定义工作流'))).at(-1);
  findByText(wfBox2(), '保存工作流')?.click();
  await tick(30);
  // 存进内存后重画：行上挂标、弹窗里回填已存的那份
  const badged = walk(chainRoot).some((el) => String(el.textContent ?? '').includes('已用自定义工作流'));
  check(badged, '打过工作流的档在行里挂个标');
  const reopenedArea = findAll(wfBox2() ?? chainRoot, (el) => el.tagName === 'TEXTAREA')[0];
  check(String(reopenedArea?.value ?? '').includes('class_type'), '重画后弹窗回填已存的工作流');

  findByText(wfBox2() ?? chainRoot, '清空')?.click();
  await tick(30);
  const clearedArea = findAll(wfBox2() ?? chainRoot, (el) => el.tagName === 'TEXTAREA')[0];
  check(String(clearedArea?.value ?? '').trim() === '', '「清空」把框清空', JSON.stringify(clearedArea?.value));

  // 再粘一次并保存，落进 config 才算真的存住了
  const persistArea = findAll(wfBox2() ?? chainRoot, (el) => el.tagName === 'TEXTAREA')[0];
  persistArea.value = '{"1":{"class_type":"LoadImage","inputs":{"image":"{{image1}}"}},"2":{"class_type":"SaveImage","inputs":{"images":["1",0]}}}';
  fire(persistArea, 'input');
  findByText(wfBox2() ?? chainRoot, '保存工作流')?.click();
  await tick(30);
  findByText(chainRoot, '保存模型链')?.click();
  await tick(40);
  let wfSaved = null;
  try {
    wfSaved = JSON.parse(chainEnv.state.configWrites.at(-1)?.values?.['worlds.image.models'] ?? '');
  } catch {
    wfSaved = null;
  }
  const wfEntrySaved = Array.isArray(wfSaved) ? wfSaved.find((it) => it.preset === 'comfyui' && it.workflow) : null;
  check(
    !!wfEntrySaved?.workflow['1'] && !!wfEntrySaved?.workflow['2'],
    '工作流 JSON 存进那一档的 workflow 字段',
    JSON.stringify(Object.keys(wfEntrySaved?.workflow ?? {})),
  );

  // 再补一档空的本地档，验证缺 ckpt 时保存被拦
  findByText(chainRoot, '＋ 本地 ComfyUI')?.click();
  await tick(30);
  const wroteBefore = chainEnv.state.configWrites.length;
  findByText(chainRoot, '保存模型链')?.click();
  await tick(30);
  check(
    chainEnv.state.configWrites.length === wroteBefore && chainEnv.state.toasts.some((t) => t.text.includes('缺 ckpt')),
    '缺 ckpt 时保存被拦下并说清原因',
    JSON.stringify(chainEnv.state.toasts.map((t) => t.text)),
  );
  findByText(chainRowsOf()[chainRowsOf().length - 1], '删除')?.click();
  await tick(30);
  check(chainRowsOf().length === 0, '「删除」能去掉一档', String(chainRowsOf().length));

  section('本地 ComfyUI：探活与空闲卸载（0.8.4）');
  const idleMod = await import(pathToFileURL(join(pkgDir, 'src', 'idle.js')).href);
  check(idleMod.idleMinutes(10) === 10 && idleMod.idleMinutes(0) === 0 && idleMod.idleMinutes('x') === 0, 'idleMinutes 只认正数，别的一律当 0');
  const idleNow = 10_000_000;
  check(idleMod.dueTargets(new Map(), idleNow, 10).length === 0, '没用过的地址表 → 没人该卸');
  check(
    idleMod.dueTargets(new Map([['http://a', idleNow - 100_000]]), idleNow, 10).length === 0,
    '才空 100 秒的本地档不该卸',
  );
  check(
    JSON.stringify(idleMod.dueTargets(new Map([['http://a', idleNow - 700_000]]), idleNow, 10)) === '["http://a"]',
    '空够 10 分钟的本地档到期',
    JSON.stringify(idleMod.dueTargets(new Map([['http://a', idleNow - 700_000]]), idleNow, 10)),
  );
  check(idleMod.dueTargets(new Map([['http://a', idleNow - 700_000]]), idleNow, 0).length === 0, '关掉空闲卸载就谁都不卸');
  check(
    idleMod.nextDelay(new Map([['http://a', idleNow]]), idleNow, 10) === 600_000,
    '刚画完时下一次检查排在一个间隔之后',
    String(idleMod.nextDelay(new Map([['http://a', idleNow]]), idleNow, 10)),
  );
  check(idleMod.nextDelay(new Map(), idleNow, 10) === 0, '没有本地档就不排定时器');


  // 一张 512×512 的假 PNG：探活/卸载那几条只关心「画完了」与「调了哪些路」
  const probePng = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(probePng, 0);
  probePng.writeUInt32BE(512, 16);
  probePng.writeUInt32BE(512, 20);
  const probeCalls = [];
  const stubProbeComfy = (opts = {}) => {
    probeCalls.length = 0;
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(String(url));
      const method = init.method ?? 'GET';
      probeCalls.push({ path: u.pathname, method, body: typeof init.body === 'string' ? init.body : null });
      if (u.pathname.endsWith('/system_stats')) {
        if (opts.offline) throw new Error('fetch failed');
        return jsonResponse({ devices: [{ name: 'Fake GPU', vram_free: 1, vram_total: 2 }], system: {} });
      }
      if (u.pathname.endsWith('/upload/image') && method === 'POST') {
        return jsonResponse({ name: 'uploaded.png', subfolder: '', type: 'input' });
      }
      if (u.pathname.endsWith('/prompt') && method === 'POST') return jsonResponse({ prompt_id: 'p-i', number: 1 });
      if (u.pathname.startsWith('/history/')) {
        return jsonResponse({ 'p-i': { status: { status_str: 'success', completed: true }, outputs: { 9: { images: [{ filename: 'i.png', subfolder: '', type: 'output' }] } } } });
      }
      if (u.pathname.endsWith('/view')) return new Response(probePng, { status: 200, headers: { 'content-type': 'image/png' } });
      if (u.pathname.endsWith('/free')) {
        if (opts.freeStatus) return new Response('nope', { status: opts.freeStatus });
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('nope', { status: 404 });
    };
  };
  const comfyWorld = (cfgPatch) =>
    definition.create({
      cfg: {
        ...definition.defaults(),
        enabled: true,
        models: JSON.stringify([{ name: 'local', preset: 'comfyui', baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors', size: '512x512' }]),
        saveDir: join(work, 'comfy-save'),
        idleUnloadMinutes: 0,
        probeBeforeDraw: true,
        ...cfgPatch,
      },
      dataDir,
      botDir,
      packageDir: pkgDir,
      secret: (name) => envStore.get(name) ?? '',
      storeSecret: () => {},
    });
  try {
    const offlineWorld = comfyWorld({});
    const offlineDraw = offlineWorld.tools().find((t) => t.name === 'image_draw');
    stubProbeComfy({ offline: true });
    const offlineOut = await offlineDraw.handler({ prompt: '一只鲸鱼' });
    check(
      offlineOut && offlineOut.failed === true && String(offlineOut.text).includes('没在跑'),
      'ComfyUI 没启动时直接说清，不等一张图超时',
      String(offlineOut?.text).slice(0, 120),
    );
    check(probeCalls.some((c) => c.path === '/system_stats') && !probeCalls.some((c) => c.path === '/prompt'), '没探到活就不提交任务');
    check(String(offlineOut.text).includes('main.py'), '顺带给出启动命令，用户照着敲就行', String(offlineOut.text));

    const liveWorld = comfyWorld({});
    const liveDraw = liveWorld.tools().find((t) => t.name === 'image_draw');
    stubProbeComfy();
    const liveOut = await liveDraw.handler({ prompt: '一只鲸鱼' });
    check(!liveOut?.failed && probeCalls.some((c) => c.path === '/system_stats'), '探活在、就照常提交', String(liveOut?.text).slice(0, 80));
    check(probeCalls.filter((c) => c.path === '/system_stats').length === 1, '探活一次就够，不重复问', String(probeCalls.length));

    const noProbeWorld = comfyWorld({ probeBeforeDraw: false });
    const noProbeDraw = noProbeWorld.tools().find((t) => t.name === 'image_draw');
    stubProbeComfy({ offline: true });
    const noProbeOut = await noProbeDraw.handler({ prompt: '一只鲸鱼' });
    check(!noProbeOut?.failed && !probeCalls.some((c) => c.path === '/system_stats'), 'probeBeforeDraw 关掉就不探活，省一次往返', String(noProbeOut?.text).slice(0, 80));

    // 空闲卸载：间隔 0.02 分钟（1.2 秒），画完等它自己卸
    const idleWorld = comfyWorld({ idleUnloadMinutes: 0.02 });
    const idleDraw = idleWorld.tools().find((t) => t.name === 'image_draw');
    stubProbeComfy();
    const idleOut = await idleDraw.handler({ prompt: '一只鲸鱼' });
    check(!idleOut?.failed, '空闲卸载那档本身能正常画', String(idleOut?.text).slice(0, 80));
    check(!probeCalls.some((c) => c.path === '/free'), '刚画完不会立刻卸载');
    await new Promise((r) => setTimeout(r, 1600));
    check(
      probeCalls.some((c) => c.path === '/free' && c.method === 'POST'),
      '空够时间后自动 POST /free 把模型放下',
      probeCalls.map((c) => `${c.method} ${c.path}`).join(' '),
    );

    // 卸载失败不该影响画图（只是显存没还回来）
    const failWorld = comfyWorld({ idleUnloadMinutes: 0.005 });
    const failDraw = failWorld.tools().find((t) => t.name === 'image_draw');
    stubProbeComfy({ freeStatus: 500 });
    const failOut = await failDraw.handler({ prompt: '一只鲸鱼' });
    await new Promise((r) => setTimeout(r, 900));
    check(!failOut?.failed, '/free 失败不影响这次出图', String(failOut?.text).slice(0, 80));

    // 0.10.1：档位 denoise 的走向与静默失效提醒。
    // 工作流里写死 0.6（多数人从 ComfyUI 存出来的就是这样），档位却设了 0.9。
    const wfLiteral = {
      1: { class_type: 'KSampler', inputs: { seed: '{{seed}}', steps: '{{steps}}', cfg: '{{cfg}}', denoise: 0.6, model: ['2', 0] } },
      2: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{ckpt}}' } },
      3: { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'x' } },
    };
    const wfPlaceholder = {
      1: { class_type: 'KSampler', inputs: { seed: '{{seed}}', steps: '{{steps}}', cfg: '{{cfg}}', denoise: '{{denoise}}', model: ['2', 0] } },
      2: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{ckpt}}' } },
      3: { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'x' } },
    };
    const entryWith = (workflow) => JSON.stringify([{
      name: 'local', preset: 'comfyui', baseUrl: 'http://comfy.test', ckpt: 'ck.safetensors',
      size: '512x512', denoise: 0.9, workflow,
    }]);
    const sentDenoise = () => JSON.parse(probeCalls.filter((c) => c.path === '/prompt').at(-1).body).prompt['1'].inputs.denoise;

    stubProbeComfy();
    const litWorld = comfyWorld({ models: entryWith(wfLiteral) });
    const litOut = await litWorld.tools().find((t) => t.name === 'image_draw').handler({ prompt: '一只鲸鱼' });
    check(!litOut?.failed, '工作流没接 {{denoise}} 照样能出图', String(litOut?.text).slice(0, 100));
    check(sentDenoise() === 0.6, '出图时写死的工作流用自己那个 0.6，不瞎塞档位值', String(sentDenoise()));
    check(String(litOut.text).includes('工作流写死的是 0.6'), '出图回执说清「这一档的 denoise 没在读」，不是静默', String(litOut.text).split('\n').slice(-1)[0]);

    const refImg = join(work, 'denoise-ref.png');
    writeFileSync(refImg, probePng);
    stubProbeComfy();
    const litEdit = await litWorld.tools().find((t) => t.name === 'image_edit').handler({ prompt: '改成水彩', image: refImg });
    check(!litEdit?.failed, '工作流没接 {{denoise}} 的档也能改图', String(litEdit?.text).slice(0, 100));
    check(sentDenoise() === 0.6, '改图时同样的写死值生效', String(sentDenoise()));
    check(String(litEdit.text).includes('实际用的是工作流写死的 0.6'), '改图回执点名「档位设的 0.9 没生效」', String(litEdit.text).split('\n').slice(-1)[0]);

    stubProbeComfy();
    const phWorld = comfyWorld({ models: entryWith(wfPlaceholder) });
    const phOut = await phWorld.tools().find((t) => t.name === 'image_draw').handler({ prompt: '一只鲸鱼' });
    check(!phOut?.failed && sentDenoise() === 1, '接了 {{denoise}} 的工作流出图按 1 跑（档位值只给改图）', String(sentDenoise()));
    check(!String(phOut.text).includes('没在读') && !String(phOut.text).includes('没生效'), '占位符接对了就不啰嗦', String(phOut.text).split('\n').slice(-1)[0]);

    stubProbeComfy();
    const phEdit = await phWorld.tools().find((t) => t.name === 'image_edit').handler({ prompt: '改成水彩', image: refImg });
    check(!phEdit?.failed && sentDenoise() === 0.9, '改图时档位 denoise 通过 {{denoise}} 生效', String(sentDenoise()));

    stubProbeComfy();
    const onceEdit = await phWorld.tools().find((t) => t.name === 'image_edit').handler({ prompt: '改成水彩', image: refImg, denoise: 0.25 });
    check(!onceEdit?.failed && sentDenoise() === 0.25, '单次 denoise 盖过档位值', String(sentDenoise()));
  } finally {
    globalThis.fetch = realFetch;
  }

  section('未知方法与面板');
  let threw = false;
  try {
    await world.invoke('gallery', 'nope', []);
  } catch {
    threw = true;
  }
  check(threw, '未知面板方法会抛');
  threw = false;
  try {
    await world.invoke('nope', 'list', []);
  } catch {
    threw = true;
  }
  check(threw, '未知面板会抛');
  threw = false;
  try {
    await world.invoke('gallery', 'blob', ['deadbeef']);
  } catch {
    threw = true;
  }
  check(threw, '取不存在的图会抛');
} catch (err) {
  failures += 1;
  console.log(`\n未捕获的异常：${err && err.stack ? err.stack : err}`);
} finally {
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

console.log(`\n结果：${failures} 个失败，${warnings} 个提醒`);
process.exit(failures ? 1 : 0);
