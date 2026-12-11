/**
 * 图片工坊的控制台面板（浏览器侧 bundle）。
 *
 * 宿主按 `/assets/extensions/<包>/<版本>/dist/webui.js` 取这个文件，
 * 直接 `import()` 它的 default 导出；所以它是纯浏览器 ES 模块：
 * 不 import 任何东西（`cortico/*` 在这里只允许 `import type`），只用 ctx.ui。
 */

const STYLE = `
.iw-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; margin-top: 10px; }
.iw-card { border: 1px solid rgba(128,128,128,.35); border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; }
.iw-card.iw-hit { outline: 2px solid #4aa8ff; outline-offset: 2px; }
.iw-thumb { width: 100%; aspect-ratio: 1 / 1; object-fit: cover; background: rgba(128,128,128,.12); display: block; }
.iw-meta { padding: 6px 8px 8px; display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.iw-name { font-weight: 600; word-break: break-all; }
.iw-sub { opacity: .65; font-size: 11px; word-break: break-all; }
.iw-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 2px; }
.iw-empty { grid-column: 1 / -1; padding: 22px 8px; text-align: center; opacity: .8; }
.iw-conn { display: flex; gap: 6px; align-items: center; }
.iw-big img { max-width: 100%; max-height: 68vh; display: block; margin: 0 auto; }
.iw-bigmeta { font-size: 12px; opacity: .7; margin: 8px 0; word-break: break-all; }
.iw-prompt { font-size: 12px; white-space: pre-wrap; word-break: break-word; }
.iw-chain { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.iw-chainhead { display: grid; grid-template-columns: 24px 120px 150px 1fr 1fr; gap: 6px; padding: 0 6px; font-size: 11px; opacity: .55; }
.iw-chainrow { display: grid; grid-template-columns: 24px 120px 150px 1fr 1fr; gap: 6px; align-items: center; padding: 6px; border: 1px solid rgba(128,128,128,.3); border-radius: 8px; }
.iw-chainrow input, .iw-chainrow select { min-width: 0; width: 100%; box-sizing: border-box; }
.iw-chainbad { grid-column: 1 / -1; color: #d9534f; font-size: 11px; }
.iw-chaintools { grid-column: 1 / -1; display: flex; align-items: center; gap: 4px; flex-wrap: nowrap; justify-content: flex-end; }
.iw-chaintools button { padding: 2px 6px; }
.iw-chainadv { border: 1px dashed rgba(128,128,128,.45); border-radius: 8px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.iw-chainextra { border: 1px dashed rgba(128,128,128,.45); border-radius: 8px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.iw-chainadvhead { display: flex; gap: 8px; align-items: center; justify-content: space-between; }
.iw-lorarows { display: flex; flex-direction: column; gap: 4px; }
.iw-lorarow { display: grid; grid-template-columns: 1fr 90px 90px 64px; gap: 6px; align-items: center; }
.iw-lorarow input { min-width: 0; width: 100%; box-sizing: border-box; }
.iw-chainadvgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; align-items: end; }
.iw-chainadvgrid .iw-chainadvwide { grid-column: 1 / -1; }
.iw-chips { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 6px; }
.iw-chip { border: 1px solid rgba(128,128,128,.4); background: transparent; color: inherit; border-radius: 999px; padding: 2px 10px; font-size: 11px; cursor: pointer; white-space: nowrap; }
.iw-chip.on { border-color: #4aa8ff; background: rgba(74,168,255,.16); }
.iw-chip .n { opacity: .6; margin-left: 4px; }
.iw-drop { border: 1px dashed transparent; border-radius: 8px; min-height: 80px; transition: border-color .15s ease, background-color .15s ease; }
.iw-drop-on { border-color: #4aa8ff; background: rgba(74,168,255,.06); }
.iw-folder { display: inline-block; border: 1px solid rgba(128,128,128,.4); border-radius: 4px; padding: 0 4px; font-size: 10px; opacity: .8; margin-left: 4px; }
.iw-addr { display: grid; grid-template-columns: minmax(220px, 2fr) minmax(150px, 1fr) auto auto; gap: 6px; align-items: center; }
.iw-addr input { min-width: 0; width: 100%; box-sizing: border-box; }
`;

const ZH = {
  galleryTitle: '作品',
  galleryEn: 'Pictures',
  galleryDesc: '桌宠画过的图。点缩略图看大图；复制路径就能交给别的渠道转发。',
  pageSize: '每页',
  pagePrev: '上一页',
  pageNext: '下一页',
  pageInfo: '第 {p} / {n} 页',
  folderAll: '全部',
  folderRoot: '根目录',
  folderTip: '先点「浏览…」选图（连点几次可攒成多张），或把图片直接从资源管理器拖进下面的展示区（可多选）。添加时落到上面选中的文件夹；文件夹跟着磁盘目录走——在资源管理器里建好子文件夹后点「刷新」就能看到。',
  folderEmpty: '这个文件夹里还没有图。',
  refsTitle: '参考图',
  refsEn: 'References',
  refsDesc: '改图用的参考图。放进来就能按名字给桌宠用（image_edit 的 image 填名字）；也可以在磁盘上直接建子文件夹分类。拖图进来会落到当前选中的文件夹。',
  refsEmpty: '参考图库还是空的。点「添加参考图」把本地图片拷进来，或者直接把图片拖进来。',
  refsAdd: '＋ 添加参考图',
  refsPick: '浏览…',
  refsMulti: '选多张…',
  refsPickBad: '这个控制台没有打开文件选择器的能力，手动粘贴路径也行。',
  refsPathPh: '本地图片路径，如 D:\\pics\\xx.png（多张用分号隔开）',
  refsNamePh: '名字（留空就用文件名）',
  refsFolderPh: '文件夹（可留空）',
  refsSourcePh: '来源（可留空，如 用户上传）',
  refsDoAdd: '添加',
  refsAdded: '已加入参考图库',
  refsDropBad: '没收到图片：请从资源管理器把图片文件拖进来（一次可以拖多张），别拖文件夹或网页上的图。',
  refsDropNow: '松手就加进当前选中的文件夹',
  dragDiag: '拖放诊断：',
  dragDiagIn: '面板内',
  dragDiagOut: '面板外',
  dragDiag0: '拖放诊断：还没收到任何拖放事件（拖动时这里会变成计数）',
  rescanDone: '已刷新：磁盘上的文件夹已同步',
  rescanDoneScan: '已刷新：文件夹和磁盘上的新图都同步了',
  refsRename: '改名',
  refsRenameAsk: '给这张参考图起个名字',
  refsRenamed: '改名完成',
  refsRemove: '移出',
  refsRemoveAsk: '从参考图库移出？',
  refsRemoveBody: '放进库里的副本会被删掉；从磁盘扫进来的图只移出索引，不动原件。',
  refsRemoved: '已移出',
  refsCount: '参考图',
  refsPet: '已叫桌宠起名',
  refsFrom: '来自',
  refsSave: '保存',
  refsNeedPath: '先填图片路径',
  refsNeedName: '名字不能为空',
  statusTitle: '状态',
  statusEn: 'Status',
  statusDesc: '图片接口、密钥与磁盘占用。改完即用，不必重启。',
  refresh: '刷新',
  openFolder: '打开文件夹',
  openFolderBad: '打不开文件夹',
  selfTest: '插入自检样图',
  selfTestDone: '自检样图已写入：落盘 → 索引 → 取图 → 显示，这条路是通的。',
  selfTestBad: '自检失败',
  clearAll: '清空作品',
  clearAsk: '清空所有作品？',
  clearBody: '索引和磁盘上的图片都会被删掉，不能撤销。',
  cleared: '清空完成',
  remove: '删除',
  removeAsk: '删掉这张图？',
  removeBody: '文件会从磁盘上删除。',
  removed: '已删除',
  big: '看大图',
  copyPath: '复制路径',
  copyId: '复制编号',
  copyDir: '复制目录',
  count: '作品',
  bytes: '占用',
  shown: '本页显示',
  connecting: '实时推送未连接',
  connected: '实时推送中',
  busier: '处理中…',
  empty: '还没有作品。让桌宠画一张，或者点「插入自检样图」看看链路通不通。',
  keyField: '图片接口密钥',
  keyHint: '密钥只写进部署的 .env，不进 config.json。',
  keyPlaceholder: '粘贴 API key 后保存',
  keyPlaceholderSet: '已配置；粘贴新的可以覆盖',
  keyEmpty: '先粘贴密钥',
  keySaved: '密钥已保存',
  keyCleared: '密钥已清除',
  clearKey: '清除密钥',
  clearKeyBody: '会把 .env 里那一行置空。之后画图会直接失败，直到重新填入。',
  saveKey: '保存密钥',
  chainTitle: '模型链',
  chainDesc: '画图时按这里的顺序挨个试：本地 ComfyUI 与云端 OpenAI 兼容接口可以混在一起，上面的先用。前一档连不上、超时、额度用完、模型没装，就自动换下一档。空着则用下面那套单档配置。',
  chainPlaceholder: '[{"name":"local","preset":"comfyui","baseUrl":"http://127.0.0.1:8188","ckpt":"sd_xl_base_1.0.safetensors"}]',
  chainName: '名称',
  chainKind: '类型',
  chainBase: '地址',
  chainWhere: '模型 / ckpt',
  chainKindOpenai: '云端接口（OpenAI 兼容）',
  chainKindComfyui: '本地 ComfyUI',
  chainNamePlaceholder: 'local / cloud',
  chainAddComfyui: '＋ 本地 ComfyUI',
  chainAddCloud: '＋ 云端接口',
  chainAdv: '高级参数',
  chainAdvTitle: '高级参数',
  chainAdvClose: '收起',
  chainAdvHint: 'LoRA 文件要先放进 ComfyUI 的 models/loras，名字带扩展名（可带子目录）；强度留空按 1，CLIP 强度留空就跟强度一样。',
  chainAdvLora: 'LoRA',
  chainAdvLoraAdd: '＋ LoRA',
  chainAdvLoraEmpty: '还没加 LoRA；只用 checkpoint 出图就留空。',
  chainAdvLoraName: '文件名，如 add_detail.safetensors',
  chainAdvLoraStrength: '强度',
  chainAdvLoraClip: 'CLIP 强度',
  chainAdvNegative: '负面提示词',
  chainAdvNegativePh: 'lowres, blurry, watermark',
  chainAdvSteps: 'steps',
  chainAdvCfg: 'cfg',
  chainAdvDenoise: 'denoise',
  chainAdvSampler: '采样器',
  chainAdvScheduler: '调度器',
  chainAdvModel: '模型文件',
  chainAdvModelHint: 'Anima、Flux 这类不是 all-in-one 的模型要分三个文件：UNet + 文本编码器 + VAE。填了 UNet 就忽略上面的 checkpoint；LoRA 只作用于 UNet（没有 CLIP 那一半）。',
  chainAdvUnet: 'UNet，如 anima-base-v1.0.safetensors',
  chainAdvTextEncoder: '文本编码器，如 qwen_3_06b_base.safetensors',
  chainAdvTextEncoderType: '编码器类型',
  chainAdvVae: 'VAE，如 qwen_image_vae.safetensors',
  chainWf: '工作流',
  chainWfTitle: '自定义工作流',
  chainWfClose: '收起',
  chainWfHint: '把 ComfyUI 里 ⚙ →「Save (API Format)」存出来的 JSON 整份贴进来，占位符用双大括号：{{prompt}} {{negative}} {{width}} {{height}} {{steps}} {{cfg}} {{sampler}} {{scheduler}} {{seed}} {{denoise}} {{image1}}…{{image4}} {{ckpt}} {{unet}} {{textEncoder}} {{vaeName}} {{loras}} {{hasImage}} {{mode}}。有参考图时 {{hasImage}} 是真布尔 true，没参考图是 false —— 拿它接 ComfySwitchNode 的 switch 就能一份工作流兼出图与改图。不用自定义工作流就留空，插件会用内置的 txt2img / img2img。',
  chainWfPlaceholder: '{ "3": { "class_type": "KSampler", "inputs": { "seed": "{{seed}}", "steps": "{{steps}}", "cfg": "{{cfg}}", "sampler_name": "{{sampler}}", "scheduler": "{{scheduler}}", "denoise": "{{denoise}}", "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0] } }, … }',
  chainWfCheck: '校验',
  chainWfSave: '保存工作流',
  chainWfClear: '清空',
  chainWfOn: '已用自定义工作流',
  chainWfOk: '看着能跑：{n} 个节点 · {s} 个采样器 · {i} 个 LoadImage。',
  chainWfWarn: '能存，但这些占位符不认识，会被当成字面量：{list}',
  chainWfEmpty: '不用自定义工作流就留空——插件会用内置的 txt2img / img2img 流程。',
  chainWfDenoise: '这一档设了 denoise = {v}，但工作流里没有 {{denoise}}，实际用的是{used}。把 KSampler 的 denoise 改成 {{denoise}} 这个值才会生效。',
  chainWfDenoiseNone: '插件的默认值（改图 0.4 / 出图 1）',
  chainAdvDenoiseHint: 'denoise 只影响「改图」：出图没有参考图，固定按 1 跑。想让这里或单次参数生效，自定义工作流里必须把 KSampler 的 denoise 写成 {{denoise}}。',
  chainUnetInAdv: '已用高级参数里的裸 UNet',
  chainNeedUnetParts: '裸 UNet 还差文本编码器 / VAE',
  chainExtra: '参数',
  chainExtraTitle: '额外请求参数',
  chainExtraClose: '收起',
  chainExtraHint: '这一档每次出图 / 改图都会把这些字段原样并进请求体。动图模型填 {"output_format":"gif"}；动图再带 size 会被插值放大，建议同时把尺寸清空。接口不认的字段会报错，删掉即可。留空则用「额外请求参数（JSON）」那条全局配置。',
  chainExtraPlaceholder: '{"output_format":"gif"}',
  chainExtraBad: '要是一个 JSON 对象，例如 {"output_format":"gif"}',
  chainExtraOk: 'JSON 能读；点「保存模型链」才写进配置',
  chainExtraClear: '清空',
  chainExtraSet: '已配',
  chainJson: '高级：JSON',
  chainJsonHint: '这里是原始的 worlds.image.models：workflow、loras、steps、denoise 这些高级字段直接在这改。链空着打开时会填一份现成范例（本地 ComfyUI 带 LoRA + 云端各一档），把 ckpt / loras 换成你自己 models 里的文件名，先「应用 JSON」再「保存模型链」。',
  chainJsonApply: '应用 JSON',
  chainJsonBack: '收起 JSON',
  chainJsonApplied: 'JSON 已读进来，点「保存模型链」才写进配置',
  chainBroken: '这段 JSON 读不了',
  chainBrokenHint: '先修好 JSON，或把这一段清空重来。在保存之前配置不会动。',
  chainEmptyHint: '还没有配模型链，现在用的是下面那套单档配置。想让本地 ComfyUI 和云端轮着试，点「＋ 本地 ComfyUI」或「＋ 云端接口」加一档；想照着现成范例改（本地 ComfyUI 带 LoRA + 云端各一档），点「高级：JSON」。',
  chainOrderHint: '从上到下就是优先级。',
  chainNeedBase: '缺地址',
  chainNeedCkpt: '缺 ckpt 文件名',
  chainNeedModel: '缺模型名',
  chainMoveUp: '上移',
  chainMoveDown: '下移',
  chainDel: '删除',
  chainBad: '模型链没保存',
  chainSave: '保存模型链',
  chainSaved: '模型链已保存',
  chainTest: '测试模型链',
  chainTesting: '正在探活…',
  chainTestDirty: '链上还有没保存的改动，先点「保存模型链」再测',
  chainTestNone: '还没测试。点「测试模型链」挨个试一下。',
  endpoint: '接口地址',
  model: '模型',
  params: '默认参数',
  dir: '目录',
  timeout: '单次超时',
  keyName: '密钥变量名',
  keyState: '密钥',
  keyFrom: '密钥来源',
  fromBot: '部署 .env',
  setLabel: '已填',
  unsetLabel: '未填',
  indexFile: '索引文件',
  keep: '保留张数',
  lastItem: '最近一张',
  lastError: '最近错误',
  none: '无',
  runtime: '运行时',
  unknown: '未知',
  loadBad: '读不到作品列表',
};

