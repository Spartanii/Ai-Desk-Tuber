import type { Locale } from '../i18n/translations';
import type { PluginPermission } from './packageProtocol';
import { LOCAL_PACK_TOAST_COPY } from './packageToastCopy.ts';

export interface ExtensionHubCopy {
  title: string;
  close: string;
  tabRepo: string;
  tabWearing: string;
  tabInstalled: string;
  disclaimerTitle: string;
  disclaimerBody: string;
  repoPlaceholder: string;
  repoLoad: string;
  repoLoading: string;
  repoLoadTemplate: string;
  repoUseTemplate: string;
  sectionCharacters: string;
  sectionAccessories: string;
  sectionPlugins: string;
  useCharacter: string;
  activeCharacter: string;
  addToStage: string;
  wear: string;
  wearing: string;
  takeOff: string;
  pluginDeclarativeBadge: string;
  pluginSandboxBadge: string;
  pluginActiveBadge: string;
  pluginPendingBadge: string;
  enablePlugin: string;
  disablePlugin: string;
  trustAndRun: string;
  stopPlugin: string;
  viewSource: string;
  triggerExpression: string;
  playMotion: string;
  stopMotion: string;
  applyTheme: string;
  clearTheme: string;
  shareHint: (specs: string) => string;
  installedEmpty: string;
  removeRepo: string;
  consentTitle: string;
  consentWarning: string;
  consentPermissions: string;
  consentNoPermissions: string;
  consentCancel: string;
  consentConfirm: string;
  widgetBadge: string;
  widgetMinimize: string;
  widgetExpand: string;
  widgetStop: string;
  localPackTitle: string;
  localPackHint: string;
  localPackPickZip: string;
  localPackPickFolder: string;
  localPackAssemble: string;
  localPackLoading: string;
  localPackUnload: string;
  localPackLoadedToast: (names: string) => string;
  localAvatarsFailedToast: (names: string) => string;
  localPackArchiveTooLarge: (mb: number) => string;
  localPackFileTooLarge: (path: string, mb: number) => string;
  localPackTotalTooLarge: (mb: number) => string;
  localPackTooManyFiles: (count: number) => string;
  assembler: LayerAssemblerCopy;
  permissions: Record<PluginPermission, string>;
}

export interface LayerAssemblerCopy {
  title: string;
  subtitle: string;
  characterNameLabel: string;
  characterNamePlaceholder: string;
  packIdPreview: (id: string) => string;
  dropzoneTitle: string;
  dropzoneHint: string;
  pickFiles: string;
  decoding: string;
  layerCount: (included: number, total: number) => string;
  colLayer: string;
  colSize: string;
  colRole: string;
  colSide: string;
  ignoreOption: string;
  sideCenter: string;
  sideLeft: string;
  sideRight: string;
  removeLayer: string;
  clearAll: string;
  cancel: string;
  downloadZip: string;
  previewInStudio: string;
  working: string;
  downloadedToast: (fileName: string) => string;
  mismatchBadge: string;
  warningsTitle: string;
  noFilesHint: string;
  groupLabels: Record<
    'face' | 'eyes' | 'mouth' | 'hair' | 'headwear' | 'body' | 'limbs' | 'cloth' | 'props',
    string
  >;
  errors: {
    NO_FILES: string;
    TOO_MANY_PARTS: (count: number, limit: number) => string;
    CANVAS_TOO_LARGE: (fileName: string, w: number, h: number, limit: number) => string;
    CANVAS_MISMATCH: (summary: string) => string;
    EMPTY_LAYER: (fileName: string) => string;
    MISSING_BASE_LAYER: string;
    INVALID_RGBA: (fileName: string) => string;
    UNSUPPORTED_FILE: (fileName: string) => string;
    DECODE_FAILED: (fileName: string) => string;
  };
  warnings: {
    DUPLICATE_ROLE: (fileName: string, partId: string) => string;
    MULTIPLE_FACE_BASE: (fileName: string, partId: string) => string;
    MISSING_FACE_BASE: string;
  };
}