const EN = {
  galleryTitle: 'Pictures',
  galleryEn: '',
  galleryDesc: 'Everything the pet has drawn. Click a thumbnail to enlarge; copy the path to hand it to another channel.',
  pageSize: 'Per page',
  pagePrev: 'Prev',
  pageNext: 'Next',
  pageInfo: 'Page {p} of {n}',
  folderAll: 'All',
  folderRoot: 'Root',
  folderTip: 'Click "Browse…" to pick a picture (click it again to add more), or drag pictures from Explorer straight into the grid below (multi-select works). New pictures land in the selected folder; folders mirror the disk — after making subfolders in Explorer, press "Refresh" to see them here.',
  folderEmpty: 'This folder has no pictures yet.',
  refsTitle: 'References',
  refsEn: 'References',
  refsDesc: 'Reference pictures for image_edit: hand a name to the pet (image_edit image field), or organise them in subfolders on disk. Dropped pictures land in the selected folder.',
  refsEmpty: 'The reference library is empty. Use "Add reference" to copy a local picture in, or just drag pictures here.',
  refsAdd: '+ Add reference',
  refsPick: 'Browse…',
  refsMulti: 'Pick several…',
  refsPickBad: 'This console cannot open a file picker; paste the path instead.',
  refsPathPh: 'Local picture path, e.g. D:\\pics\\xx.png (separate several with ;)',
  refsNamePh: 'Name (blank = file name)',
  refsFolderPh: 'Folder (optional)',
  refsSourcePh: 'Source (optional, e.g. user upload)',
  refsDoAdd: 'Add',
  refsAdded: 'Added to the reference library',
  refsDropBad: 'No picture received: drag picture files from Explorer (several at once is fine), not folders or web images.',
  refsDropNow: 'Release to add into the selected folder',
  dragDiag: 'Drag diagnostics: ',
  dragDiagIn: 'inside panel',
  dragDiagOut: 'outside panel',
  dragDiag0: 'Drag diagnostics: no drag event received yet (this line turns into counters while you drag)',
  rescanDone: 'Refreshed: folders on disk are in sync',
  rescanDoneScan: 'Refreshed: folders and new pictures on disk are in sync',
  refsRename: 'Rename',
  refsRenameAsk: 'Name this reference',
  refsRenamed: 'Renamed',
  refsRemove: 'Remove',
  refsRemoveAsk: 'Remove from the reference library?',
  refsRemoveBody: 'Copies made by the library are deleted; pictures scanned from disk are only unlisted.',
  refsRemoved: 'Removed',
  refsCount: 'Refs',
  refsPet: 'Pet asked to name it',
  refsFrom: 'From',
  refsSave: 'Save',
  refsNeedPath: 'Enter a picture path first',
  refsNeedName: 'Name cannot be empty',
  statusTitle: 'Status',
  statusEn: '',
  statusDesc: 'Image endpoint, API key and disk usage. Changes apply immediately.',
  refresh: 'Refresh',
  openFolder: 'Open folder',
  openFolderBad: 'Could not open the folder',
  selfTest: 'Insert self-test image',
  selfTestDone: 'Self-test image written: save → index → fetch → display all work.',
  selfTestBad: 'Self-test failed',
  clearAll: 'Clear all',
  clearAsk: 'Clear every picture?',
  clearBody: 'Both the index and the files on disk are removed. This cannot be undone.',
  cleared: 'Cleared',
  remove: 'Delete',
  removeAsk: 'Delete this picture?',
  removeBody: 'The file is removed from disk.',
  removed: 'Deleted',
  big: 'Enlarge',
  copyPath: 'Copy path',
  copyId: 'Copy id',
  copyDir: 'Copy folder',
  count: 'Pictures',
  bytes: 'On disk',
  shown: 'Shown',
  connecting: 'Live feed disconnected',
  connected: 'Live feed connected',
  busier: 'Working…',
  empty: 'No pictures yet. Ask the pet to draw one, or use "Insert self-test image" to check the chain.',
  keyField: 'Image API key',
  keyHint: 'The key is written to the deployment .env, never to config.json.',
  keyPlaceholder: 'Paste the API key, then save',
  keyPlaceholderSet: 'Configured; paste a new one to replace it',
  keyEmpty: 'Paste the key first',
  keySaved: 'Key saved',
  keyCleared: 'Key cleared',
  clearKey: 'Clear key',
  clearKeyBody: 'Empties that line in .env. Drawing will fail until a key is entered again.',
  saveKey: 'Save key',
  chainTitle: 'Model chain',
  chainDesc: 'Tried from top to bottom: a local ComfyUI and cloud OpenAI-compatible endpoints can be mixed in one list. If an entry is unreachable, times out, runs out of quota or lacks the model, the next one is tried. Empty means the single-backend settings below.',
  chainPlaceholder: '[{"name":"local","preset":"comfyui","baseUrl":"http://127.0.0.1:8188","ckpt":"sd_xl_base_1.0.safetensors"}]',
  chainName: 'Name',
  chainKind: 'Type',
  chainBase: 'Endpoint',
  chainWhere: 'Model / ckpt',
  chainKindOpenai: 'Cloud (OpenAI-compatible)',
  chainKindComfyui: 'Local ComfyUI',
  chainNamePlaceholder: 'local / cloud',
  chainAddComfyui: '+ Local ComfyUI',
  chainAddCloud: '+ Cloud endpoint',
  chainAdv: 'Advanced',
  chainAdvTitle: 'Advanced settings',
  chainAdvClose: 'Hide',
  chainAdvHint: 'LoRA files must live in ComfyUI\'s models/loras; include the extension (subfolders OK). Blank strength means 1; blank CLIP strength follows strength.',
  chainAdvLora: 'LoRA',
  chainAdvLoraAdd: '+ LoRA',
  chainAdvLoraEmpty: 'No LoRA yet — leave empty to use the checkpoint alone.',
  chainAdvLoraName: 'file name, e.g. add_detail.safetensors',
  chainAdvLoraStrength: 'strength',
  chainAdvLoraClip: 'CLIP strength',
  chainAdvNegative: 'Negative prompt',
  chainAdvNegativePh: 'lowres, blurry, watermark',
  chainAdvSteps: 'steps',
  chainAdvCfg: 'cfg',
  chainAdvDenoise: 'denoise',
  chainAdvSampler: 'sampler',
  chainAdvScheduler: 'scheduler',
  chainAdvModel: 'Model files',
  chainAdvModelHint: 'Anima / Flux are not all-in-one: they need a UNet, a text encoder and a VAE as three separate files. A UNet here overrides the checkpoint above; LoRAs then only touch the UNet (no CLIP half).',
  chainAdvUnet: 'UNet, e.g. anima-base-v1.0.safetensors',
  chainAdvTextEncoder: 'Text encoder, e.g. qwen_3_06b_base.safetensors',
  chainAdvTextEncoderType: 'encoder type',
  chainAdvVae: 'VAE, e.g. qwen_image_vae.safetensors',
  chainWf: 'Workflow',
  chainWfTitle: 'Custom workflow',
  chainWfClose: 'Hide',
  chainWfHint: 'Paste the whole JSON saved from ComfyUI with ⚙ → "Save (API Format)". Placeholders use double braces: {{prompt}} {{negative}} {{width}} {{height}} {{steps}} {{cfg}} {{sampler}} {{scheduler}} {{seed}} {{denoise}} {{image1}}…{{image4}} {{ckpt}} {{unet}} {{textEncoder}} {{vaeName}} {{loras}} {{hasImage}} {{mode}}. {{hasImage}} is a real boolean (true when reference pictures were supplied), so wiring it into ComfySwitchNode\'s switch lets one graph do both txt2img and img2img. Leave it empty to use the built-in txt2img / img2img graphs.',
  chainWfPlaceholder: '{ "3": { "class_type": "KSampler", "inputs": { "seed": "{{seed}}", "steps": "{{steps}}", "cfg": "{{cfg}}", "sampler_name": "{{sampler}}", "scheduler": "{{scheduler}}", "denoise": "{{denoise}}", "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0] } }, … }',
  chainWfCheck: 'Check',
  chainWfSave: 'Save workflow',
  chainWfClear: 'Clear',
  chainWfOn: 'Custom workflow on',
  chainWfOk: 'Looks runnable: {n} nodes · {s} samplers · {i} LoadImage.',
  chainWfWarn: 'Saves, but these placeholders are unknown and will stay literal: {list}',
  chainWfEmpty: 'Leave empty to use the built-in txt2img / img2img graphs.',
  chainWfDenoise: 'This entry sets denoise = {v}, but the workflow has no {{denoise}}, so {used} is used instead. Change the KSampler denoise to {{denoise}} for this value to apply.',
  chainWfDenoiseNone: 'the plugin default (0.4 for edits, 1 for draws)',
  chainAdvDenoiseHint: 'denoise only affects edits: a draw has no reference picture and always runs at 1. For this field or a one-off denoise to apply, the custom workflow must set the KSampler denoise to {{denoise}}.',
  chainUnetInAdv: 'using the bare UNet from Advanced',
  chainNeedUnetParts: 'bare UNet still needs a text encoder / VAE',
  chainExtra: 'Params',
  chainExtraTitle: 'Extra request body',
  chainExtraClose: 'Hide',
  chainExtraHint: 'Merged verbatim into this entry\'s POST body on every draw / edit. Animated models: {"output_format":"gif"}; a GIF with size gets upscaled, so clear the size too. Unknown fields make the endpoint error — delete them. Empty falls back to the global "Extra request body (JSON)" setting.',
  chainExtraPlaceholder: '{"output_format":"gif"}',
  chainExtraBad: 'Must be one JSON object, e.g. {"output_format":"gif"}',
  chainExtraOk: 'JSON parses; press "Save chain" to write it',
  chainExtraClear: 'Clear',
  chainExtraSet: 'set',
  chainJson: 'Advanced: JSON',
  chainJsonHint: 'Raw worlds.image.models — edit workflow, loras, steps, denoise and other advanced fields here. With no chain yet it opens pre-filled with a working example (a local ComfyUI tier with LoRA plus a cloud tier); swap ckpt / loras for your own file names, then Apply JSON and Save chain.',
  chainJsonApply: 'Apply JSON',
  chainJsonBack: 'Hide JSON',
  chainJsonApplied: 'JSON loaded — press "Save chain" to write it',
  chainBroken: 'This JSON will not parse',
  chainBrokenHint: 'Fix it, or clear the box and start over. Nothing changes until you save.',
  chainEmptyHint: 'No model chain yet: the single-backend settings below are in use. Add a local ComfyUI or a cloud entry to mix them — or open Advanced: JSON to start from a ready example (local ComfyUI with LoRA plus a cloud tier).',
  chainOrderHint: 'Top to bottom is the priority order.',
  chainNeedBase: 'missing endpoint',
  chainNeedCkpt: 'missing ckpt file name',
  chainNeedModel: 'missing model name',
  chainMoveUp: 'Up',
  chainMoveDown: 'Down',
  chainDel: 'Remove',
  chainBad: 'Model chain not saved',
  chainSave: 'Save chain',
  chainSaved: 'Model chain saved',
  chainTest: 'Test chain',
  chainTesting: 'Probing…',
  chainTestDirty: 'The chain has unsaved edits — press "Save chain" before testing',
  chainTestNone: 'Not tested yet. Press "Test chain" to try each entry.',
  endpoint: 'Endpoint',
  model: 'Model',
  params: 'Defaults',
  dir: 'Folder',
  timeout: 'Timeout',
  keyName: 'Secret name',
  keyState: 'API key',
  keyFrom: 'Key source',
  fromBot: 'deployment .env',
  setLabel: 'set',
  unsetLabel: 'missing',
  indexFile: 'Index file',
  keep: 'Keep',
  lastItem: 'Latest',
  lastError: 'Last error',
  none: 'none',
  runtime: 'Runtime',
  unknown: 'unknown',
  loadBad: 'Could not read the picture list',
};