const ZH_CN: ExtensionHubCopy = {
  title: '扩展中心（角色 / 配饰 / 插件）',
  close: '关闭',
  tabRepo: 'GitHub 仓库',
  tabWearing: '配饰 & 本地',
  tabInstalled: '已加载',
  disclaimerTitle: '第三方内容免责声明',
  disclaimerBody:
    '第三方 GitHub 仓库的角色、配饰与插件均由各自作者托管与维护，本项目不对第三方仓库内容负责。沙箱脚本插件默认暂停，仅在你明确授权后在隔离沙箱内运行。',
  repoPlaceholder: 'owner/repo 或 GitHub 仓库链接',
  repoLoad: '加载',
  repoLoading: '加载中…',
  repoLoadTemplate: '加载官方全能模板',
  repoUseTemplate: '使用模板创建仓库',
  sectionCharacters: '全量 Live2D 角色',
  sectionAccessories: '配饰挂件',
  sectionPlugins: '扩展小插件',
  useCharacter: '切换为主角',
  activeCharacter: '当前主角',
  addToStage: '加入舞台',
  wear: '戴上',
  wearing: '已佩戴',
  takeOff: '摘下',
  pluginDeclarativeBadge: '声明式 · 安全',
  pluginSandboxBadge: '沙箱脚本',
  pluginActiveBadge: '运行中',
  pluginPendingBadge: '待授权',
  enablePlugin: '启用',
  disablePlugin: '停用',
  trustAndRun: '信任并运行',
  stopPlugin: '停止',
  viewSource: '查看源码',
  triggerExpression: '触发表情',
  playMotion: '播放动作',
  stopMotion: '停止动作',
  applyTheme: '应用背景',
  clearTheme: '恢复默认',
  shareHint: (specs) => `分享链接将自动附带 ?pkg=${specs}`,
  installedEmpty: '尚未加载第三方 GitHub 仓库。输入 owner/repo 或点击上方「加载官方全能模板」即可体验。',
  removeRepo: '卸载仓库',
  consentTitle: '授权运行第三方沙箱插件',
  consentWarning:
    '该插件包含第三方脚本代码，将在无同源权限、禁止外联网络的严格沙箱 iframe 中运行。请确认你信任此仓库作者后再继续。',
  consentPermissions: '该插件申请以下 Studio 能力权限：',
  consentNoPermissions: '该插件未申请任何 Studio 控制权限。',
  consentCancel: '取消',
  consentConfirm: '我了解风险，信任并运行',
  widgetBadge: '第三方沙箱插件',
  widgetMinimize: '收起',
  widgetExpand: '展开',
  widgetStop: '停止插件',
  localPackTitle: '本地私有角色包（零上传离线渲染）',
  localPackHint: '直接导入本地 .zip 交付包或角色文件夹，全程浏览器本地解码渲染，不上传任何素材。',
  localPackPickZip: '导入角色包 (.zip)',
  localPackPickFolder: '导入角色文件夹',
  localPackAssemble: '拼装图层…',
  localPackLoading: '正在解析本地角色包…',
  localPackUnload: '卸载',
  ...LOCAL_PACK_TOAST_COPY['zh-CN'],
  localPackArchiveTooLarge: (mb) => `ZIP 文件超过 ${mb} MB 上限，已拒绝导入。`,
  localPackFileTooLarge: (path, mb) => `「${path}」解压后超过单文件 ${mb} MB 上限，已拒绝导入。`,
  localPackTotalTooLarge: (mb) => `角色素材解压后总计超过 ${mb} MB 上限，已拒绝导入。`,
  localPackTooManyFiles: (count) => `文件数量超过 ${count} 个上限，已拒绝导入。`,
  assembler: {
    title: '本地图层拼装',
    subtitle: '将同一画布尺寸的 PNG / WebP 图层在浏览器本地拼装为角色包，不上传任何素材。',
    characterNameLabel: '角色名称',
    characterNamePlaceholder: '例如：小猫 / MyAvatar',
    packIdPreview: (id) => `包 ID：${id}`,
    dropzoneTitle: '拖拽 PNG / WebP 图层到这里',
    dropzoneHint: '所有参与拼装的图层必须具有相同画布宽高，支持自动识别部位与手动校正。',
    pickFiles: '选择图层文件',
    decoding: '正在解码图层…',
    layerCount: (included, total) => `已启用 ${included} / ${total} 个图层`,
    colLayer: '图层',
    colSize: '尺寸',
    colRole: '部位角色',
    colSide: '左右',
    ignoreOption: '忽略（不打包）',
    sideCenter: 'C（居中）',
    sideLeft: 'L（角色左侧）',
    sideRight: 'R（角色右侧）',
    removeLayer: '移除图层',
    clearAll: '清空',
    cancel: '取消',
    downloadZip: '下载 ZIP',
    previewInStudio: '在舞台预览',
    working: '正在生成…',
    downloadedToast: (fileName) => `已下载角色包：${fileName}`,
    mismatchBadge: '尺寸不一致',
    warningsTitle: '提示',
    noFilesHint: '请先添加图层图片（至少包含 face_base、body_inner 或 body_generic 之一）。',
    groupLabels: {
      face: '面部',
      eyes: '眼睛',
      mouth: '嘴部',
      hair: '头发',
      headwear: '头饰 / 耳朵',
      body: '躯干',
      limbs: '四肢 / 尾巴',
      cloth: '服饰 / 飘带',
      props: '道具 / 兜底',
    },
    errors: {
      NO_FILES: '请至少添加一张未忽略的 PNG 或 WebP 图层。',
      TOO_MANY_PARTS: (count, limit) => `图层数量为 ${count}，超过上限 ${limit}。`,
      CANVAS_TOO_LARGE: (fileName, w, h, limit) => `「${fileName}」尺寸为 ${w}×${h}，超过上限 ${limit}×${limit}。`,
      CANVAS_MISMATCH: (summary) => `图层画布尺寸不一致，请统一尺寸或忽略冲突图层：${summary}`,
      EMPTY_LAYER: (fileName) => `「${fileName}」完全透明，没有可见像素。`,
      MISSING_BASE_LAYER: '缺少基础图层，请至少将一个图层指定为 face_base、body_inner 或 body_generic。',
      INVALID_RGBA: (fileName) => `「${fileName}」的 RGBA 像素数据长度无效。`,
      UNSUPPORTED_FILE: (fileName) => `「${fileName}」不是受支持的 PNG 或 WebP 图片。`,
      DECODE_FAILED: (fileName) => `无法解码图片「${fileName}」，请检查文件是否损坏。`,
    },
    warnings: {
      DUPLICATE_ROLE: (fileName, partId) => `「${fileName}」与其他图层角色重复，已重命名为 ${partId}。`,
      MULTIPLE_FACE_BASE: (fileName, partId) => `检测到多个 face_base，「${fileName}」已重命名为 ${partId}。`,
      MISSING_FACE_BASE: '未指定 face_base，头部锚点已根据身体图层估算。',
    },
  },
  permissions: {
    'params:read': '读取 Live2D 参数快照（不含摄像头画面）',
    'params:write': '写入受限范围内的 Live2D 姿态/表情参数',
    'expressions:trigger': '触发角色内置或扩展表情预设',
    'timeline:play': '播放关键帧动作时间轴',
    'ui:widget': '在画面角落显示可折叠的小挂件卡片',
    'storage:scoped': '在插件专属隔离空间保存少量配置（上限 64 KB）',
  },
};

const ZH_TW: ExtensionHubCopy = {
  ...ZH_CN,
  title: '擴充中心（角色 / 飾品 / 外掛）',
  close: '關閉',
  tabRepo: 'GitHub 倉庫',
  tabWearing: '飾品 & 本地',
  tabInstalled: '已載入',
  disclaimerTitle: '第三方內容免責聲明',
  disclaimerBody:
    '第三方 GitHub 倉庫的角色、飾品與外掛均由各自作者託管維護，本專案不對第三方內容負責。沙箱腳本外掛預設暫停，僅在您明確授權後於隔離沙箱內執行。',
  repoPlaceholder: 'owner/repo 或 GitHub 倉庫連結',
  repoLoad: '載入',
  repoLoading: '載入中…',
  repoLoadTemplate: '載入官方全能範本',
  repoUseTemplate: '使用範本建立倉庫',
  sectionCharacters: '全量 Live2D 角色',
  sectionAccessories: '飾品掛件',
  sectionPlugins: '擴充小外掛',
  useCharacter: '切換為主角',
  activeCharacter: '目前主角',
  addToStage: '加入舞台',
  pluginDeclarativeBadge: '宣告式 · 安全',
  pluginSandboxBadge: '沙箱腳本',
  pluginActiveBadge: '執行中',
  pluginPendingBadge: '待授權',
  enablePlugin: '啟用',
  disablePlugin: '停用',
  trustAndRun: '信任並執行',
  stopPlugin: '停止',
  viewSource: '檢視原始碼',
  consentTitle: '授權執行第三方沙箱外掛',
  consentConfirm: '我了解風險，信任並執行',
  widgetBadge: '第三方沙箱外掛',
  localPackTitle: '本地私有角色包（零上傳離線渲染）',
  localPackHint: '直接匯入本地 .zip 交付包或角色資料夾，全程瀏覽器本地解碼渲染，不上傳任何素材。',
  localPackPickZip: '匯入角色包 (.zip)',
  localPackPickFolder: '匯入角色資料夾',
  localPackAssemble: '拼裝圖層…',
  localPackLoading: '正在解析本地角色包…',
  localPackUnload: '卸載',
  ...LOCAL_PACK_TOAST_COPY['zh-TW'],
  localPackArchiveTooLarge: (mb) => `ZIP 檔案超過 ${mb} MB 上限，已拒絕匯入。`,
  localPackFileTooLarge: (path, mb) => `「${path}」解壓後超過單檔 ${mb} MB 上限，已拒絕匯入。`,
  localPackTotalTooLarge: (mb) => `角色素材解壓後總計超過 ${mb} MB 上限，已拒絕匯入。`,
  localPackTooManyFiles: (count) => `檔案數量超過 ${count} 個上限，已拒絕匯入。`,
  assembler: {
    title: '本地圖層拼裝',
    subtitle: '將相同畫布尺寸的 PNG / WebP 圖層在瀏覽器本地拼裝為角色包，不上傳任何素材。',
    characterNameLabel: '角色名稱',
    characterNamePlaceholder: '例如：小貓 / MyAvatar',
    packIdPreview: (id) => `包 ID：${id}`,
    dropzoneTitle: '拖曳 PNG / WebP 圖層到這裡',
    dropzoneHint: '所有參與拼裝的圖層必須具有相同畫布寬高，支援自動辨識部位與手動校正。',
    pickFiles: '選擇圖層檔案',
    decoding: '正在解碼圖層…',
    layerCount: (included, total) => `已啟用 ${included} / ${total} 個圖層`,
    colLayer: '圖層',
    colSize: '尺寸',
    colRole: '部位角色',
    colSide: '左右',
    ignoreOption: '忽略（不打包）',
    sideCenter: 'C（置中）',
    sideLeft: 'L（角色左側）',
    sideRight: 'R（角色右側）',
    removeLayer: '移除圖層',
    clearAll: '清空',
    cancel: '取消',
    downloadZip: '下載 ZIP',
    previewInStudio: '在舞台預覽',
    working: '正在產生…',
    downloadedToast: (fileName) => `已下載角色包：${fileName}`,
    mismatchBadge: '尺寸不一致',
    warningsTitle: '提示',
    noFilesHint: '請先加入圖層圖片（至少包含 face_base、body_inner 或 body_generic 之一）。',
    groupLabels: {
      face: '臉部',
      eyes: '眼睛',
      mouth: '嘴部',
      hair: '頭髮',
      headwear: '頭飾 / 耳朵',
      body: '軀幹',
      limbs: '四肢 / 尾巴',
      cloth: '服飾 / 飄帶',
      props: '道具 / 備援',
    },
    errors: {
      NO_FILES: '請至少加入一張未忽略的 PNG 或 WebP 圖層。',
      TOO_MANY_PARTS: (count, limit) => `圖層數量為 ${count}，超過上限 ${limit}。`,
      CANVAS_TOO_LARGE: (fileName, w, h, limit) => `「${fileName}」尺寸為 ${w}×${h}，超過上限 ${limit}×${limit}。`,
      CANVAS_MISMATCH: (summary) => `圖層畫布尺寸不一致，請統一尺寸或忽略衝突圖層：${summary}`,
      EMPTY_LAYER: (fileName) => `「${fileName}」完全透明，沒有可見像素。`,
      MISSING_BASE_LAYER: '缺少基礎圖層，請至少將一個圖層指定為 face_base、body_inner 或 body_generic。',
      INVALID_RGBA: (fileName) => `「${fileName}」的 RGBA 像素資料長度無效。`,
      UNSUPPORTED_FILE: (fileName) => `「${fileName}」不是受支援的 PNG 或 WebP 圖片。`,
      DECODE_FAILED: (fileName) => `無法解碼圖片「${fileName}」，請檢查檔案是否損壞。`,
    },
    warnings: {
      DUPLICATE_ROLE: (fileName, partId) => `「${fileName}」與其他圖層角色重複，已重新命名為 ${partId}。`,
      MULTIPLE_FACE_BASE: (fileName, partId) => `偵測到多個 face_base，「${fileName}」已重新命名為 ${partId}。`,
      MISSING_FACE_BASE: '未指定 face_base，頭部錨點已依據身體圖層估算。',
    },
  },
};