const text = (language) => (language === 'en' ? EN : ZH);

/** 异常一律收敛成一行字。 */
function message(err) {
  if (err && typeof err === 'object' && 'message' in err) return String(err.message);
  return String(err);
}

/** 模型链的 JSON：读坏了要能接着说清是哪坏，所以不抛异常，返回 `{entries, error}`。 */
function parseChainJson(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return { entries: [], error: '' };
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return { entries: [], error: 'not an array / 不是数组' };
    const entries = parsed.filter((it) => it && typeof it === 'object' && !Array.isArray(it)).map((it) => {
      const entry = { ...it };
      // extraBody 允许手写成 JSON 字符串：读得懂就统一成对象，落盘时形状干净。
      if (typeof entry.extraBody === 'string') {
        const body = chainBodyValue(entry);
        if (body) entry.extraBody = body;
      }
      return entry;
    });
    return { entries, error: '' };
  } catch (err) {
    return { entries: [], error: message(err) };
  }
}

/** 面板里编辑的是对象数组，落盘的仍是 `worlds.image.models` 的 JSON 文本。 */
function chainToJson(entries) {
  const list = entries.map((entry) => {
    const out = { ...entry };
    if (!String(out.preset ?? '').trim()) out.preset = 'openai';
    return out;
  });
  return list.length ? JSON.stringify(list, null, 2) : '[]';
}

/** 一档的额外请求参数：对象直收，手写进来的 JSON 字符串也认；读不出来返回 null。 */
function chainBodyValue(entry) {
  const value = entry?.extraBody;
  if (!value) return null;
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 工作流里写死的 denoise（KSampler 那类节点的 inputs.denoise）：
 * 面板提醒里报个准数，用户才知道自己看到的是 0.4 还是别的。
 */
function literalDenoiseOf(workflow) {
  if (!workflow || typeof workflow !== 'object') return null;
  for (const node of Object.values(workflow)) {
    const value = node?.inputs?.denoise;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * 「高级：JSON」空着的时候给的范例：一档本地 ComfyUI（带 LoRA、采样参数）
 * + 一档云端。照着改就能用，不用去翻文档。
 */
function chainExampleJson() {
  return JSON.stringify([
    {
      name: 'local',
      preset: 'comfyui',
      baseUrl: 'http://127.0.0.1:8188',
      ckpt: 'sd_xl_base_1.0.safetensors',
      loras: [
        'add_detail.safetensors:0.6',
        { name: 'style_anime.safetensors', strength: 0.8, clipStrength: 0.5 },
      ],
      negative: 'lowres, blurry, watermark, text',
      steps: 25,
      cfg: 7,
      sampler: 'euler',
      scheduler: 'normal',
      denoise: 0.4,
    },
    {
      name: 'cloud',
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-image-1',
    },
  ], null, 2);
}

/** 一档的 LoRA 摊平成面板里能编辑的行：`name` / `strength` / `clipStrength`，字符串简写也收。 */
function chainLoraList(entry) {
  const raw = Array.isArray(entry?.loras) ? entry.loras : (entry?.loras ? [entry.loras] : []);
  return raw.map((it) => {
    if (typeof it === 'string') {
      const cut = it.lastIndexOf(':');
      const name = cut > 0 ? it.slice(0, cut) : it;
      const strength = cut > 0 ? it.slice(cut + 1) : '';
      return { name: name.trim(), strength: String(strength).trim(), clipStrength: '' };
    }
    const obj = it && typeof it === 'object' ? it : {};
    return {
      name: String(obj.name ?? '').trim(),
      strength: obj.strength === undefined || obj.strength === null ? '' : String(obj.strength),
      clipStrength: obj.clipStrength === undefined || obj.clipStrength === null ? '' : String(obj.clipStrength),
    };
  });
}

/** 面板里的 LoRA 行写回档位：没名字的丢掉，强度按数字存，CLIP 强度空着就不写。 */
function chainLorasSet(entry, list) {
  const out = [];
  for (const it of list) {
    const name = String(it?.name ?? '').trim();
    if (!name) continue;
    const num = (v) => {
      const n = Number(String(v ?? '').trim());
      return Number.isFinite(n) ? n : null;
    };
    const strength = num(it.strength);
    const clip = num(it.clipStrength);
    const one = { name, strength: strength === null ? 1 : strength };
    if (clip !== null) one.clipStrength = clip;
    out.push(one);
  }
  if (out.length) entry.loras = out;
  else delete entry.loras;
}

/** 自定义工作流能认的占位符（与 src/comfyui.js 的 WORKFLOW_VARS 同一口径）。 */
const WF_VARS = new Set([
  'prompt', 'negative', 'ckpt', 'unet', 'textEncoder', 'textEncoderType', 'vaeName',
  'width', 'height', 'size', 'steps', 'cfg',
  'sampler', 'scheduler', 'seed', 'denoise', 'image', 'image1', 'image2', 'image3', 'image4',
  'images', 'loras', 'prefix', 'filename', 'note',
  'hasImage', 'mode',
]);
const WF_ALIASES = {
  negativePrompt: 'negative', negative_prompt: 'negative', positive: 'prompt', promptText: 'prompt',
  step: 'steps', steps_count: 'steps', cfgScale: 'cfg', cfg_scale: 'cfg',
  ckptName: 'ckpt', checkpoint: 'ckpt', unetName: 'unet', vae: 'vaeName', vaeFile: 'vaeName',
  clip: 'textEncoder', clipName: 'textEncoder', lora: 'loras', loraString: 'loras',
  img: 'image', photo: 'image', picture: 'image', seedValue: 'seed', noise: 'denoise',
};

function scanWfPlaceholders(node, found) {
  if (typeof node === 'string') {
    for (const hit of node.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) found.add(hit[1]);
  } else if (Array.isArray(node)) {
    for (const item of node) scanWfPlaceholders(item, found);
  } else if (node && typeof node === 'object') {
    for (const value of Object.values(node)) scanWfPlaceholders(value, found);
  }
  return found;
}

/**
 * 面板侧的「这份工作流能不能跑」：规则与 src/comfyui.js 的 normalizeWorkflow 一致，
 * 返回 `{ workflow, error, warnings, stats }`，从不抛。
 */
function checkWorkflowJson(raw) {
  const fail = (error) => ({ workflow: null, error, warnings: [], stats: { nodes: 0, samplers: 0, images: 0 } });
  // 传进来的可能是文本框里的字符串，也可能是已经存好的对象（行里的「已用」标要用）
  const asObject = raw && typeof raw === 'object' ? raw : null;
  const text = asObject ? '' : String(raw ?? '').trim();
  if (!text && !asObject) return { workflow: null, error: '', warnings: [], stats: { nodes: 0, samplers: 0, images: 0 }, empty: true };
  let value;
  if (asObject) {
    value = asObject;
  } else {
    try {
      value = JSON.parse(text);
    } catch (err) {
      return fail(`JSON 解析失败：${String(err?.message ?? err)}。注释、行尾省略号、中文引号都会让它解析不了。`);
    }
  }
  if (Array.isArray(value)) return fail('最外层应该是对象（节点 id → 节点），不是数组。');
  if (!value || typeof value !== 'object') return fail('最外层应该是一个 JSON 对象。');
  if (value.prompt && typeof value.prompt === 'object' && !Array.isArray(value.prompt) && !('class_type' in value)) value = value.prompt;
  if (Array.isArray(value.nodes) && (Array.isArray(value.links) || Array.isArray(value.last_node_id))) {
    return fail('这是 ComfyUI 的「界面格式」（带 nodes / links），提交不了。用 ⚙ 菜单的「Save (API Format)」另存一份贴进来。');
  }
  const warnings = [];
  const nodes = {};
  for (const [id, node] of Object.entries(value)) {
    if (id === 'client_id' || id === 'extra_data' || id === 'number' || id === 'front') continue;
    if (!node || typeof node !== 'object' || Array.isArray(node)) return fail(`节点 ${id} 不是对象——每个键都该是「节点 id → {class_type, inputs}」。`);
    const classType = String(node.class_type ?? '').trim();
    if (!classType) return fail(`节点 ${id} 没有 class_type——多半是粘了别的 JSON。`);
    const inputs = node.inputs ?? {};
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return fail(`节点 ${id}（${classType}）的 inputs 不是对象。`);
    nodes[id] = { class_type: classType, inputs };
  }
  const ids = Object.keys(nodes);
  if (!ids.length) return fail('一个节点都没有：粘进来的这份不是工作流。');
  for (const [id, node] of Object.entries(nodes)) {
    for (const [field, val] of Object.entries(node.inputs)) {
      if (!Array.isArray(val) || val.length !== 2) continue;
      if (typeof val[0] === 'string' && Number.isInteger(val[1])) {
        if (!nodes[val[0]]) warnings.push(`节点 ${id} 的 ${field} 指向节点 ${val[0]}，模板里没有它。`);
      } else if (typeof val[0] === 'number') {
        warnings.push(`节点 ${id} 的 ${field} 是 [${val[0]}, ${val[1]}]，看着像界面格式的连线——第一个值必须是节点 id 字符串。`);
      }
    }
  }
  const used = [...scanWfPlaceholders(nodes, new Set())];
  for (const name of used) {
    if (WF_VARS.has(name) || /^image\d+$/.test(name)) continue;
    const guess = WF_ALIASES[name];
    warnings.push(`占位符 {{${name}}} 不认识${guess ? `（是不是想写 {{${guess}}}？）` : ''}；它会原样留在提交的工作流里。`);
  }
  if (!used.length) warnings.push('模板里没有 {{…}} 占位符：提示词、尺寸、种子都用模板里写死的值。');
  const count = (...names) => Object.values(nodes).filter((n) => names.includes(n.class_type)).length;
  return {
    workflow: nodes,
    error: '',
    warnings,
    stats: {
      nodes: ids.length,
      samplers: count('KSampler', 'KSamplerAdvanced', 'SamplerCustom', 'KSamplerSelect'),
      images: count('LoadImage'),
    },
  };
}

/** 一档是哪种：只认 comfyui，其余都当 OpenAI 兼容（和 src/chain.js 对齐）。 */
function chainKindOf(entry) {
  return String(entry?.preset ?? '').trim().toLowerCase() === 'comfyui' ? 'comfyui' : 'openai';
}

/** 这一档还差什么；齐了返回空串。 */
function chainRowProblem(entry, tx) {
  if (!String(entry?.baseUrl ?? '').trim()) return tx.chainNeedBase;
  if (chainKindOf(entry) === 'comfyui') {
    // 自定义工作流自己写文件名，这里不挑毛病。
    if (entry?.workflow) return '';
    if (String(entry?.unet ?? '').trim()) {
      const ok = String(entry?.textEncoder ?? '').trim() && String(entry?.vaeName ?? '').trim();
      return ok ? '' : tx.chainNeedUnetParts;
    }
    return String(entry?.ckpt ?? '').trim() ? '' : tx.chainNeedCkpt;
  }
  return String(entry?.model ?? '').trim() ? '' : tx.chainNeedModel;
}

/** 新加一档时别撞名：`local` → `local2` → `local3`。 */
function chainUniqueName(base, list) {
  const taken = new Set(list.map((it) => String(it?.name ?? '').trim()));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i += 1) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
  return `${base}-${Date.now().toString(36)}`;
}

function injectStyle(ctx) {
  const el = ctx.ui.h('style');
  el.textContent = STYLE;
  ctx.root.appendChild(el);
}

/** 缩略图与原图共用一份 object URL 缓存，卸载时统一撤销。 */
function makeUrlCache(ctx) {
  const urls = new Map();
  const forId = (id) => {
    const hit = urls.get(id);
    if (hit) return Promise.resolve(hit);
    return ctx.invokeBinary('blob', [id]).then((blob) => {
      const url = URL.createObjectURL(blob);
      urls.set(id, url);
      ctx.own({ dispose: () => { URL.revokeObjectURL(url); } });
      return url;
    });
  };
  const forget = (id) => {
    const url = urls.get(id);
    if (!url) return;
    urls.delete(id);
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* 撤销过就算了 */
    }
  };
  const forgetAll = () => {
    for (const id of [...urls.keys()]) forget(id);
  };
  return { forId, forget, forgetAll };
}

/**
 * 文件夹筛选条（作品页和参考图库共用）。
 *
 * 只认 getFolders() 里 `name !== ''` 的条目作为子文件夹 chip；根目录 chip 的数量取自
 * 那条 `name === ''` 的记录，不再硬编码 0，也不会再冒出一个空标签的野 chip。
 * `current()` 返回当前值（undefined=全部，''=根目录），`pick` 负责改值并重取。
 */
function paintFolderChips(ctx, box, tx, folders, allCount, current, pick) {
  box.replaceChildren();
  const list = Array.isArray(folders) ? folders.filter((f) => f && typeof f.name === 'string') : [];
  const root = list.find((f) => f.name === '');
  const rows = [
    { value: undefined, label: tx.folderAll, count: allCount },
    { value: '', label: tx.folderRoot, count: root ? root.count : 0 },
    ...list.filter((f) => f.name !== '').map((f) => ({ value: f.name, label: f.name, count: f.count })),
  ];
  for (const f of rows) {
    const btn = ctx.ui.h('button', `iw-chip${current() === f.value ? ' on' : ''}`);
    btn.type = 'button';
    btn.dataset.chip = f.value === undefined ? 'all' : f.value;
    btn.title = f.label;
    btn.textContent = f.label;
    if (f.count) btn.appendChild(ctx.ui.h('span', 'n', String(f.count)));
    btn.addEventListener('click', () => {
      if (current() === f.value) return;
      pick(f.value);
    });
    box.appendChild(btn);
  }
}

/** 文件夹列表的签名：名字 + 张数，顺序跟 `folders()` 一致；轮询靠它发现"只多了个空文件夹"。 */
function foldersKey(folders) {
  return (Array.isArray(folders) ? folders : [])
    .filter((f) => f && typeof f.name === 'string')
    .map((f) => `${f.name}:${f.count ?? 0}`)
    .join('|');
}

/** 从拖放事件里取磁盘绝对路径：Chromium 会给 file:// 的 uri-list 和纯文本两种。 */
function dropPaths(event) {
  const data = event?.dataTransfer;
  if (!data) return [];
  const raw = [data.getData('text/uri-list'), data.getData('text/plain')].filter(Boolean).join('\n');
  const out = [];
  for (const line of String(raw).split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    if (!/^file:\/\//i.test(text)) continue;
    let p = '';
    try {
      p = decodeURIComponent(new URL(text).pathname);
    } catch {
      continue;
    }
    p = p.replace(/^\/([a-zA-Z]:)/, '$1');
    if (p) out.push(p);
  }
  return [...new Set(out)];
}

/** 把拖进来的文件读成 base64：Electron 32+ 的渲染进程拿不到 File.path，只能发字节。 */
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error || new Error('读取失败'));
    reader.readAsDataURL(file);
  });
}