const EN: ExtensionHubCopy = {
  title: 'Extensions (Characters / Accessories / Plugins)',
  close: 'Close',
  tabRepo: 'GitHub Repo',
  tabWearing: 'Accessories',
  tabInstalled: 'Installed',
  disclaimerTitle: 'Third-Party Content Notice',
  disclaimerBody:
    'Third-party GitHub characters, accessories, and plugins are hosted and maintained by their authors. LangCore Live2D Studio is not responsible for third-party content. Sandboxed script plugins stay paused until you explicitly approve them.',
  repoPlaceholder: 'owner/repo or GitHub repository URL',
  repoLoad: 'Load',
  repoLoading: 'Loading…',
  repoLoadTemplate: 'Load official 3-in-1 template',
  repoUseTemplate: 'Create repo from template',
  sectionCharacters: 'Full Live2D Characters',
  sectionAccessories: 'Accessories',
  sectionPlugins: 'Plugins & Add-ons',
  useCharacter: 'Set as Main',
  activeCharacter: 'Active Main',
  addToStage: 'Add to Stage',
  wear: 'Wear',
  wearing: 'Wearing',
  takeOff: 'Take off',
  pluginDeclarativeBadge: 'Declarative · Safe',
  pluginSandboxBadge: 'Sandboxed JS',
  pluginActiveBadge: 'Running',
  pluginPendingBadge: 'Approval needed',
  enablePlugin: 'Enable',
  disablePlugin: 'Disable',
  trustAndRun: 'Trust & Run',
  stopPlugin: 'Stop',
  viewSource: 'View source',
  triggerExpression: 'Expression',
  playMotion: 'Play Motion',
  stopMotion: 'Stop Motion',
  applyTheme: 'Apply Theme',
  clearTheme: 'Reset Theme',
  shareHint: (specs) => `Share links automatically include ?pkg=${specs}`,
  installedEmpty: 'No third-party GitHub repositories loaded yet. Enter owner/repo or click "Load official 3-in-1 template".',
  removeRepo: 'Unload Repo',
  consentTitle: 'Approve Third-Party Sandboxed Plugin',
  consentWarning:
    'This plugin runs third-party code inside an isolated sandboxed iframe (no same-origin access, outbound network blocked by CSP). Only approve repositories you trust.',
  consentPermissions: 'Requested Studio capabilities:',
  consentNoPermissions: 'This plugin requests no Studio control permissions.',
  consentCancel: 'Cancel',
  consentConfirm: 'I understand — Trust & Run',
  widgetBadge: '3rd-party sandbox plugin',
  widgetMinimize: 'Minimize',
  widgetExpand: 'Expand',
  widgetStop: 'Stop plugin',
  localPackTitle: 'Local Private Character Pack (Zero Upload)',
  localPackHint: 'Import a local .zip archive or character folder. Decoded and rendered 100% locally in your browser without uploading assets.',
  localPackPickZip: 'Import Pack (.zip)',
  localPackPickFolder: 'Import Folder',
  localPackAssemble: 'Assemble Layers…',
  localPackLoading: 'Parsing local character pack…',
  localPackUnload: 'Unload',
  ...LOCAL_PACK_TOAST_COPY.en,
  localPackArchiveTooLarge: (mb) => `The ZIP file is larger than the ${mb} MB limit. Import rejected.`,
  localPackFileTooLarge: (path, mb) => `"${path}" is larger than ${mb} MB when unpacked. Import rejected.`,
  localPackTotalTooLarge: (mb) => `The character files are larger than ${mb} MB in total when unpacked. Import rejected.`,
  localPackTooManyFiles: (count) => `The package has more than ${count} files. Import rejected.`,
  assembler: {
    title: 'Assemble Local Layers',
    subtitle: 'Combine same-size PNG or WebP RGBA layers into a local character pack entirely in your browser.',
    characterNameLabel: 'Character name',
    characterNamePlaceholder: 'e.g. MyAvatar',
    packIdPreview: (id) => `Pack ID: ${id}`,
    dropzoneTitle: 'Drop PNG or WebP layer files here',
    dropzoneHint: 'All active layers must share identical canvas dimensions. Auto-guessed roles can be adjusted below.',
    pickFiles: 'Choose Layer Files',
    decoding: 'Decoding layers…',
    layerCount: (included, total) => `${included} of ${total} layers active`,
    colLayer: 'Layer',
    colSize: 'Size',
    colRole: 'Role',
    colSide: 'Side',
    ignoreOption: 'Ignore (skip)',
    sideCenter: 'C (Center)',
    sideLeft: 'L (Character left)',
    sideRight: 'R (Character right)',
    removeLayer: 'Remove layer',
    clearAll: 'Clear all',
    cancel: 'Cancel',
    downloadZip: 'Download ZIP',
    previewInStudio: 'Preview in Studio',
    working: 'Assembling…',
    downloadedToast: (fileName) => `Downloaded ${fileName}`,
    mismatchBadge: 'Size mismatch',
    warningsTitle: 'Notes',
    noFilesHint: 'Add layer images first (include at least one face_base, body_inner, or body_generic layer).',
    groupLabels: {
      face: 'Face',
      eyes: 'Eyes',
      mouth: 'Mouth',
      hair: 'Hair',
      headwear: 'Headwear / Ears',
      body: 'Body / Torso',
      limbs: 'Limbs / Tail',
      cloth: 'Cloth / Trims',
      props: 'Props / Fallback',
    },
    errors: {
      NO_FILES: 'Add at least one active PNG or WebP layer.',
      TOO_MANY_PARTS: (count, limit) => `Too many layers (${count}). Maximum allowed is ${limit}.`,
      CANVAS_TOO_LARGE: (fileName, w, h, limit) => `"${fileName}" is ${w}×${h}, exceeding the ${limit}×${limit} limit.`,
      CANVAS_MISMATCH: (summary) => `Canvas sizes must match. Resize or ignore mismatched layers: ${summary}`,
      EMPTY_LAYER: (fileName) => `"${fileName}" is completely transparent with no visible pixels.`,
      MISSING_BASE_LAYER: 'Missing base layer. Assign at least one layer to face_base, body_inner, or body_generic.',
      INVALID_RGBA: (fileName) => `"${fileName}" has an invalid RGBA buffer length.`,
      UNSUPPORTED_FILE: (fileName) => `"${fileName}" is not a supported PNG or WebP image.`,
      DECODE_FAILED: (fileName) => `Failed to decode "${fileName}". Check that the file is not corrupted.`,
    },
    warnings: {
      DUPLICATE_ROLE: (fileName, partId) => `"${fileName}" shares a role with another layer and was renamed to ${partId}.`,
      MULTIPLE_FACE_BASE: (fileName, partId) => `Multiple face_base layers found; "${fileName}" was renamed to ${partId}.`,
      MISSING_FACE_BASE: 'No face_base layer assigned; head anchors were estimated from the body layer.',
    },
  },
  permissions: {
    'params:read': 'Read Live2D parameter snapshots (never webcam video)',
    'params:write': 'Write bounded Live2D pose/expression parameters',
    'expressions:trigger': 'Trigger built-in or plugin expression presets',
    'timeline:play': 'Play keyframe motion timelines',
    'ui:widget': 'Display a collapsible corner widget card',
    'storage:scoped': 'Store small plugin-scoped settings (up to 64 KB)',
  },
};

const JA: ExtensionHubCopy = {
  ...EN,
  title: '拡張センター（キャラ / アクセ / プラグイン）',
  close: '閉じる',
  tabRepo: 'GitHub リポジトリ',
  tabWearing: 'アクセ & ローカル',
  tabInstalled: '読込済み',
  disclaimerTitle: 'サードパーティ免責事項',
  disclaimerBody:
    'サードパーティ GitHub リポジトリのキャラクター・アクセサリー・プラグインは各作者が管理しています。本プロジェクトは第三者コンテンツについて責任を負いません。サンドボックススクリプトは明示的な承認後にのみ実行されます。',
  repoLoad: '読込',
  repoLoading: '読込中…',
  repoLoadTemplate: '公式テンプレートを読み込む',
  repoUseTemplate: 'テンプレートから作成',
  sectionCharacters: 'フル Live2D キャラクター',
  sectionAccessories: 'アクセサリー',
  sectionPlugins: 'プラグイン',
  trustAndRun: '信頼して実行',
  consentTitle: 'サードパーティプラグインの実行承認',
  consentCancel: 'キャンセル',
  consentConfirm: '理解しました・信頼して実行',
  localPackTitle: 'ローカル非公開キャラパック（アップロードなし）',
  localPackHint: 'ローカルの .zip またはフォルダを直接読み込みます。ブラウザ内で完結し、素材は外部送信されません。',
  localPackPickZip: 'パック読込 (.zip)',
  localPackPickFolder: 'フォルダ読込',
  localPackAssemble: 'レイヤーを組立て…',
  localPackLoading: 'ローカルパックを解析中…',
  localPackUnload: '解除',
  ...LOCAL_PACK_TOAST_COPY.ja,
  localPackArchiveTooLarge: (mb) => `ZIP ファイルが上限の ${mb} MB を超えているため、読み込みを中止しました。`,
  localPackFileTooLarge: (path, mb) => `「${path}」は展開後に上限の ${mb} MB を超えるため、読み込みを中止しました。`,
  localPackTotalTooLarge: (mb) => `キャラ素材の展開後の合計が上限の ${mb} MB を超えるため、読み込みを中止しました。`,
  localPackTooManyFiles: (count) => `ファイル数が上限の ${count} 個を超えるため、読み込みを中止しました。`,
  assembler: {
    title: 'ローカルレイヤー組立て',
    subtitle: '同じキャンバスサイズの PNG / WebP レイヤーをブラウザ内でキャラパックに組み立てます。素材は外部送信されません。',
    characterNameLabel: 'キャラクター名',
    characterNamePlaceholder: '例：ミケ / MyAvatar',
    packIdPreview: (id) => `パック ID: ${id}`,
    dropzoneTitle: 'PNG / WebP レイヤーをここにドロップ',
    dropzoneHint: '有効なすべてのレイヤーは同じキャンバスサイズである必要があります。自動判定された部位は変更できます。',
    pickFiles: 'レイヤーファイルを選択',
    decoding: 'レイヤーをデコード中…',
    layerCount: (included, total) => `${total} 件中 ${included} 件のレイヤーが有効`,
    colLayer: 'レイヤー',
    colSize: 'サイズ',
    colRole: '部位ロール',
    colSide: '左右',
    ignoreOption: '無視（除外）',
    sideCenter: 'C（中央）',
    sideLeft: 'L（キャラ左）',
    sideRight: 'R（キャラ右）',
    removeLayer: 'レイヤーを削除',
    clearAll: 'すべてクリア',
    cancel: 'キャンセル',
    downloadZip: 'ZIP をダウンロード',
    previewInStudio: 'ステージでプレビュー',
    working: '生成中…',
    downloadedToast: (fileName) => `${fileName} をダウンロードしました`,
    mismatchBadge: 'サイズ不一致',
    warningsTitle: 'メモ',
    noFilesHint: '先にレイヤー画像を追加してください（face_base・body_inner・body_generic のいずれかが必須です）。',
    groupLabels: {
      face: '顔',
      eyes: '目',
      mouth: '口',
      hair: '髪',
      headwear: '頭飾り・耳',
      body: '体・胴体',
      limbs: '腕・脚・尻尾',
      cloth: '衣装・リボン',
      props: '小物・汎用',
    },
    errors: {
      NO_FILES: '有効な PNG または WebP レイヤーを 1 つ以上追加してください。',
      TOO_MANY_PARTS: (count, limit) => `レイヤー数（${count}）が上限（${limit}）を超えています。`,
      CANVAS_TOO_LARGE: (fileName, w, h, limit) => `「${fileName}」のサイズ（${w}×${h}）が上限（${limit}×${limit}）を超えています。`,
      CANVAS_MISMATCH: (summary) => `キャンバスサイズが一致しません。サイズを揃えるか、不一致のレイヤーを無視してください: ${summary}`,
      EMPTY_LAYER: (fileName) => `「${fileName}」は完全に透明で、表示されるピクセルがありません。`,
      MISSING_BASE_LAYER: 'ベースレイヤーがありません。face_base・body_inner・body_generic のいずれかを 1 つ以上指定してください。',
      INVALID_RGBA: (fileName) => `「${fileName}」の RGBA データ長が無効です。`,
      UNSUPPORTED_FILE: (fileName) => `「${fileName}」は非対応のファイル形式です（PNG / WebP のみ）。`,
      DECODE_FAILED: (fileName) => `「${fileName}」のデコードに失敗しました。ファイルが破損していないか確認してください。`,
    },
    warnings: {
      DUPLICATE_ROLE: (fileName, partId) => `「${fileName}」は他のレイヤーとロールが重複したため ${partId} に変更しました。`,
      MULTIPLE_FACE_BASE: (fileName, partId) => `複数の face_base が見つかったため、「${fileName}」を ${partId} に変更しました。`,
      MISSING_FACE_BASE: 'face_base がないため、頭部の基準点は体のレイヤーから推定しました。',
    },
  },
};