// ---------------------------------------------------------------------------
// 作品页
// ---------------------------------------------------------------------------

function galleryPanel(ctx) {
  const tx = text(ctx.language);
  injectStyle(ctx);

  const sheet = ctx.ui.sheet({ title: tx.galleryTitle, en: tx.galleryEn || undefined, desc: tx.galleryDesc });
  ctx.root.appendChild(sheet.el);
  const body = sheet.body;

  const stats = ctx.ui.statgrid();
  body.appendChild(stats);

  const rowbar = ctx.ui.rowbar();
  const connBox = ctx.ui.h('div', 'iw-conn');
  rowbar.appendChild(connBox);
  rowbar.appendChild(ctx.ui.h('span', 'grow'));
  body.appendChild(rowbar);

  const actions = ctx.ui.actions();
  body.appendChild(actions);

  const note = ctx.ui.msgline('');
  body.appendChild(note);

  // 翻页：页码从 0 起，每页张数可选；服务端只回当前这一页，图再多也不怕。
  const PAGE_SIZES = [15, 30, 45];
  let pageSize = PAGE_SIZES[0];
  let page = 0;
  let total = 0;

  const pager = ctx.ui.rowbar();
  body.appendChild(pager);
  const sizeSel = ctx.ui.select({ cls: 'mono' });
  for (const n of PAGE_SIZES) {
    const opt = ctx.ui.h('option', null, String(n));
    opt.value = String(n);
    sizeSel.appendChild(opt);
  }
  sizeSel.value = String(pageSize);
  const pageInfo = ctx.ui.h('span', 'iw-sub', '');
  const prevBtn = ctx.ui.button(tx.pagePrev, { size: 'sm', onClick: () => { jump(-1); } });
  const nextBtn = ctx.ui.button(tx.pageNext, { size: 'sm', onClick: () => { jump(1); } });
  pager.append(ctx.ui.h('span', 'iw-sub', tx.pageSize), sizeSel, prevBtn, pageInfo, nextBtn);

  // 文件夹筛选：磁盘上的子文件夹会原样出现在这里（和参考图库同一套规则）。
  let folder;
  let totalAll = 0;
  const chips = ctx.ui.h('div', 'iw-chips');
  body.appendChild(chips);
  const paintChips = (folders) => paintFolderChips(ctx, chips, tx, folders, totalAll, () => folder, (next) => {
    folder = next;
    page = 0;
    void reload(false);
  });

  const grid = ctx.ui.h('div', 'iw-grid');
  body.appendChild(grid);

  const urls = makeUrlCache(ctx);
  let focusId = '';
  let lastCount = -1;
  // 文件夹签名：只新建了空文件夹、张数没变时，轮询也要能发现（顺序固定，按名字拼）。
  let lastFolders = '';
  let seq = 0;

  const pageCount = () => Math.max(1, Math.ceil(total / pageSize));
  const paintPager = () => {
    pageInfo.textContent = tx.pageInfo.replace('{p}', String(page + 1)).replace('{n}', String(pageCount()));
  };
  const jump = (step) => {
    const next = page + step;
    if (next < 0 || next >= pageCount()) return;
    page = next;
    void reload(false);
  };
  sizeSel.addEventListener('change', () => {
    const picked = Number(sizeSel.value);
    const nextSize = PAGE_SIZES.includes(picked) ? picked : PAGE_SIZES[0];
    if (nextSize === pageSize) return;
    const first = page * pageSize;
    pageSize = nextSize;
    page = Math.floor(first / pageSize);
    void reload(false);
  });

  const setConn = (label, tone) => {
    connBox.textContent = '';
    connBox.appendChild(ctx.ui.pill(label, tone));
  };
  const say = (line) => {
    note.textContent = line || '';
  };

  const render = (data) => {
    const items = Array.isArray(data?.items) ? data.items : [];
    total = typeof data?.count === 'number' ? data.count : items.length;
    totalAll = typeof data?.total === 'number' ? data.total : total;
    lastCount = totalAll;
    lastFolders = foldersKey(data?.folders);
    if (typeof data?.offset === 'number' && pageSize > 0) page = Math.floor(data.offset / pageSize);
    paintPager();
    paintChips(data?.folders);
    stats.replaceChildren(
      ctx.ui.stat({ k: tx.count, v: String(totalAll) }),
      ctx.ui.stat({ k: tx.bytes, v: ctx.ui.fmt.bytes(data?.totalBytes ?? 0) }),
      ctx.ui.stat({ k: tx.shown, v: String(items.length) }),
    );
    grid.replaceChildren();
    if (!total) {
      grid.appendChild(ctx.ui.h('div', 'iw-empty', folder ? tx.folderEmpty : tx.empty));
      return;
    }
    for (const item of items) grid.appendChild(card(item));
    if (focusId) {
      const hit = grid.querySelector(`[data-id="${focusId}"]`);
      if (hit) {
        hit.classList.add('iw-hit');
        hit.scrollIntoView({ block: 'nearest' });
      }
      focusId = '';
    }
  };

  const card = (item) => {
    const el = ctx.ui.h('div', 'iw-card');
    el.dataset.id = item.id;

    const img = ctx.ui.h('img', 'iw-thumb');
    img.alt = item.note || item.prompt || item.id;
    img.loading = 'lazy';
    el.appendChild(img);
    urls.forId(item.id)
      .then((url) => {
        if (!ctx.signal.aborted) img.src = url;
      })
      .catch(() => {
        img.alt = `${tx.loadBad}: ${item.id}`;
      });

    const meta = ctx.ui.h('div', 'iw-meta');
    meta.appendChild(ctx.ui.h('div', 'iw-name', item.note || item.file));
    meta.appendChild(ctx.ui.h('div', 'iw-sub', `${item.id} · ${item.size || '?'} · ${ctx.ui.fmt.bytes(item.bytes)}`));
    meta.appendChild(ctx.ui.h('div', 'iw-sub', ctx.ui.fmt.clock(item.createdAt)));

    const bar = ctx.ui.h('div', 'iw-row');
    bar.append(
      ctx.ui.button(tx.big, { size: 'sm', onClick: () => openBig(item) }),
      ctx.ui.copyButton(item.path, { label: tx.copyPath }),
      ctx.ui.button(tx.remove, { variant: 'danger', size: 'sm', onClick: () => { void drop(item); } }),
    );
    meta.appendChild(bar);
    el.appendChild(meta);
    return el;
  };

  const openBig = (item) => {
    const wrap = ctx.ui.h('div', 'iw-big');
    const img = ctx.ui.h('img');
    img.alt = item.note || item.id;
    wrap.appendChild(img);
    wrap.appendChild(ctx.ui.h('div', 'iw-bigmeta', `${item.file} · ${item.size || '?'} · ${ctx.ui.fmt.bytes(item.bytes)} · ${item.model || tx.unknown}`));
    if (item.prompt) wrap.appendChild(ctx.ui.h('pre', 'iw-prompt', item.prompt));
    const bar = ctx.ui.actions();
    bar.append(
      ctx.ui.copyButton(item.path, { label: tx.copyPath }),
      ctx.ui.copyButton(item.id, { label: tx.copyId }),
    );
    wrap.appendChild(bar);
    ctx.ui.drawer(item.note || item.id, wrap);
    urls.forId(item.id)
      .then((url) => {
        if (!ctx.signal.aborted) img.src = url;
      })
      .catch((err) => ctx.ui.toast(message(err), 'bad'));
  };

  const reload = async (busy) => {
    const mine = ++seq;
    const release = busy ? ctx.ui.busy(tx.busier, tx.refresh) : null;
    try {
      let data = await ctx.invoke('list', [pageSize, page * pageSize, folder]);
      if (mine !== seq || ctx.signal.aborted) return;
      // 删到本页空了（或总数变少）就往回退一页再取一次。
      const count = typeof data?.count === 'number' ? data.count : 0;
      const lastPage = Math.max(0, Math.ceil(count / pageSize) - 1);
      if (page > lastPage) {
        page = lastPage;
        data = await ctx.invoke('list', [pageSize, page * pageSize, folder]);
        if (mine !== seq || ctx.signal.aborted) return;
      }
      render(data);
      say('');
    } catch (err) {
      if (mine !== seq) return;
      say(`${tx.loadBad}：${message(err)}`);
      ctx.ui.toast(`${tx.loadBad}：${message(err)}`, 'bad');
    } finally {
      if (release) release.dispose();
    }
  };

  /** 别的入口（对话里的 image_show）点名要看的图：先问它在第几页，再翻过去。 */
  const focusOn = async (id) => {
    try {
      const idx = await ctx.invoke('locate', [id]);
      if (Number.isFinite(idx) && idx >= 0) page = Math.floor(idx / pageSize);
    } catch {
      /* 定位不了就按当前页刷新 */
    }
    void reload(false);
  };

  const drop = async (item) => {
    const ok = await ctx.ui.confirm({ title: tx.removeAsk, body: `${tx.removeBody}\n${item.file}`, danger: true });
    if (!ok) return;
    try {
      await ctx.invoke('remove', [item.id]);
      urls.forget(item.id);
      await reload(false);
      ctx.ui.toast(tx.removed, 'ok');
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    }
  };

  const clearAll = async () => {
    const ok = await ctx.ui.confirm({ title: tx.clearAsk, body: tx.clearBody, danger: true });
    if (!ok) return;
    try {
      await ctx.invoke('clear', []);
      urls.forgetAll();
      page = 0;
      await reload(false);
      ctx.ui.toast(tx.cleared, 'ok');
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    }
  };

  const openFolder = async () => {
    try {
      const res = await ctx.invoke('openFolder', []);
      if (!res?.ok) ctx.ui.toast(res?.detail || tx.openFolderBad, 'bad');
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    }
  };

  const selfTest = async () => {
    const release = ctx.ui.busy(tx.busier, tx.selfTest);
    try {
      const res = await ctx.invoke('selftest', []);
      if (res?.item?.id) focusId = res.item.id;
      await reload(false);
      ctx.ui.toast(tx.selfTestDone, 'ok');
    } catch (err) {
      ctx.ui.toast(`${tx.selfTestBad}：${message(err)}`, 'bad');
    } finally {
      release.dispose();
    }
  };

  /** 刷新：先让世界重读一遍磁盘（新建文件夹、新落进来的图），再重取列表。 */
  const refreshNow = async () => {
    const release = ctx.ui.busy(tx.busier, tx.refresh);
    try {
      const res = await ctx.invoke('rescan');
      ctx.ui.toast(res?.synced ? tx.rescanDoneScan : tx.rescanDone, 'ok');
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    } finally {
      release.dispose();
    }
    await reload(false);
  };

  actions.append(
    ctx.ui.button(tx.refresh, { size: 'sm', onClick: () => { void refreshNow(); } }),
    ctx.ui.button(tx.openFolder, { size: 'sm', onClick: () => { void openFolder(); } }),
    ctx.ui.button(tx.selfTest, { size: 'sm', onClick: () => { void selfTest(); } }),
    ctx.ui.button(tx.clearAll, { variant: 'danger', size: 'sm', onClick: () => { void clearAll(); } }),
  );

  setConn(tx.connecting, 'plain');
  ctx.own(ctx.stream({
    open: () => setConn(tx.connected, 'on'),
    close: () => setConn(tx.connecting, 'off'),
    message: (raw) => {
      let frame = null;
      try {
        frame = JSON.parse(raw);
      } catch {
        return;
      }
      if (!frame || typeof frame !== 'object') return;
      switch (frame.t) {
        case 'ready':
          setConn(`${tx.connected} · ${frame.count ?? 0}`, 'on');
          break;
        case 'item':
          page = 0;
          if (frame.item?.id) focusId = frame.item.id;
          void reload(false);
          break;
        case 'focus':
          if (frame.id) {
            focusId = frame.id;
            void focusOn(frame.id);
          }
          break;
        case 'removed':
          if (frame.id) urls.forget(frame.id);
          void reload(false);
          break;
        case 'cleared':
          page = 0;
          urls.forgetAll();
          void reload(false);
          break;
        case 'error':
          ctx.ui.toast(frame.message || tx.unknown, 'bad');
          break;
        default:
          break;
      }
    },
  }));

  // 推送关掉时页面也能自己追上：只在张数变了以后重建。
  ctx.interval(() => {
    ctx.invoke('list', [1])
      .then((data) => {
        if (typeof data?.count === 'number' && (data.count !== lastCount || foldersKey(data?.folders) !== lastFolders)) void reload(false);
      })
      .catch(() => { /* 面板自己会显示错误，这里别刷屏 */ });
  }, 30000);

  paintPager();
  void reload(true);
}

// ---------------------------------------------------------------------------
// 参考图页
// ---------------------------------------------------------------------------

function refsPanel(ctx) {
  const tx = text(ctx.language);
  injectStyle(ctx);

  const sheet = ctx.ui.sheet({ title: tx.refsTitle, en: tx.refsEn || undefined, desc: tx.refsDesc });
  ctx.root.appendChild(sheet.el);
  const body = sheet.body;

  const stats = ctx.ui.statgrid();
  body.appendChild(stats);

  const actions = ctx.ui.actions();
  body.appendChild(actions);

  const note = ctx.ui.msgline('');
  body.appendChild(note);
  const say = (line) => {
    note.textContent = line || '';
  };
  // 拖放诊断：常驻一行计数，拖动时看它就知道事件有没有到页面。
  const diagLine = ctx.ui.h('div', 'hint mono', tx.dragDiag0);
  body.appendChild(diagLine);

  // 添加区：路径（可浏览、可多张）+ 名字（留空就用文件名/交给桌宠）。
  // 落进哪个文件夹由下面选中的 chip 决定，所以这里不再单放一个文件夹输入框。
  const addBox = ctx.ui.h('div', 'iw-addr');
  const pathInput = ctx.ui.input({ placeholder: tx.refsPathPh });
  const nameInput = ctx.ui.input({ placeholder: tx.refsNamePh });
  const pickBtn = ctx.ui.button(tx.refsPick, { size: 'sm', onClick: () => { void pickFile(); } });
  // 原生多选：不依赖拖放、也不受宿主单文件选择器限制——一次能选多张，直接读字节入库。
  const fileInput = ctx.ui.h('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/png,image/jpeg,image/webp';
  fileInput.multiple = true;
  if (fileInput.style) fileInput.style.display = 'none';
  fileInput.addEventListener('change', () => { void uploadPicked(); });
  const multiBtn = ctx.ui.button(tx.refsMulti, { size: 'sm', onClick: () => { if (typeof fileInput.click === 'function') fileInput.click(); } });
  const addBtn = ctx.ui.button(tx.refsDoAdd, { variant: 'primary', size: 'sm', onClick: () => { void add(); } });
  addBox.append(pathInput, nameInput, pickBtn, multiBtn, addBtn);
  const addSection = ctx.ui.section(tx.refsAdd, tx.folderTip);
  addSection.appendChild(addBox);
  body.appendChild(addSection);
  body.appendChild(fileInput);

  let folder;
  let totalAll = 0;
  const chips = ctx.ui.h('div', 'iw-chips');
  body.appendChild(chips);

  const grid = ctx.ui.h('div', 'iw-grid iw-drop');
  body.appendChild(grid);

  const urls = makeUrlCache(ctx);
  let total = 0;
  let seq = 0;
  let lastCount = -1;
  let lastFolders = '';

  const paintChips = (folders) => paintFolderChips(ctx, chips, tx, folders, totalAll, () => folder, (next) => {
    folder = next;
    void reload(false);
  });

  const render = (data) => {
    const items = Array.isArray(data?.items) ? data.items : [];
    total = typeof data?.count === 'number' ? Math.max(data.count, items.length) : items.length;
    totalAll = typeof data?.total === 'number' ? Math.max(data.total, total) : total;
    lastCount = totalAll;
    lastFolders = foldersKey(data?.folders);
    paintChips(data?.folders);
    stats.replaceChildren(
      ctx.ui.stat({ k: tx.refsCount, v: String(total) }),
      ctx.ui.stat({ k: tx.bytes, v: ctx.ui.fmt.bytes(data?.totalBytes ?? 0) }),
      ctx.ui.stat({ k: tx.shown, v: String(items.length) }),
    );
    grid.replaceChildren();
    if (!items.length) {
      grid.appendChild(ctx.ui.h('div', 'iw-empty', tx.refsEmpty));
      return;
    }
    for (const item of items) grid.appendChild(card(item));
  };

  const card = (item) => {
    const el = ctx.ui.h('div', 'iw-card');
    el.dataset.id = item.id;
    const img = ctx.ui.h('img', 'iw-thumb');
    img.alt = item.name || item.file;
    img.loading = 'lazy';
    el.appendChild(img);
    urls.forId(item.id)
      .then((url) => {
        if (!ctx.signal.aborted) img.src = url;
      })
      .catch(() => {
        img.alt = `${tx.loadBad}: ${item.id}`;
      });
    const meta = ctx.ui.h('div', 'iw-meta');
    const nameRow = ctx.ui.h('div', 'iw-name', item.name || item.file);
    if (item.folder) nameRow.appendChild(ctx.ui.h('span', 'iw-folder', item.folder));
    meta.appendChild(nameRow);
    meta.appendChild(ctx.ui.h('div', 'iw-sub', `${item.file} · ${ctx.ui.fmt.bytes(item.bytes)}${item.source ? ` · ${item.source}` : ''}`));
    const bar = ctx.ui.h('div', 'iw-row');
    bar.append(
      ctx.ui.button(tx.refsRename, { size: 'sm', onClick: () => askName(item) }),
      ctx.ui.copyButton(item.path, { label: tx.copyPath }),
      ctx.ui.button(tx.refsRemove, { variant: 'danger', size: 'sm', onClick: () => { void drop(item); } }),
    );
    meta.appendChild(bar);
    el.appendChild(meta);
    return el;
  };

  const askName = (item) => {
    const box = ctx.ui.h('div');
    const input = ctx.ui.input({ placeholder: item.name || item.file });
    input.value = item.name || '';
    const bar = ctx.ui.actions();
    const drawer = ctx.ui.drawer(tx.refsRenameAsk, box);
    bar.append(ctx.ui.button(tx.refsSave, {
      variant: 'primary',
      onClick: async () => {
        const name = input.value.trim();
        if (!name) {
          ctx.ui.toast(tx.refsNeedName, 'bad');
          return;
        }
        try {
          await ctx.invoke('rename', [item.id, name]);
          drawer.dispose();
          ctx.ui.toast(tx.refsRenamed, 'ok');
          await reload(false);
        } catch (err) {
          ctx.ui.toast(message(err), 'bad');
        }
      },
    }));
    box.append(ctx.ui.h('div', 'iw-sub', item.file), input, bar);
  };

  /** 一张张往库里塞（面板「添加」和拖放共用）：新图落到当前选中的文件夹里。
   *  `uploads` 是 `{ name, data(base64) }`：拖放来的图没有绝对路径，走字节上传。 */
  const addPaths = async (paths, uploads = []) => {
    const list = paths.map((p) => String(p ?? '').trim()).filter(Boolean);
    const blobs = uploads.filter((b) => b && b.data);
    if (!list.length && !blobs.length) {
      ctx.ui.toast(tx.refsNeedPath, 'bad');
      return 0;
    }
    const target = folder === undefined ? '' : folder;
    const total = list.length + blobs.length;
    let added = 0;
    let named = false;
    let lastName = '';
    for (const payload of [...list, ...blobs]) {
      try {
        const res = await ctx.invoke('add', [payload, {
          name: total === 1 ? nameInput.value.trim() : '',
          folder: target,
          source: '',
        }]);
        if (res?.ok !== false) added += 1;
        if (res?.renamed) named = true;
        lastName = res?.item?.name || (typeof payload === 'string'
          ? String(payload).split(/[\\/]/).pop()
          : String(payload?.name || '').replace(/\.[^.]+$/, '')) || '';
      } catch (err) {
        const label = typeof payload === 'string' ? payload : String(payload?.name || '图片');
        ctx.ui.toast(`${label}：${message(err)}`, 'bad');
      }
    }
    if (added) {
      const one = total === 1 ? lastName : '';
      ctx.ui.toast(one ? `${tx.refsAdded}：${one}` : `${tx.refsAdded} ${added} 张${target ? ` · ${target}` : ''}`, 'ok');
      if (named) ctx.ui.toast(tx.refsPet, 'ok');
      await reload(false);
    }
    return added;
  };

  // 原生 <input type="file" multiple> 选中的图：读成字节交给世界端，一次多张。
  const uploadPicked = async () => {
    const files = [...(fileInput.files || [])];
    if (!files.length) return;
    const uploads = [];
    for (const file of files) {
      try {
        uploads.push({ name: file.name, data: await fileToBase64(file) });
      } catch (err) {
        ctx.ui.toast(`${file.name}：${message(err)}`, 'bad');
      }
    }
    try { fileInput.value = ''; } catch { /* 清空选择，方便再选同一批 */ }
    await addPaths([], uploads);
  };

  const add = async () => {
    const raw = pathInput.value.trim();
    if (!raw) {
      ctx.ui.toast(tx.refsNeedPath, 'bad');
      return;
    }
    // 一行一个，或分号隔开，一次可以贴/添好几张。
    const paths = raw.split(/[\r\n;；]+/).map((s) => s.trim()).filter(Boolean);
    const release = ctx.ui.busy(tx.busier, tx.refsDoAdd);
    try {
      const n = await addPaths(paths);
      if (n) {
        pathInput.value = '';
        nameInput.value = '';
      }
    } finally {
      release.dispose();
    }
  };

  const pickFile = async () => {
    if (typeof ctx.pickPath !== 'function') {
      ctx.ui.toast(tx.refsPickBad, 'bad');
      return;
    }
    try {
      // 宿主的选择器一次只回一张；连点几次就攒成多张（用分号隔开），再一起「添加」。
      const picked = await ctx.pickPath({ kind: 'file', title: tx.refsAdd });
      const p = typeof picked === 'string' ? picked : (picked?.path || picked?.file || '');
      if (!p) return;
      const cur = pathInput.value.trim();
      pathInput.value = cur ? `${cur}; ${p}` : p;
      if (!nameInput.value) nameInput.value = String(p).split(/[\\/]/).pop() || '';
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    }
  };

  // 拖放：整块面板都能接（不只是展示区）。
  // 监听挂在 window 的捕获阶段——最外层，卡片、输入框、任何遮罩都盖不住；
  // 展示区自己再挂一份，兼容「假 DOM」测试。
  // 诊断：面板里常驻一行计数，拖动时能看到事件到底有没有到页面。
  let dragHits = 0;
  let dropHits = 0;
  const inPanel = (event) => {
    const target = event?.target;
    if (target && typeof sheet.el.contains === 'function' && sheet.el.contains(target)) return true;
    const x = Number(event?.clientX);
    const y = Number(event?.clientY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (typeof sheet.el.getBoundingClientRect !== 'function') return false;
    const rect = sheet.el.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  };
  // 同一个事件在 window 和展示区各触发一次，只计一次数。
  const seen = (event) => {
    if (!event || typeof event !== 'object') return false;
    if (event.__iwDropSeen) return true;
    try {
      Object.defineProperty(event, '__iwDropSeen', { value: true, configurable: true });
    } catch {
      return false;
    }
    return false;
  };
  const showDiag = (event, inside) => {
    if (typeof diagLine.textContent !== 'undefined') {
      diagLine.textContent = `${tx.dragDiag} drag ${dragHits} / drop ${dropHits} / ${inside ? tx.dragDiagIn : tx.dragDiagOut}`;
    }
  };
  const dragOn = (event, forced = false) => {
    if (!forced && !seen(event)) dragHits += 1;
    if (event?.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    const inside = forced || inPanel(event);
    showDiag(event, inside);
    // 页面级一律挡掉默认行为，免得把图片拖成「用浏览器打开文件」。
    event?.preventDefault?.();
    if (!inside) return;
    sheet.el.classList.add('iw-drop-on');
    say(tx.refsDropNow);
  };
  const dragOff = () => {
    sheet.el.classList.remove('iw-drop-on');
  };
  const onDrop = (event, forced = false) => {
    if (!forced && !seen(event)) dropHits += 1;
    event?.preventDefault?.();
    const inside = forced || inPanel(event);
    showDiag(event, inside);
    dragOff();
    if (!inside) return;
    event?.stopPropagation?.();
    const paths = dropPaths(event);
    const files = [...(event?.dataTransfer?.files || [])]
      .filter((f) => /^image\//i.test(f?.type || '') || /\.(png|jpe?g|webp)$/i.test(String(f?.name || '')));
    if (!paths.length && !files.length) {
      ctx.ui.toast(tx.refsDropBad, 'bad');
      return;
    }
    void (async () => {
      const uploads = [];
      for (const file of files) {
        try {
          uploads.push({ name: file.name, data: await fileToBase64(file) });
        } catch (err) {
          ctx.ui.toast(`${file.name}：${message(err)}`, 'bad');
        }
      }
      await addPaths(paths, uploads);
    })();
  };
  const gridDrag = (event) => dragOn(event, true);
  const gridDrop = (event) => onDrop(event, true);
  grid.addEventListener('dragover', gridDrag);
  grid.addEventListener('dragenter', gridDrag);
  grid.addEventListener('dragleave', dragOff);
  grid.addEventListener('drop', gridDrop);

  const view = sheet.el.ownerDocument?.defaultView || (typeof window === 'undefined' ? null : window);
  const winDrag = (event) => dragOn(event, false);
  const winDrop = (event) => onDrop(event, false);
  view?.addEventListener('dragover', winDrag, true);
  view?.addEventListener('dragenter', winDrag, true);
  view?.addEventListener('dragleave', dragOff, true);
  view?.addEventListener('drop', winDrop, true);
  const stopDrag = () => {
    sheet.el.classList.remove('iw-drop-on');
    view?.removeEventListener('dragover', winDrag, true);
    view?.removeEventListener('dragenter', winDrag, true);
    view?.removeEventListener('dragleave', dragOff, true);
    view?.removeEventListener('drop', winDrop, true);
  };
  if (ctx.signal && typeof ctx.signal.addEventListener === 'function') {
    ctx.signal.addEventListener('abort', stopDrag, { once: true });
  } else if (typeof ctx.own === 'function') {
    ctx.own({ dispose: stopDrag });
  }

  const drop = async (item) => {
    const ok = await ctx.ui.confirm({ title: tx.refsRemoveAsk, body: `${tx.refsRemoveBody}\n${item.file}`, danger: true });
    if (!ok) return;
    try {
      await ctx.invoke('remove', [item.id]);
      urls.forget(item.id);
      await reload(false);
      ctx.ui.toast(tx.refsRemoved, 'ok');
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    }
  };

  const openFolder = async () => {
    try {
      const res = await ctx.invoke('openFolder', []);
      if (!res?.ok) ctx.ui.toast(res?.detail || tx.openFolderBad, 'bad');
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    }
  };

  const reload = async (busy) => {
    const mine = ++seq;
    const release = busy ? ctx.ui.busy(tx.busier, tx.refresh) : null;
    try {
      const data = await ctx.invoke('list', [120, folder]);
      if (mine !== seq || ctx.signal.aborted) return;
      render(data);
      say('');
    } catch (err) {
      if (mine !== seq) return;
      say(`${tx.loadBad}：${message(err)}`);
    } finally {
      if (release) release.dispose();
    }
  };

  /** 刷新：重读磁盘上的文件夹（新建的、空着的都算），再重取列表。 */
  const refreshNow = async () => {
    const release = ctx.ui.busy(tx.busier, tx.refresh);
    try {
      const res = await ctx.invoke('rescan');
      ctx.ui.toast(res?.synced ? tx.rescanDoneScan : tx.rescanDone, 'ok');
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    } finally {
      release.dispose();
    }
    await reload(false);
  };

  actions.append(
    ctx.ui.button(tx.refresh, { size: 'sm', onClick: () => { void refreshNow(); } }),
    ctx.ui.button(tx.openFolder, { size: 'sm', onClick: () => { void openFolder(); } }),
  );

  // 推送关掉时页面也能自己追上：张数或文件夹变了就重取（新建的空文件夹也算）。
  ctx.interval(() => {
    ctx.invoke('list', [1])
      .then((data) => {
        if (typeof data?.count === 'number' && (data.count !== lastCount || foldersKey(data?.folders) !== lastFolders)) void reload(false);
      })
      .catch(() => { /* 面板自己会显示错误，这里别刷屏 */ });
  }, 30000);

  void reload(true);
}

// ---------------------------------------------------------------------------
// 状态页
// ---------------------------------------------------------------------------

function statusPanel(ctx) {
  const tx = text(ctx.language);
  injectStyle(ctx);

  const sheet = ctx.ui.sheet({ title: tx.statusTitle, en: tx.statusEn || undefined, desc: tx.statusDesc });
  ctx.root.appendChild(sheet.el);
  const body = sheet.body;

  const stats = ctx.ui.statgrid();
  body.appendChild(stats);

  const keyCard = ctx.ui.section(tx.keyField, tx.keyHint);
  const keyRow = ctx.ui.actions();
  const keyInput = ctx.ui.input({ type: 'password', placeholder: tx.keyPlaceholder, cls: 'mono' });
  keyRow.append(
    ctx.ui.field(tx.keyField, keyInput),
    ctx.ui.button(tx.saveKey, { variant: 'primary', size: 'sm', onClick: () => { void saveKey(); } }),
    ctx.ui.button(tx.clearKey, { size: 'sm', onClick: () => { void clearKey(); } }),
  );
  keyCard.appendChild(keyRow);
  body.appendChild(keyCard);

  // 模型链：面板里是一串可排序的小卡片，落盘仍是 worlds.image.models 的 JSON。
  let chainEdit = [];
  let chainBroken = '';
  let chainDirty = false;
  let chainProbe = null;
  let chainAdvEntry = null;
  /** 正在编辑自定义工作流的那一档（本地 ComfyUI 才有）。 */
  let chainWfEntry = null;
  /** 正在编辑「额外请求参数」的那一档（云端档才有）。 */
  let chainExtraEntry = null;
  /** 额外参数还没通过校验的草稿：重画这一行时把打字的内容还回去，别把人写了一半的 JSON 冲掉。 */
  const chainExtraDrafts = new Map();
  let chainJsonShown = false;

  const chainCard = ctx.ui.section(tx.chainTitle, tx.chainDesc);
  const chainOrderLine = ctx.ui.h('div', 'iw-sub', tx.chainOrderHint);
  const chainHead = ctx.ui.h('div', 'iw-chainhead');
  chainHead.append(
    ctx.ui.h('span', null, '#'),
    ctx.ui.h('span', null, tx.chainName),
    ctx.ui.h('span', null, tx.chainKind),
    ctx.ui.h('span', null, tx.chainBase),
    ctx.ui.h('span', null, tx.chainWhere),
  );
  const chainRows = ctx.ui.h('div', 'iw-chain');
  const chainEmptyLine = ctx.ui.msgline(tx.chainEmptyHint);
  const chainBar = ctx.ui.actions();
  const chainTestBox = ctx.ui.h('div', 'iw-sub', tx.chainTestNone);
  const chainJsonWrap = ctx.ui.h('div');
  const chainJson = ctx.ui.textarea({ rows: 8, cls: 'mono', placeholder: tx.chainPlaceholder });
  const chainJsonBar = ctx.ui.actions();
  chainJsonWrap.append(
    ctx.ui.h('div', 'iw-sub', tx.chainJsonHint),
    chainJson,
    chainJsonBar,
  );
  chainJsonBar.append(
    ctx.ui.button(tx.chainJsonApply, { size: 'sm', onClick: () => { applyChainJson(); } }),
    ctx.ui.button(tx.chainJsonBack, { size: 'sm', onClick: () => { toggleChainJson(false); } }),
  );
  chainJsonWrap.style.display = 'none';
  chainBar.append(
    ctx.ui.button(tx.chainSave, { size: 'sm', variant: 'primary', onClick: () => { void saveChain(); } }),
    ctx.ui.button(tx.chainTest, { size: 'sm', onClick: () => { void testChain(); } }),
    ctx.ui.button(tx.chainAddComfyui, { size: 'sm', onClick: () => { addChainEntry('comfyui'); } }),
    ctx.ui.button(tx.chainAddCloud, { size: 'sm', onClick: () => { addChainEntry('openai'); } }),
    ctx.ui.button(tx.chainJson, { size: 'sm', onClick: () => { toggleChainJson(); } }),
  );
  chainCard.append(chainOrderLine, chainHead, chainRows, chainEmptyLine, chainBar, chainTestBox, chainJsonWrap);
  body.appendChild(chainCard);

  /** 一行一档：名称、类型、地址、模型/ckpt，加排序与删除。 */
  const chainRowOf = (entry, index) => {
    const kind = chainKindOf(entry);
    const row = ctx.ui.h('div', 'iw-chainrow');
    row.appendChild(ctx.ui.h('span', 'iw-sub', String(index + 1)));

    const bad = ctx.ui.h('div', 'iw-chainbad');
    const syncBad = () => {
      const problem = chainRowProblem(entry, tx);
      bad.textContent = problem ? `第 ${index + 1} 档：${problem}` : '';
      bad.style.display = problem ? '' : 'none';
    };

    const name = ctx.ui.input({ value: String(entry.name ?? ''), placeholder: tx.chainNamePlaceholder, cls: 'mono' });
    name.addEventListener('input', () => {
      entry.name = name.value.trim();
      markChainDirty();
    });

    const kindSel = ctx.ui.select({ cls: 'mono' });
    for (const pair of [['openai', tx.chainKindOpenai], ['comfyui', tx.chainKindComfyui]]) {
      const opt = ctx.ui.h('option', null, pair[1]);
      opt.value = pair[0];
      kindSel.appendChild(opt);
    }
    kindSel.value = kind;
    kindSel.addEventListener('change', () => {
      entry.preset = kindSel.value === 'comfyui' ? 'comfyui' : 'openai';
      if (entry.preset !== 'comfyui' && chainAdvEntry === entry) chainAdvEntry = null;
      if (entry.preset !== 'comfyui' && chainWfEntry === entry) chainWfEntry = null;
      if (entry.preset === 'comfyui' && chainExtraEntry === entry) chainExtraEntry = null;
      markChainDirty();
      renderChain();
    });

    const base = ctx.ui.input({
      value: String(entry.baseUrl ?? ''),
      placeholder: kind === 'comfyui' ? 'http://127.0.0.1:8188' : 'https://api.openai.com/v1',
      cls: 'mono',
    });
    base.addEventListener('input', () => {
      entry.baseUrl = base.value.trim();
      markChainDirty();
      syncBad();
    });

    const whereKey = kind === 'comfyui' ? 'ckpt' : 'model';
    const where = ctx.ui.input({
      value: String(entry[whereKey] ?? ''),
      placeholder:
        kind === 'comfyui'
          ? (String(entry.unet ?? '').trim() ? tx.chainUnetInAdv : 'sd_xl_base_1.0.safetensors')
          : 'gpt-image-1',
      cls: 'mono',
    });
    where.addEventListener('input', () => {
      entry[whereKey] = where.value.trim();
      markChainDirty();
      syncBad();
    });

    const tools = ctx.ui.h('div', 'iw-chaintools');
    if (kind === 'comfyui') {
      const wfCount = entry.workflow ? (() => {
        const got = checkWorkflowJson(entry.workflow);
        return got.workflow ? ` · ${tx.chainWfOn}` : '';
      })() : '';
      if (wfCount) tools.append(ctx.ui.h('span', 'iw-sub', `${tx.chainWf}${wfCount}`));
      tools.append(
        ctx.ui.button(tx.chainWf, {
          size: 'sm',
          onClick: () => {
            chainWfEntry = chainWfEntry === entry ? null : entry;
            if (chainWfEntry) chainAdvEntry = null;
            renderChain();
          },
        }),
        ctx.ui.button(tx.chainAdv, {
          size: 'sm',
          onClick: () => {
            chainAdvEntry = chainAdvEntry === entry ? null : entry;
            if (chainAdvEntry) chainWfEntry = null;
            renderChain();
          },
        }),
      );
    } else {
      // 云端档：额外请求参数（动图模型的 output_format 这类私有字段）。
      // 按钮文案保持干净的「参数」，有没有配用旁边的小字说，别让按钮名跟着状态变。
      if (chainBodyValue(entry)) tools.append(ctx.ui.h('span', 'iw-sub', `${tx.chainExtraSet}`));
      tools.append(
        ctx.ui.button(tx.chainExtra, {
          size: 'sm',
          onClick: () => {
            chainExtraEntry = chainExtraEntry === entry ? null : entry;
            if (chainExtraEntry) {
              chainAdvEntry = null;
              chainWfEntry = null;
            }
            renderChain();
          },
        }),
      );
    }
    tools.append(
      ctx.ui.button(tx.chainMoveUp, { size: 'sm', onClick: () => { moveChainEntry(index, -1); } }),
      ctx.ui.button(tx.chainMoveDown, { size: 'sm', onClick: () => { moveChainEntry(index, 1); } }),
      ctx.ui.button(tx.chainDel, { size: 'sm', onClick: () => { removeChainEntry(index); } }),
    );

    row.append(name, kindSel, base, where, tools, bad);
    syncBad();
    return row;
  };

  /** 一档的「高级参数」：多行 LoRA + 采样参数，只对本地 ComfyUI 档出现。 */
  const chainAdvBlock = (entry) => {
    const box = ctx.ui.h('div', 'iw-chainadv');
    const head = ctx.ui.h('div', 'iw-chainadvhead');
    head.append(
      ctx.ui.h('span', null, `${tx.chainAdvTitle} · ${String(entry.name || entry.ckpt || '')}`),
      ctx.ui.button(tx.chainAdvClose, {
        size: 'sm',
        onClick: () => {
          chainAdvEntry = null;
          renderChain();
        },
      }),
    );
    box.appendChild(head);

    // LoRA：摊平成可编辑的行，改完立刻写回这一档。
    const list = chainLoraList(entry);
    const loraBox = ctx.ui.h('div', 'iw-lorarows');
    const drawLoras = () => {
      loraBox.replaceChildren();
      if (!list.length) {
        loraBox.appendChild(ctx.ui.msgline(tx.chainAdvLoraEmpty));
        return;
      }
      list.forEach((it, i) => {
        const line = ctx.ui.h('div', 'iw-lorarow');
        const nm = ctx.ui.input({ value: it.name, placeholder: tx.chainAdvLoraName, cls: 'mono' });
        nm.addEventListener('input', () => {
          it.name = nm.value;
          chainLorasSet(entry, list);
          markChainDirty();
        });
        const st = ctx.ui.input({ value: it.strength, placeholder: '1', cls: 'mono' });
        st.addEventListener('input', () => {
          it.strength = st.value;
          chainLorasSet(entry, list);
          markChainDirty();
        });
        const cp = ctx.ui.input({ value: it.clipStrength, placeholder: '=', cls: 'mono' });
        cp.addEventListener('input', () => {
          it.clipStrength = cp.value;
          chainLorasSet(entry, list);
          markChainDirty();
        });
        line.append(
          nm,
          st,
          cp,
          ctx.ui.button(tx.chainDel, {
            size: 'sm',
            onClick: () => {
              list.splice(i, 1);
              chainLorasSet(entry, list);
              markChainDirty();
              drawLoras();
            },
          }),
        );
        loraBox.appendChild(line);
      });
    };
    drawLoras();
    const loraBar = ctx.ui.actions();
    loraBar.append(ctx.ui.button(tx.chainAdvLoraAdd, {
      size: 'sm',
      onClick: () => {
        list.push({ name: '', strength: '', clipStrength: '' });
        drawLoras();
      },
    }));
    box.append(ctx.ui.h('div', 'iw-sub', tx.chainAdvLora), loraBox, loraBar, ctx.ui.h('div', 'iw-sub', tx.chainAdvHint));

    /** 数字/文本字段改完就写回；清空就当没写（让 src/chain.js 用它的默认值）。 */
    const fieldOf = (key, placeholder) => {
      const raw = entry[key];
      const el = ctx.ui.input({ value: raw === undefined || raw === null ? '' : String(raw), placeholder, cls: 'mono' });
      el.addEventListener('input', () => {
        const v = el.value.trim();
        if (!v) delete entry[key];
        else {
          const num = Number(v);
          entry[key] = Number.isFinite(num) ? num : v;
        }
        markChainDirty();
      });
      return el;
    };

    const grid = ctx.ui.h('div', 'iw-chainadvgrid');
    const negative = ctx.ui.textarea({ rows: 2, cls: 'mono', placeholder: tx.chainAdvNegativePh });
    negative.value = String(entry.negative ?? '');
    negative.addEventListener('input', () => {
      entry.negative = negative.value;
      markChainDirty();
    });
    const negWrap = ctx.ui.h('div', 'iw-chainadvwide');
    negWrap.appendChild(ctx.ui.field(tx.chainAdvNegative, negative));

    const pick = (key, options, fallback) => {
      const sel = ctx.ui.select({ cls: 'mono' });
      const current = String(entry[key] ?? fallback);
      const all = options.includes(current) ? options : [current, ...options];
      for (const opt of all) {
        const el = ctx.ui.h('option', null, opt);
        el.value = opt;
        sel.appendChild(el);
      }
      sel.value = current;
      sel.addEventListener('change', () => {
        entry[key] = sel.value;
        markChainDirty();
      });
      return sel;
    };
    grid.append(
      negWrap,
      ctx.ui.field(tx.chainAdvSteps, fieldOf('steps', '25')),
      ctx.ui.field(tx.chainAdvCfg, fieldOf('cfg', '7')),
      ctx.ui.field(tx.chainAdvDenoise, fieldOf('denoise', '0.4')),
      ctx.ui.field(tx.chainAdvSampler, pick('sampler', ['euler', 'euler_ancestral', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_sde', 'ddim', 'heun', 'lms'], 'euler')),
      ctx.ui.field(tx.chainAdvScheduler, pick('scheduler', ['normal', 'karras', 'exponential', 'sgm_uniform', 'simple', 'ddim_uniform'], 'normal')),
    );
    box.append(grid, ctx.ui.h('div', 'iw-sub', tx.chainAdvDenoiseHint));

    // 裸 UNet 三件套（Anima / Flux）：三个文件 + 编码器类型。填了 UNet 就顶掉上面的 ckpt。
    const textField = (key, placeholder) => {
      const el = ctx.ui.input({ value: String(entry[key] ?? ''), placeholder, cls: 'mono' });
      el.addEventListener('input', () => {
        const v = el.value.trim();
        if (v) entry[key] = v;
        else delete entry[key];
        markChainDirty();
      });
      return el;
    };
    const modelGrid = ctx.ui.h('div', 'iw-chainadvgrid');
    modelGrid.append(
      ctx.ui.field(tx.chainAdvUnet, textField('unet', 'anima-base-v1.0.safetensors')),
      ctx.ui.field(tx.chainAdvTextEncoder, textField('textEncoder', 'qwen_3_06b_base.safetensors')),
      ctx.ui.field(
        tx.chainAdvTextEncoderType,
        pick('textEncoderType', ['stable_diffusion', 'sd3', 'flux', 'qwen_image', 'cosmos', 'lumina2'], 'stable_diffusion'),
      ),
      ctx.ui.field(tx.chainAdvVae, textField('vaeName', 'qwen_image_vae.safetensors')),
    );
    box.append(ctx.ui.h('div', 'iw-sub', tx.chainAdvModel), modelGrid, ctx.ui.h('div', 'iw-sub', tx.chainAdvModelHint));
    return box;
  };

  /** 一档的「自定义工作流」：整份 API JSON 贴进来，先校验再保存；空着就用内置流程。 */
  const chainWfBlock = (entry) => {
    const box = ctx.ui.h('div', 'iw-chainadv');
    const head = ctx.ui.h('div', 'iw-chainadvhead');
    head.append(
      ctx.ui.h('span', null, `${tx.chainWfTitle} · ${String(entry.name || entry.ckpt || '')}`),
      ctx.ui.button(tx.chainWfClose, {
        size: 'sm',
        onClick: () => {
          chainWfEntry = null;
          renderChain();
        },
      }),
    );

    const initial = entry.workflow ? JSON.stringify(entry.workflow, null, 2) : '';
    const area = ctx.ui.textarea({ rows: 12, cls: 'mono', placeholder: tx.chainWfPlaceholder });
    area.value = initial;
    const note = ctx.ui.msgline('');

    const say = (text, kind) => {
      note.textContent = text;
      note.style.color = kind === 'bad' ? '#d9534f' : kind === 'warn' ? '#c77c02' : '';
    };
    const describe = (got) => {
      if (got.empty) {
        say(tx.chainWfEmpty);
        return false;
      }
      if (got.error) {
        say(got.error, 'bad');
        return false;
      }
      const head2 = tx.chainWfOk.replace('{n}', got.stats.nodes).replace('{s}', got.stats.samplers).replace('{i}', got.stats.images);
      const notes = [];
      if (got.warnings.length) notes.push(`${tx.chainWfWarn.replace('{list}', '')}${got.warnings.join('；')}`);
      const wanted = entry.denoise;
      if (wanted !== undefined && wanted !== null && !/\{\{\s*denoise\s*\}\}/.test(area.value)) {
        notes.push(tx.chainWfDenoise.replace('{v}', String(wanted)).replace('{used}', literalDenoiseOf(got.workflow) ?? tx.chainWfDenoiseNone));
      }
      if (notes.length) say(`${head2}\n${notes.join('\n')}`, 'warn');
      else say(head2, 'ok');
      return true;
    };

    const check = () => {
      const got = checkWorkflowJson(area.value);
      describe(got);
      return got;
    };

    const bar = ctx.ui.h('div', 'iw-chainadvhead');
    bar.append(
      ctx.ui.button(tx.chainWfCheck, { size: 'sm', onClick: () => { check(); } }),
      ctx.ui.button(tx.chainWfSave, {
        size: 'sm',
        onClick: () => {
          const got = checkWorkflowJson(area.value);
          if (got.empty) {
            delete entry.workflow;
            markChainDirty();
            renderChain();
            return;
          }
          if (got.error) {
            describe(got);
            return;
          }
          entry.workflow = got.workflow;
          markChainDirty();
          describe(got);
          renderChain();
        },
      }),
      ctx.ui.button(tx.chainWfClear, {
        size: 'sm',
        onClick: () => {
          area.value = '';
          delete entry.workflow;
          markChainDirty();
          say(tx.chainWfEmpty);
        },
      }),
    );

    if (initial) describe(checkWorkflowJson(initial));
    else say(tx.chainWfEmpty);

    box.append(head, area, bar, note, ctx.ui.h('div', 'iw-sub', tx.chainWfHint));
    return box;
  };

  /**
   * 一档的「额外请求参数」：这些键每次出图 / 改图都会原样并进请求体（issue #5 的动图字段就走这里）。
   * 只对云端档出现；写进去的是对象，跟 `extraBody` 在 models JSON 里的形状一致。
   */
  const chainExtraBlock = (entry) => {
    const box = ctx.ui.h('div', 'iw-chainextra');
    const head = ctx.ui.h('div', 'iw-chainadvhead');
    head.append(
      ctx.ui.h('span', null, `${tx.chainExtraTitle} · ${String(entry.name || entry.model || '')}`),
      ctx.ui.button(tx.chainExtraClose, {
        size: 'sm',
        onClick: () => {
          chainExtraEntry = null;
          renderChain();
        },
      }),
    );

    const current = chainBodyValue(entry);
    const area = ctx.ui.textarea({ rows: 4, cls: 'mono', placeholder: tx.chainExtraPlaceholder });
    area.value = chainExtraDrafts.has(entry) ? chainExtraDrafts.get(entry) : (current ? JSON.stringify(current, null, 2) : '');
    const note = ctx.ui.msgline('');
    const say = (text, kind) => {
      note.textContent = text;
      note.style.color = kind === 'bad' ? '#d9534f' : kind === 'ok' ? '#3c9d5d' : '';
    };

    // 立刻校验、立刻写回这一档（跟上面几个输入框一样），写进配置仍要点「保存模型链」。
    const sync = () => {
      const raw = area.value.trim();
      if (!raw) {
        chainExtraDrafts.delete(entry);
        delete entry.extraBody;
        say('');
        markChainDirty();
        return false;
      }
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        chainExtraDrafts.set(entry, area.value);
        say(tx.chainExtraBad, 'bad');
        return false;
      }
      chainExtraDrafts.delete(entry);
      entry.extraBody = parsed;
      say(tx.chainExtraOk, 'ok');
      markChainDirty();
      return true;
    };

    area.addEventListener('input', () => { sync(); });
    const bar = ctx.ui.actions();
    bar.append(
      ctx.ui.button(tx.chainExtraClear, {
        size: 'sm',
        onClick: () => {
          area.value = '';
          chainExtraDrafts.delete(entry);
          delete entry.extraBody;
          say('');
          markChainDirty();
        },
      }),
    );

    if (area.value.trim()) sync();
    box.append(head, ctx.ui.h('div', 'iw-sub', tx.chainExtraHint), area, bar, note);
    return box;
  };

  const renderChain = () => {
    chainOrderLine.style.display = chainEdit.length ? '' : 'none';
    chainHead.style.display = chainEdit.length ? '' : 'none';
    chainEmptyLine.style.display = chainEdit.length || chainBroken ? 'none' : '';
    chainRows.replaceChildren();
    if (chainBroken) {
      chainRows.appendChild(ctx.ui.h('div', 'iw-sub', `${tx.chainBroken}：${chainBroken}`));
      chainRows.appendChild(ctx.ui.h('div', 'iw-sub', tx.chainBrokenHint));
    }
    chainEdit.forEach((entry, index) => {
      chainRows.appendChild(chainRowOf(entry, index));
      if (chainAdvEntry === entry) chainRows.appendChild(chainAdvBlock(entry));
      if (chainWfEntry === entry) chainRows.appendChild(chainWfBlock(entry));
      if (chainExtraEntry === entry) chainRows.appendChild(chainExtraBlock(entry));
    });
    // 链空着、且 JSON 框开着时，别用 `[]` 把里面的范例/草稿冲掉。
    if (!chainJsonShown || chainEdit.length || chainBroken) chainJson.value = chainToJson(chainEdit);
    chainTestBox.replaceChildren();
    if (chainProbe?.error) chainTestBox.appendChild(ctx.ui.h('div', 'iw-sub', chainProbe.error));
    for (const it of Array.isArray(chainProbe?.items) ? chainProbe.items : []) {
      const line = ctx.ui.h('div', 'iw-sub');
      line.appendChild(ctx.ui.pill(it.ok ? tx.setLabel : tx.unsetLabel, it.ok ? 'on' : 'off'));
      line.appendChild(ctx.ui.h('span', null, ` ${it.name} · ${it.preset} — ${it.detail}`));
      chainTestBox.appendChild(line);
    }
    if (!chainProbe) chainTestBox.textContent = tx.chainTestNone;
  };

  const markChainDirty = () => {
    chainDirty = true;
    chainProbe = null;
    chainTestBox.replaceChildren();
    chainTestBox.textContent = tx.chainTestNone;
  };

  const toggleChainJson = (force) => {
    chainJsonShown = typeof force === 'boolean' ? force : !chainJsonShown;
    chainJsonWrap.style.display = chainJsonShown ? '' : 'none';
    if (!chainJsonShown) return;
    const raw = chainJson.value.trim();
    // 空链打开时给一份现成范例（本地 ComfyUI + LoRA、云端各一档）；已有草稿就留着。
    if (!chainBroken && !chainEdit.length && (!raw || raw === '[]')) chainJson.value = chainExampleJson();
    else if (!raw || (chainEdit.length && raw === '[]')) chainJson.value = chainToJson(chainEdit);
  };

  const applyChainJson = () => {
    const parsed = parseChainJson(chainJson.value);
    chainEdit = parsed.entries;
    chainBroken = parsed.error;
    chainDirty = true;
    chainProbe = null;
    renderChain();
    if (parsed.error) ctx.ui.toast(`${tx.chainBroken}：${parsed.error}`, 'bad');
    else ctx.ui.toast(tx.chainJsonApplied, 'ok');
  };

  const addChainEntry = (kind) => {
    const entry = kind === 'comfyui'
      ? { name: chainUniqueName('local', chainEdit), preset: 'comfyui', baseUrl: 'http://127.0.0.1:8188', ckpt: '' }
      : { name: chainUniqueName('cloud', chainEdit), preset: 'openai', baseUrl: '', model: '' };
    chainEdit.push(entry);
    chainBroken = '';
    chainDirty = true;
    chainProbe = null;
    renderChain();
  };

  const moveChainEntry = (index, delta) => {
    const to = index + delta;
    if (to < 0 || to >= chainEdit.length) return;
    const [item] = chainEdit.splice(index, 1);
    chainEdit.splice(to, 0, item);
    chainDirty = true;
    chainProbe = null;
    renderChain();
  };

  const removeChainEntry = (index) => {
    const [gone] = chainEdit.splice(index, 1);
    if (gone === chainAdvEntry) chainAdvEntry = null;
    if (gone === chainWfEntry) chainWfEntry = null;
    if (gone === chainExtraEntry) chainExtraEntry = null;
    chainExtraDrafts.delete(gone);
    chainDirty = true;
    chainProbe = null;
    renderChain();
  };

  const kvBox = ctx.ui.h('div');
  body.appendChild(kvBox);

  const actions = ctx.ui.actions();
  body.appendChild(actions);

  const note = ctx.ui.msgline('');
  body.appendChild(note);

  let currentDir = '';

  const render = (s) => {
    currentDir = String(s?.dir ?? '');
    stats.replaceChildren(
      ctx.ui.stat({ k: tx.count, v: String(s?.count ?? 0) }),
      ctx.ui.stat({ k: tx.bytes, v: ctx.ui.fmt.bytes(s?.totalBytes ?? 0) }),
      ctx.ui.stat({ k: tx.keyState, v: ctx.ui.pill(s?.keySet ? tx.setLabel : tx.unsetLabel, s?.keySet ? 'on' : 'off') }),
      ctx.ui.stat({ k: tx.model, v: String(s?.model || '—') }),
    );
    kvBox.replaceChildren(ctx.ui.kv([
      { k: tx.endpoint, v: s?.baseUrl || '—' },
      { k: tx.params, v: `${s?.size || '—'} · ${s?.quality || '—'} · ${s?.format || '—'}` },
      { k: tx.timeout, v: ctx.ui.fmt.duration(s?.timeoutMs ?? 0) },
      { k: tx.keyName, v: ctx.ui.h('span', 'mono', s?.keyName || '') },
      {
        k: tx.keyFrom,
        v: s?.keyFrom === 'bot' ? tx.fromBot : tx.none,
      },
      { k: tx.dir, v: ctx.ui.h('span', 'mono', currentDir) },
      { k: tx.indexFile, v: ctx.ui.h('span', 'mono', s?.indexFile || '') },
      { k: tx.keep, v: String(s?.keep ?? 0) },
      { k: tx.lastItem, v: s?.lastItemAt ? ctx.ui.fmt.clock(s.lastItemAt) : tx.none },
      { k: tx.lastError, v: s?.lastError || tx.none },
      { k: tx.runtime, v: `Node ${s?.node ?? '?'} · ${s?.platform ?? '?'}` },
    ]));
    keyInput.placeholder = s?.keySet ? tx.keyPlaceholderSet : tx.keyPlaceholder;
    if (!chainDirty) {
      const parsed = parseChainJson(s?.models);
      chainEdit = parsed.entries;
      chainBroken = parsed.error;
      renderChain();
    }
  };

  const load = async (busy) => {
    const release = busy ? ctx.ui.busy(tx.busier, tx.statusTitle) : null;
    try {
      const s = await ctx.invoke('state', []);
      if (ctx.signal.aborted) return;
      render(s);
    } catch (err) {
      note.textContent = message(err);
      ctx.ui.toast(message(err), 'bad');
    } finally {
      if (release) release.dispose();
    }
  };

  const saveChain = async () => {
    if (chainBroken) {
      ctx.ui.toast(`${tx.chainBroken}：${chainBroken}`, 'bad');
      return;
    }
    const missing = chainEdit.map((entry, index) => ({ index, problem: chainRowProblem(entry, tx) })).find((it) => it.problem);
    if (missing) {
      ctx.ui.toast(`${tx.chainBad}：第 ${missing.index + 1} 档${missing.problem}`, 'bad');
      return;
    }
    const release = ctx.ui.busy(tx.busier, tx.chainSave);
    try {
      await ctx.setConfig('world:image', { 'worlds.image.models': chainToJson(chainEdit) });
      chainDirty = false;
      chainProbe = null;
      note.textContent = tx.chainSaved;
      ctx.ui.toast(tx.chainSaved, 'ok');
      await load(false);
    } catch (err) {
      note.textContent = `${tx.chainBad}：${message(err)}`;
      ctx.ui.toast(`${tx.chainBad}：${message(err)}`, 'bad');
    } finally {
      release.dispose();
    }
  };

  const testChain = async () => {
    if (chainDirty) {
      ctx.ui.toast(tx.chainTestDirty, 'bad');
      return;
    }
    const release = ctx.ui.busy(tx.chainTesting, tx.chainTest);
    try {
      const res = await ctx.invoke('probe', []);
      chainProbe = res && typeof res === 'object' ? res : { at: '', error: '', items: [] };
      renderChain();
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    } finally {
      release.dispose();
    }
  };

  const saveKey = async () => {
    const value = keyInput.value.trim();
    if (!value) {
      ctx.ui.toast(tx.keyEmpty, 'bad');
      return;
    }
    const release = ctx.ui.busy(tx.busier, tx.saveKey);
    try {
      const s = await ctx.invoke('setKey', [value]);
      keyInput.value = '';
      render(s);
      note.textContent = tx.keySaved;
      ctx.ui.toast(tx.keySaved, 'ok');
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    } finally {
      release.dispose();
    }
  };

  const clearKey = async () => {
    const ok = await ctx.ui.confirm({ title: tx.clearKey, body: tx.clearKeyBody, danger: true });
    if (!ok) return;
    try {
      const s = await ctx.invoke('clearKey', []);
      render(s);
      note.textContent = tx.keyCleared;
      ctx.ui.toast(tx.keyCleared, 'ok');
    } catch (err) {
      ctx.ui.toast(message(err), 'bad');
    }
  };

  const selfTest = async () => {
    const release = ctx.ui.busy(tx.busier, tx.selfTest);
    try {
      await ctx.invoke('selftest', []);
      await load(false);
      ctx.ui.toast(tx.selfTestDone, 'ok');
    } catch (err) {
      ctx.ui.toast(`${tx.selfTestBad}：${message(err)}`, 'bad');
    } finally {
      release.dispose();
    }
  };

  actions.append(
    ctx.ui.button(tx.refresh, { size: 'sm', onClick: () => { void load(true); } }),
    ctx.ui.button(tx.selfTest, { size: 'sm', onClick: () => { void selfTest(); } }),
    ctx.ui.copyButton(() => currentDir, { label: tx.copyDir }),
  );

  void load(true);
}

export default {
  panels: {
    gallery: { mount: galleryPanel },
    refs: { mount: refsPanel },
    status: { mount: statusPanel },
  },
};