const KO: ExtensionHubCopy = {
  ...EN,
  title: '확장 센터 (캐릭터 / 액세서리 / 플러그인)',
  close: '닫기',
  tabRepo: 'GitHub 저장소',
  tabWearing: '액세서리 & 로컬',
  tabInstalled: '로드됨',
  disclaimerTitle: '서드파티 콘텐츠 면책 고지',
  disclaimerBody:
    '서드파티 GitHub 저장소의 캐릭터, 액세서리 및 플러그인은 각 작성자가 호스팅하고 관리합니다. 본 프로젝트는 서드파티 콘텐츠에 책임을 지지 않습니다. 샌드박스 스크립트는 명시적 승인 후에만 실행됩니다.',
  repoLoad: '불러오기',
  repoLoading: '불러오는 중…',
  repoLoadTemplate: '공식 3-in-1 템플릿 불러오기',
  repoUseTemplate: '템플릿으로 저장소 만들기',
  sectionCharacters: '풀 Live2D 캐릭터',
  sectionAccessories: '액세서리',
  sectionPlugins: '플러그인',
  trustAndRun: '신뢰 및 실행',
  consentTitle: '서드파티 샌드박스 플러그인 실행 승인',
  consentCancel: '취소',
  consentConfirm: '이해했습니다 · 신뢰 및 실행',
  localPackTitle: '로컬 비공개 캐릭터 팩 (업로드 없음)',
  localPackHint: '로컬 .zip 파일이나 폴더를 직접 불러옵니다. 브라우저 내부에서만 처리되며 에셋이 외부로 전송되지 않습니다.',
  localPackPickZip: '팩 불러오기 (.zip)',
  localPackPickFolder: '폴더 불러오기',
  localPackAssemble: '레이어 조립…',
  localPackLoading: '로컬 캐릭터 팩 분석 중…',
  localPackUnload: '해제',
  ...LOCAL_PACK_TOAST_COPY.ko,
  localPackArchiveTooLarge: (mb) => `ZIP 파일이 ${mb} MB 제한을 초과하여 불러오지 않았습니다.`,
  localPackFileTooLarge: (path, mb) => `"${path}" 파일이 압축 해제 후 ${mb} MB 제한을 초과하여 불러오지 않았습니다.`,
  localPackTotalTooLarge: (mb) => `캐릭터 파일의 압축 해제 후 총 크기가 ${mb} MB 제한을 초과하여 불러오지 않았습니다.`,
  localPackTooManyFiles: (count) => `파일 수가 ${count}개 제한을 초과하여 불러오지 않았습니다.`,
  assembler: {
    title: '로컬 레이어 조립',
    subtitle: '같은 캔버스 크기의 PNG / WebP 레이어를 브라우저 내부에서 캐릭터 팩으로 조립합니다. 에셋은 업로드되지 않습니다.',
    characterNameLabel: '캐릭터 이름',
    characterNamePlaceholder: '예: 나비 / MyAvatar',
    packIdPreview: (id) => `팩 ID: ${id}`,
    dropzoneTitle: 'PNG / WebP 레이어 파일을 여기에 놓으세요',
    dropzoneHint: '모든 활성 레이어의 캔버스 크기가 같아야 합니다. 자동 지정된 부위는 아래에서 수정할 수 있습니다.',
    pickFiles: '레이어 파일 선택',
    decoding: '레이어 디코딩 중…',
    layerCount: (included, total) => `${total}개 중 ${included}개 레이어 활성`,
    colLayer: '레이어',
    colSize: '크기',
    colRole: '부위 역할',
    colSide: '좌우',
    ignoreOption: '무시 (제외)',
    sideCenter: 'C (가운데)',
    sideLeft: 'L (캐릭터 왼쪽)',
    sideRight: 'R (캐릭터 오른쪽)',
    removeLayer: '레이어 제거',
    clearAll: '전체 지우기',
    cancel: '취소',
    downloadZip: 'ZIP 다운로드',
    previewInStudio: '스테이지에서 미리보기',
    working: '생성 중…',
    downloadedToast: (fileName) => `${fileName} 다운로드 완료`,
    mismatchBadge: '크기 불일치',
    warningsTitle: '참고',
    noFilesHint: '먼저 레이어 이미지를 추가하세요 (face_base, body_inner, body_generic 중 하나 이상 필요).',
    groupLabels: {
      face: '얼굴',
      eyes: '눈',
      mouth: '입',
      hair: '머리카락',
      headwear: '머리장식 / 귀',
      body: '몸통',
      limbs: '팔다리 / 꼬리',
      cloth: '의상 / 리본',
      props: '소품 / 기본',
    },
    errors: {
      NO_FILES: '활성화된 PNG 또는 WebP 레이어를 하나 이상 추가하세요.',
      TOO_MANY_PARTS: (count, limit) => `레이어 수(${count})가 최대치(${limit})를 초과했습니다.`,
      CANVAS_TOO_LARGE: (fileName, w, h, limit) => `"${fileName}" 크기(${w}×${h})가 최대치(${limit}×${limit})를 초과했습니다.`,
      CANVAS_MISMATCH: (summary) => `캔버스 크기가 일치하지 않습니다. 크기를 맞추거나 해당 레이어를 무시하세요: ${summary}`,
      EMPTY_LAYER: (fileName) => `"${fileName}" 레이어가 완전히 투명하여 보이는 픽셀이 없습니다.`,
      MISSING_BASE_LAYER: '기본 레이어가 없습니다. face_base, body_inner, body_generic 중 하나 이상을 지정하세요.',
      INVALID_RGBA: (fileName) => `"${fileName}"의 RGBA 버퍼 길이가 올바르지 않습니다.`,
      UNSUPPORTED_FILE: (fileName) => `"${fileName}"은(는) 지원되지 않는 PNG / WebP 파일입니다.`,
      DECODE_FAILED: (fileName) => `"${fileName}" 디코딩에 실패했습니다. 파일이 손상되지 않았는지 확인하세요.`,
    },
    warnings: {
      DUPLICATE_ROLE: (fileName, partId) => `"${fileName}" 역할이 중복되어 ${partId}(으)로 이름이 변경되었습니다.`,
      MULTIPLE_FACE_BASE: (fileName, partId) => `face_base가 여러 개여서 "${fileName}"을(를) ${partId}(으)로 변경했습니다.`,
      MISSING_FACE_BASE: 'face_base가 없어 신체 레이어 기준으로 머리 기준점을 추정했습니다.',
    },
  },
};

export const EXTENSION_HUB_COPY: Record<Locale, ExtensionHubCopy> = {
  'zh-CN': ZH_CN,
  'zh-TW': ZH_TW,
  en: EN,
  ja: JA,
  ko: KO,
};
