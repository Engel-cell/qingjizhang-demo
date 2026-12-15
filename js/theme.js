/* =========================================================
   theme.js —— 智慧主题 · 数据层 + 上色层
   ------------------------------------------------------------
   与 store.js / i18n.js 完全隔离：
     · 只读写 ledger_v2_theme / ledger_v2_theme_img 两个 key
     · 绝不触碰 ledger_v2_records / ledger_v2_projects / ledger_v2_lang
     · 任何异常都被吞掉并回退默认，App 绝不白屏
   上色方式：只往:root 上写 CSS 变量（[S] 标量层），
   不querySelector、不改任何DOM 结构、不重渲染页面。
   ========================================================= */

/* ---------- 预设主题 ---------- */
/* bg.layers：从上到下的背景层，Step 2.2 会转成 --app-bg-* 变量
   bg.base ：底色，兜底防层数不足时透出白                              */
const THEME_PRESETS = {
  default: {
    id: 'default', name: '默认', mode: 'light',
    bg: {
      base: '#eef0f5',
      layers: [
        'radial-gradient(115% 52% at 8% -6%,  rgba(108,152,255,.20), transparent 58%)',
        'radial-gradient(95%  44% at 96% 1%,   rgba(255,178,214,.155), transparent 60%)',
        'radial-gradient(125% 50% at 46% 104%, rgba(104,214,192,.16), transparent 60%)',
        'linear-gradient(178deg,#f5f6fa 0%,#eceff5 44%,#f1f3f8 100%)'
      ]
    },
    overlay: 0, glassOpacity: 66, glassStrength: 50, blur: 0
  },

  mist: {
    id: 'mist', name: '雾白', mode: 'light',
    bg: {
      base: '#e7ecf2',
      layers: [
        'radial-gradient(120% 60% at 20% -10%, rgba(255,255,255,.85), transparent 62%)',
        'radial-gradient(100% 50% at 90% 8%,   rgba(186,214,236,.42), transparent 62%)',
        'linear-gradient(172deg,#f2f6fa 0%,#e3eaf2 52%,#eef2f7 100%)'
      ]
    },
    overlay: 4, glassOpacity: 62, glassStrength: 42, blur: 0
  },

  deepsea: {
    id: 'deepsea', name: '深海', mode: 'dark',
    bg: {
      base: '#0d1c2e',
      layers: [
        'radial-gradient(110% 55% at 12% -8%, rgba(56,132,222,.34), transparent 60%)',
        'radial-gradient(95%  48% at 92% 6%,   rgba(34,211,196,.20), transparent 62%)',
        'linear-gradient(178deg,#12283f 0%,#0b1929 54%,#0e2033 100%)'
      ]
    },
    overlay: 10, glassOpacity: 44, glassStrength: 58, blur: 0
  },

  night: {
    id: 'night', name: '极夜', mode: 'dark',
    bg: {
      base: '#0a0a10',
      layers: [
        'radial-gradient(120% 58% at 78% -12%, rgba(124,92,214,.30), transparent 60%)',
        'radial-gradient(90%  46% at 8% 4%,    rgba(52,72,120,.34), transparent 64%)',
        'linear-gradient(180deg,#12121c 0%,#08080e 56%,#0c0c14 100%)'
      ]
    },
    overlay: 14, glassOpacity: 40, glassStrength: 62, blur: 0
  },

  forest: {
    id: 'forest', name: '森林', mode: 'dark',
    bg: {
      base: '#0f1f18',
      layers: [
        'radial-gradient(115% 56% at 16% -10%, rgba(72,178,132,.28), transparent 60%)',
        'radial-gradient(100% 50% at 88% 10%,  rgba(168,196,84,.18), transparent 62%)',
        'linear-gradient(176deg,#152a20 0%,#0d1c16 56%,#101f19 100%)'
      ]
    },
    overlay: 12, glassOpacity: 46, glassStrength: 54, blur: 0
  },

  sunset: {
    id: 'sunset', name: '日落', mode: 'light',
    bg: {
      base: '#f2ddd0',
      layers: [
        'radial-gradient(115% 55% at 84% -10%, rgba(255,176,102,.58), transparent 60%)',
        'radial-gradient(105% 50% at 12% 4%,   rgba(255,138,168,.44), transparent 62%)',
        'linear-gradient(176deg,#ffe6cf 0%,#f6d3c4 50%,#efdcd6 100%)'
      ]
    },
    overlay: 22, glassOpacity: 60, glassStrength: 48, blur: 0
  }
};

/* ---------- custom：用户自定义态 ----------
   ⚠️ 必须是一个**完整的** preset 对象，不能是空壳。
   原因有三处硬依赖：
     1. patch() 的白名单是`THEME_PRESETS[p.preset] ? ... : default`，
        不登记就会被静默打回 default（这正是之前 custom 立不住的原因）；
     2. presetList() / presetcard的色板要读 bg.layers.slice(-1)；
     3. effectiveOverlay / effectiveGlassOpacity 会读 preset(...).overlay 等字段。
   `bg` 继承 default（同一份4 层渐变）—— 用户上传图时这张卡不负责显示，
   但没有它卡片就没有色板预览，且 preset('custom').bg 会是 undefined。
   `mode: 'auto'` 表示 custom 不强推明暗，跟随用户当前模式设置。*/
THEME_PRESETS.custom = {
  id: 'custom', name: '自定义', mode: 'auto',
  bg: THEME_PRESETS.default.bg,
  overlay: 0, glassOpacity: 66, glassStrength: 50, blur: 10,
  isCustom: true// UI 用它识别「这张卡不是可切换的配色方案」
};

const PRESET_ORDER = ['default', 'mist', 'deepsea', 'night', 'forest', 'sunset', 'custom'];

/* ---------- 参数范围（单一事实来源，UI 滑块据此生成） ---------- */
const THEME_RANGE = {
  blur:         { min: 0,  max: 30, step: 1, def: 10 },
  overlay:      { min: 0,  max: 100, step: 1, def: 0 },
  glassOpacity: { min: 20, max: 90, step: 1, def: 66 },
  glassStrength:{ min: 0,  max: 100, step: 1, def: 50 }
};

const THEME_MODES = ['light', 'dark', 'auto'];

/* ---------- 表面色板（按明暗两套） ----------
   预设只负责「背景长什么样」，表面（文字 / 玻璃底色 / 弹层）
   由明暗决定。这样新增预设时不必再重复抄一遍配色，
   也保证 default 预设写出的值与 Step 2.2 的 CSS 默认值逐字相同。
   改这里等于改全站配色，务必保持 light 分支与 CSS 一致。

   ⚠️ white / ink / semantic 三组是「三元组 + 浓度倍率」，
      CSS 里 200 余处 rgb(var(--theme-white-tint) / calc(α * var(--theme-white-k)))
      都靠它们整体翻转，所以这里只写三元组和倍率，不要写死某一条规则的 alpha。 */
const THEME_SURFACE = {
  light: {
    text: '#151a24',
    textSecondary: '#3f4857',
    /* B2（2026-10-15）：提对比度至 WCAG AA（与 css/style.css :root 双写点同步）。
       #798393 实测 3.48–3.67:1 → #646d7d（最低 4.74:1）；
       #a2aab7 实测 2.13–2.24:1 → #666e7d（最低 4.66:1，D1 甲方案：与 sub 接近，
       层级由字号/字重/布局维持）。 */
    textMuted: '#646d7d',
    textFaint: '#646d7d',
    bgSecondary: '#e4e8f0',
    glassTint: '255 255 255',        // 玻璃底色 RGB 三元组
    glassEdgeTint: '22 30 46',       // 玻璃外缘暗侧
    overlayColor: '18 24 38',
    stage: 'radial-gradient(120% 90% at 18% 0%,#f4f6fa 0%,#e8ebf2 46%,#dde1ea 100%)',
    whiteTint: '255 255 255',        // 半透明白面（按钮/输入框/槽）
    whiteK: '1',                     // 白面浓度倍率
    inkTint: '20 28 45',             // 投影/分隔线/内阴影
    inkK: '1',
    accentTint: '63 111 224',        // 语义色三元组（淡底用）
    incomeTint: '18 149 112',
    warningTint: '184 129 58',
    dangerTint: '221 86 72',
    warnInk: 'rgba(150,105,48,.85)',  // 暖色提示里的次级文字（比主色更深）
    glassBorderOpacity: '70',        // 深色下描边要更亮
    glassHiLineOpacity: '55',
    glassHighlightOpacity: '90',
    heroEdge: 'rgba(255,255,255,.14)',
    heroHighlight: 'rgba(255,255,255,.20)',
    /* Hero 卡（本月结余 / 总账户）是「深色底 + 白字」，它的白字与底色
       必须独立于 --theme-white-k / --theme-glass-tint —— 后者是给
       「深色玻璃表面」用的，乘到 Hero 上会把标签和分隔线压到看不见。 */
    heroInk: '255 255 255',
    heroGradient: 'linear-gradient(152deg,#4a7ce8 0%,#3360d4 52%,#2a4fb8 100%)',
    heroCast: 'rgba(42,79,184,.50)',
    inputBg: 'rgba(255,255,255,.50)',
    inputBorder: 'rgba(255,255,255,.62)',
    inputPlaceholder: '#a2aab7',
    dockBg: 'rgba(252,253,255,.60)',
    toastBg: 'rgba(28,35,50,.90)',
    maskBg: 'rgba(18,24,38,.34)',
    sheetBg: 'rgba(247,248,251,.80)',
    sheetBorder: 'rgba(255,255,255,.72)',
    accent: '#3f6fe0',
    accentInk: '#2a4fa8',
    accentWash: 'rgba(63,111,224,.10)',
    income: '#129570',
    expense: '#dd5648',
    warning: '#b8813a',
    danger: '#b8473c'
  },
  dark: {
    text: '#e9edf5',
    textSecondary: '#c3cbd9',
    /* B2（2026-10-15）：深色 sub 已达标（最低 5.15:1）不动；
       sub-2 #6b7484 实测 3.22–3.91:1 → #858e9f（最低 4.60:1，审核决策 D2）。
       深色无 CSS 覆盖块，本处即唯一生效点。 */
    textMuted: '#8d97a8',
    textFaint: '#858e9f',
    bgSecondary: '#0b1220',
    glassTint: '16 22 34',
    glassEdgeTint: '200 214 238',
    overlayColor: '0 0 0',
    stage: 'radial-gradient(120% 90% at 18% 0%,#151d2c 0%,#0d131e 46%,#080c14 100%)',
    whiteTint: '226 236 255',       // 冷白，让深色玻璃有厚度
    whiteK: '.16',
    inkTint: '0 0 0',
    inkK: '.55',
    accentTint: '111 155 255',
    incomeTint: '47 191 149',
    warningTint: '224 167 94',
    dangerTint: '232 105 92',
    warnInk: 'rgba(198,150,92,.88)',
    glassBorderOpacity: '88',
    glassHiLineOpacity: '26',
    glassHighlightOpacity: '44',
    heroEdge: 'rgba(255,255,255,.12)',
    heroHighlight: 'rgba(255,255,255,.18)',
    heroInk: '255 255 255',
    heroGradient: 'linear-gradient(152deg,#2f56ad 0%,#22418a 52%,#1b3370 100%)',
    heroCast: 'rgba(6,12,32,.62)',
    inputBg: 'rgba(255,255,255,.07)',
    inputBorder: 'rgba(255,255,255,.13)',
    inputPlaceholder: '#6b7484',
    dockBg: 'rgba(30,38,54,.62)',
    toastBg: 'rgba(12,16,24,.92)',
    maskBg: 'rgba(4,7,12,.52)',
    sheetBg: 'rgba(20,26,38,.86)',
    sheetBorder: 'rgba(255,255,255,.12)',
    accent: '#6f9bff',
    accentInk: '#a8c4ff',
    accentWash: 'rgba(111,155,255,.14)',
    income: '#2fbf95',
    expense: '#ff7a68',
    warning: '#e0a75e',
    danger: '#e8695c'
  }
};

/* ---------- 默认配置 ---------- */
/* autoOverlay / autoGlass 是「智能适配」的开关：
   用户手动拖过滑块 → 置false → 此后不再被自动值覆盖。       */
const THEME_DEFAULT = {
  v: 1,
  preset: 'default',
  mode: 'auto',
  img: null,                 // { id, w, h, bytes, mime } 元信息，字节在另一个 key
  blur: 10,
  overlay: 0,
  glassOpacity: 66,
  glassStrength: 50,
  autoOverlay: true,
  autoGlass: true,
  analysis: null             // { luma, sat } 图片明暗/鲜艳度分析缓存
};

/* ---------- 工具 ---------- */
const tClamp = (v, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};
const tRound = v => Math.round(Number(v) || 0);

const THEME_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

/* =========================================================
   Theme
   ========================================================= */
const Theme = {
  KEY_CFG: 'ledger_v2_theme',
  KEY_IMG: 'ledger_v2_theme_img',

  cfg: Object.assign({}, THEME_DEFAULT),
  ready: false,
  _mq: null,
  _imgCache: null,      // 背景图 dataUrl 内存缓存，避免每次上色都读 localStorage
  _onChange: [],

  /* ---------- 生命周期 ---------- */

  init() {
    this.cfg = this._readCfg();
    if (this.cfg.img) {
      // 配置说有图，但图片 key 丢了 / 损坏 → 静默降级为无图，绝不抛错
      const img = this._readImg();
      if (!img) {
        this.cfg.img = null;
        this._writeCfg();
      }
    }
    this._watchSystem();
    this.ready = true;
    this.apply();
    return this.cfg;
  },

  /** 只读副本，外部改不到内部状态 */
  get() { return Object.assign({}, this.cfg); },

  presetList() {
    // ⚠️ 必须带上 isCustom —— UI 靠它区分「配色方案」与「自定义状态位」，
    // 少了这个字段，custom 卡会拿不到 presetcard--custom 类而退化成普通卡。
    return PRESET_ORDER.map(id => {
      const p = THEME_PRESETS[id];
      return { id, name: p.name, isCustom: p.isCustom === true };
    });
  },

  preset(id) { return THEME_PRESETS[id] || THEME_PRESETS.default; },

  range() { return THEME_RANGE; },

  /** 把一个预设的默认参数灌进配置（不含图片，用户图会被清掉） */
  applyPreset(id) {
    const p = this.preset(id);
    // custom 是「回到自定义态」而不是「切到另一套配色」——
    // 它必须保留用户已上传的图、图片分析，以及手动调过的四项参数。
    // 换句话说：custom 不做任何覆盖，只把状态标记为 custom。
    if (p.isCustom) {
      // mode 也不动：用户可能刚设成 light，点 custom 不该打回
      const prevPreset = this.cfg.preset;
      this.cfg.preset = 'custom';
      // ⚠️ 写盘失败必须回滚并返回 null —— 否则界面显示 custom、刷新却退回旧状态（假成功）。
      if (!this._writeCfg()) { this.cfg.preset = prevPreset; return null; }
      this.apply();
      this._emit();
      return this.get();
    }
    const patch = {
      preset: p.id,
      mode: p.mode,
      blur: p.blur,
      overlay: p.overlay,
      glassOpacity: p.glassOpacity,
      glassStrength: p.glassStrength,
      autoOverlay: true,
      autoGlass: true,
      img: null,
      analysis: null
    };
    // 预设切换时清掉旧图，避免图还在但preset 已变
    this._dropImgKey();
    this._imgCache = null;
    return this.patch(patch);
  },

  /* ---------- 写入 ---------- */

  /**
   * 局部更新。任何用户手动操作都应把对应 auto* 置 false。
   * @returns {object} 更新后的配置副本
   */
  patch(p) {
    if (!p || typeof p !== 'object') return this.get();

    // 只接受白名单字段：外部传进来的杂项一律丢弃，避免污染 cfg
    const next = Object.assign({}, this.cfg);

    if (p.preset !== undefined) {
      next.preset = THEME_PRESETS[p.preset] ? p.preset : THEME_DEFAULT.preset;
    }
    if (p.mode !== undefined) {
      next.mode = THEME_MODES.includes(p.mode) ? p.mode : THEME_DEFAULT.mode;
    }
    // 数值字段：非法值（NaN / 字符串 / null）直接忽略，保持原值
    ['blur', 'overlay', 'glassOpacity', 'glassStrength'].forEach(k => {
      if (p[k] === undefined) return;
      const v = tClamp(p[k], THEME_RANGE[k].min, THEME_RANGE[k].max);
      if (v !== null) next[k] = tRound(v);
    });
    ['autoOverlay', 'autoGlass'].forEach(k => {
      if (typeof p[k] === 'boolean') next[k] = p[k];
    });
    if (p.analysis !== undefined) {
      next.analysis = this._cleanAnalysis(p.analysis);
    }
    if (p.img !== undefined) {
      // img 只能整体置空；真正的图片走 setImage()，避免绕开配额检查
      next.img = p.img === null ? null : next.img;
    }

    const prevCfg = this.cfg;
    this.cfg = next;
    // ⚠️ 写盘失败必须返回 **null** 并回滚内存 ——
    //    否则界面已经换肤、刷新却退回旧主题（假成功）。
    if (!this._writeCfg()) { this.cfg = prevCfg; return null; }
    this.apply();
    this._emit();
    return this.get();
  },

  /**
   * 用户手动拖动某根滑块 → 该项转为「以用户为准」，自动适配不再覆盖。
   * @param {'blur'|'overlay'|'glassOpacity'|'glassStrength'} key
   * @param {number} value
   */
  setManual(key, value) {
    const patch = {};
    patch[key] = value;
    if (key === 'overlay') patch.autoOverlay = false;
    if (key === 'glassOpacity') patch.autoGlass = false;
    return this.patch(patch);
  },

  /** 把某项交还给智能适配 */
  setAuto(key) {
    const patch = {};
    if (key === 'overlay') patch.autoOverlay = true;
    if (key === 'glassOpacity') patch.autoGlass = true;
    return this.patch(patch);
  },

  /* ---------- 图片 ---------- */

  /**
   * 保存背景图。
   * 写入顺序：先图片 key，成功后才提交配置。
   * 若图片写失败（多半是配额超限），配置保持原样，不留悬空引用。
   * @returns {{ok:boolean, error?:string}}
   */
  setImage(dataUrl, meta) {
    if (typeof dataUrl !== 'string' || !/^data:image\//i.test(dataUrl)) {
      return { ok: false, error: 'bad-data' };
    }
    const payload = JSON.stringify({
      id: (meta && meta.id) || 'bg',
      mime: (meta && meta.mime) || 'image/jpeg',
      w: (meta && meta.w) || 0,
      h: (meta && meta.h) || 0,
      bytes: dataUrl.length,
      dataUrl
    });
    if (!this._writeKey(this.KEY_IMG, payload)) {
      return { ok: false, error: 'quota' };       // 配置不动，图片没写进去
    }
    this.cfg.preset = 'custom';
    this.cfg.img = {
      id: (meta && meta.id) || 'bg',
      w: (meta && meta.w) || 0,
      h: (meta && meta.h) || 0,
      bytes: dataUrl.length,
      mime: (meta && meta.mime) || 'image/jpeg'
    };
    if (!this._writeCfg()) {
      this._dropImgKey();                          // 配置写失败 → 回滚图片
      return { ok: false, error: 'quota' };
    }
    this._imgCache = dataUrl;
    this.apply();
    this._emit();
    return { ok: true };
  },

  /** 记录图片分析结果（明暗/鲜艳度），供智能适配使用 */
  setAnalysis(a) {
    return this.patch({ analysis: this._cleanAnalysis(a) });
  },

  /** 恢复默认背景：清图 + 回到纯 CSS 渐变，保留其它手动参数 */
  clearBackground() {
    this._dropImgKey();
    this._imgCache = null;
    const p = this.preset(this.cfg.preset === 'custom' ? 'default' : this.cfg.preset);
    return this.patch({
      preset: p.id, img: null, analysis: null,
      blur: THEME_RANGE.blur.def,
      overlay: p.overlay, autoOverlay: true,
      autoGlass: true
    });
  },

  /** 恢复出厂：配置 + 图片全清 */
  reset() {
    const prevCfg = this.cfg;
    const prevImgDeleted = !!prevCfg.img;
    this._dropImgKey();
    this._imgCache = null;
    this.cfg = Object.assign({}, THEME_DEFAULT);
    // ⚠️ 写盘失败必须回滚内存并返回 null —— 否则界面已恢复默认、刷新却回退（假成功）。
    if (!this._writeCfg()) {
      this.cfg = prevCfg;
      return null;
    }
    this.apply();
    this._emit();
    return this.get();
  },

  /* ---------- 智能适配（纯函数，可单测） ---------- */

  /** 背景平均亮度0..1 + 饱和度 0..1 → 建议遮罩强度 0..70 */
  suggestOverlay(a) {
    if (!a) return 0;
    const l = tClamp(a.luma, 0, 1), s = tClamp(a.sat, 0, 1);
    if (l === null || s === null) return 0;
    let v = 0;
    if (l > 0.72)      v = (l - 0.72) / 0.28 * 46;   // 很亮 → 最多 +46
    else if (l > 0.50) v = (l - 0.50) / 0.22 * 18;
    if (s > 0.55)      v += (s - 0.55) / 0.45 * 20;  // 很艳 → 再压一点
    return tRound(Math.min(70, Math.max(0, v)));
  },

  /** 建议玻璃透明度 20..90：背景越亮越实，越暗越透，越艳越实 */
  suggestGlassOpacity(a) {
    if (!a) return THEME_DEFAULT.glassOpacity;
    const l = tClamp(a.luma, 0, 1), s = tClamp(a.sat, 0, 1);
    if (l === null || s === null) return THEME_DEFAULT.glassOpacity;
    let v = 72;
    if (l > 0.70) v -= (l - 0.70) / 0.30 * 18;
    if (l < 0.28) v += 8;
    if (s > 0.55) v -= (s - 0.55) / 0.45 * 10;
    return tRound(Math.min(90, Math.max(20, v)));
  },

  /**
   * 玻璃强度 0..100 → 一整套玻璃参数。
   * 关键：强度同时驱动 blur / saturate / border / highlight / shadow，
   * 不是简单改 opacity。
   */
  glassParams(strength, opacity) {
    const s = tClamp(strength, 0, 100);
    const o = tClamp(opacity, THEME_RANGE.glassOpacity.min, THEME_RANGE.glassOpacity.max);
    const t = (s === null ? 50 : s) / 100;
    const op = (o === null ? THEME_DEFAULT.glassOpacity : o) / 100;
    return {
      opacity: op,
      blur: Math.round(6 + t * 26),                 //  6 → 32 px
      saturate: +(1.2 + t * 0.9).toFixed(2),       //  1.2 → 2.1
      border: +(0.35 + t * 0.55).toFixed(2),      //  .35 → .90
      highlight: +(0.35 + t * 0.60).toFixed(2),    //  .35 → .95
      shadow: +(0.25 + t * 0.75).toFixed(2)        //  .25 → 1.0
    };
  },

  /** 玻璃强度的文字档位，供 UI 显示 */
  strengthLabel(v) {
    const n = tClamp(v, 0, 100) ?? 50;
    return n <= 33 ? '弱' : n <= 66 ? '标准' : '强';
  },

  /** 当前生效的遮罩：用户手动优先，否则用智能建议 */
  effectiveOverlay() {
    if (!this.cfg.autoOverlay) return this.cfg.overlay;
    const s = this.suggestOverlay(this.cfg.analysis);
    return this.cfg.preset === 'custom' || this.cfg.analysis
      ? s
      : this.preset(this.cfg.preset).overlay;
  },

  /** 当前生效的玻璃透明度 */
  effectiveGlassOpacity() {
    if (!this.cfg.autoGlass) return this.cfg.glassOpacity;
    if (this.cfg.preset === 'custom' && this.cfg.analysis) {
      return this.suggestGlassOpacity(this.cfg.analysis);
    }
    return this.preset(this.cfg.preset).glassOpacity;
  },

  /** 自动模式下的真实明暗 */
  isDark() {
    if (this.cfg.mode === 'dark') return true;
    if (this.cfg.mode === 'light') return false;
    return !!(this._mq && this._mq.matches);
  },

  /* ---------- 上色钩子 ----------
     只往 :root 上写 CSS 变量（[S] 标量层），不碰任何 DOM 结构。
     ------------------------------------------------------------
     ⚠️ 恒等映射铁律
     「默认主题必须零视觉变化」是硬约束，因此所有以「玻璃强度」
     为输入的 Token，写入值 = Step 2.2 里的 CSS 默认值
                + (当前强度算出的值 − 强度 50 算出的值)
     也就是 strength=50 时写入值 === CSS 默认值，滑块才有一个
     「什么都没改」的锚点。改这条公式等于改默认外观。            */
  apply() {
    if (typeof document === 'undefined') return;
    const el = document.documentElement;
    el.setAttribute('data-mode', this.isDark() ? 'dark' : 'light');
    el.setAttribute('data-theme-preset', this.cfg.preset);
    if (this.cfg.img) el.setAttribute('data-theme-img', '1');
    else el.removeAttribute('data-theme-img');
    this.applyTokens();
  },

  /** 把当前配置写进 :root 的 CSS 变量。纯样式，不产生任何 DOM 变更。 */
  applyTokens() {
    if (typeof document === 'undefined') return;
    const st = document.documentElement.style;
    const cfg = this.cfg;
    const dark = this.isDark();
    const S = dark ? THEME_SURFACE.dark : THEME_SURFACE.light;
    const p = this.preset(cfg.preset);

    /* ---- ① 玻璃：以强度 50 为恒等锚点做增量 ---- */
    const gp = this.glassParams(cfg.glassStrength, this.effectiveGlassOpacity());
    const mid = this.glassParams(50, 66);                    // 锚点：CSS 默认档
    const dOpacity = (a, b) => +(a - b).toFixed(3);
    // 描边三档以「明暗各自」的基准值为锚点，浅色下 strength=50 写回 CSS 默认值
    const bBase = Number(S.glassBorderOpacity);
    const hBase = Number(S.glassHiLineOpacity);
    const gBase = Number(S.glassHighlightOpacity);
    const clamp01 = v => Math.min(100, Math.max(0, v));
    const border = clamp01(bBase + dOpacity(gp.border, mid.border) * 100);
    const hiLine = clamp01(hBase + (border - bBase) * 55 / 70);
    const blurPx = Math.max(0, Math.round(20 + gp.blur - mid.blur));
    const blurLg = Math.min(44, blurPx + 10);

    st.setProperty('--theme-glass-opacity', String(this.effectiveGlassOpacity()));
    st.setProperty('--theme-glass-blur', blurPx + 'px');
    st.setProperty('--theme-glass-blur-lg', blurLg + 'px');
    st.setProperty('--theme-glass-saturate', String(+(1.7 + dOpacity(gp.saturate, mid.saturate)).toFixed(3)));
    st.setProperty('--theme-glass-border-opacity', String(Math.round(border)));
    st.setProperty('--theme-glass-hi-line-opacity', String(Math.round(hiLine)));
    st.setProperty('--theme-glass-highlight-opacity',
      String(Math.round(clamp01(gBase + dOpacity(gp.highlight, mid.highlight) * 100))));
    st.setProperty('--theme-glass-shadow-opacity',
      String(Math.round(clamp01(100 + dOpacity(gp.shadow, mid.shadow) * 100))));

    /* ---- ② 背景：预设层 + 遮罩 + 用户图 ---- */
    st.setProperty('--theme-bg', p.bg.base);
    st.setProperty('--theme-bg-layers', p.bg.layers.join(',\n    '));
    st.setProperty('--theme-bg-secondary', S.bgSecondary);
    st.setProperty('--theme-stage-bg', S.stage);
    st.setProperty('--theme-overlay-color', S.overlayColor);
    st.setProperty('--theme-overlay-opacity', String(this.effectiveOverlay()));
    // 无背景图时该变量没有任何消费点（::before 不存在），写多少都不影响画面
    st.setProperty('--theme-background-blur', cfg.blur + 'px');
    st.setProperty('--theme-background-image', this._imgCss());

    /* ---- ③ 表面：文字 / 玻璃底色 / 弹层 / 语义色 ---- */
    st.setProperty('--theme-text', S.text);
    st.setProperty('--theme-text-secondary', S.textSecondary);
    st.setProperty('--theme-text-muted', S.textMuted);
    st.setProperty('--theme-text-faint', S.textFaint);
    st.setProperty('--theme-glass-tint', S.glassTint);
    st.setProperty('--theme-glass-edge-tint', S.glassEdgeTint);

    /* 三元组 + 浓度倍率：这两组一变，全站两百余处 rgba 整体翻转 */
    st.setProperty('--theme-white-tint', S.whiteTint);
    st.setProperty('--theme-white-k', S.whiteK);
    st.setProperty('--theme-ink-tint', S.inkTint);
    st.setProperty('--theme-ink-k', S.inkK);
    st.setProperty('--theme-accent-tint', S.accentTint);
    st.setProperty('--theme-income-tint', S.incomeTint);
    st.setProperty('--theme-warning-tint', S.warningTint);
    st.setProperty('--theme-danger-tint', S.dangerTint);
    st.setProperty('--theme-warn-ink', S.warnInk);

    st.setProperty('--theme-hero-edge', S.heroEdge);
    st.setProperty('--theme-hero-highlight', S.heroHighlight);
    st.setProperty('--theme-hero-ink', S.heroInk);
    st.setProperty('--theme-hero-gradient', S.heroGradient);
    st.setProperty('--theme-hero-cast', S.heroCast);
    st.setProperty('--theme-input-bg', S.inputBg);
    st.setProperty('--theme-input-border', S.inputBorder);
    st.setProperty('--theme-input-placeholder', S.inputPlaceholder);
    st.setProperty('--theme-dock-bg', S.dockBg);
    st.setProperty('--theme-toast-bg', S.toastBg);
    st.setProperty('--theme-mask-bg', S.maskBg);
    st.setProperty('--theme-sheet-bg', S.sheetBg);
    st.setProperty('--theme-sheet-border', S.sheetBorder);
    st.setProperty('--theme-accent', S.accent);
    st.setProperty('--theme-accent-ink', S.accentInk);
    st.setProperty('--theme-accent-wash', S.accentWash);
    st.setProperty('--theme-income', S.income);
    st.setProperty('--theme-expense', S.expense);
    st.setProperty('--theme-warning', S.warning);
    st.setProperty('--theme-danger', S.danger);
  },

  /** 背景图的 CSS 值。优先用内存缓存，避免每次上色都读一遍 localStorage。 */
  _imgCss() {
    const url = this._imgCache || (this.cfg.img ? (this._readImg() || {}).dataUrl : null);
    if (!url) return 'none';
    this._imgCache = url;
    return 'url("' + url + '")';
  },

  onChange(fn) { if (typeof fn === 'function') this._onChange.push(fn); },
  _emit() { this._onChange.forEach(fn => { try { fn(this.get()); } catch (e) {} }); },

  /** 监听系统主题变化，仅在「自动」模式下有意义 */
  _watchSystem() {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    try {
      this._mq = window.matchMedia('(prefers-color-scheme: dark)');
      const on = () => { if (this.cfg.mode === 'auto') { this.apply(); this._emit(); } };
      if (this._mq.addEventListener) this._mq.addEventListener('change', on);
      else if (this._mq.addListener) this._mq.addListener(on);
    } catch (e) { this._mq = null; }
  },

  /* ---------- 存储（全部 try/catch，绝不抛出） ---------- */

  _readCfg() {
    const raw = this._readKey(this.KEY_CFG);
    if (!raw) return Object.assign({}, THEME_DEFAULT);
    try {
      const v = JSON.parse(raw);
      if (!v || typeof v !== 'object' || Array.isArray(v)) {
        return Object.assign({}, THEME_DEFAULT);
      }
      return this._sanitize(v);
    } catch (e) {
      // 数据损坏 → 删掉坏 key，回退默认，但绝不碰账务 key
      this._dropKey(this.KEY_CFG);
      return Object.assign({}, THEME_DEFAULT);
    }
  },

  /** 逐字段校验，任何非法值都拉回默认，保证下游拿到的一定是合法对象 */
  _sanitize(v) {
    const d = THEME_DEFAULT;
    const num = (key, fallback) => {
      const c = tClamp(v[key], THEME_RANGE[key].min, THEME_RANGE[key].max);
      return c === null ? fallback : tRound(c);
    };
    const out = {
      v: 1,
      preset: THEME_PRESETS[v.preset] ? v.preset : d.preset,
      mode: THEME_MODES.includes(v.mode) ? v.mode : d.mode,
      img: null,
      blur: num('blur', d.blur),
      overlay: num('overlay', d.overlay),
      glassOpacity: num('glassOpacity', d.glassOpacity),
      glassStrength: num('glassStrength', d.glassStrength),
      autoOverlay: typeof v.autoOverlay === 'boolean' ? v.autoOverlay : d.autoOverlay,
      autoGlass: typeof v.autoGlass === 'boolean' ? v.autoGlass : d.autoGlass,
      analysis: this._cleanAnalysis(v.analysis)
    };
    if (v.img && typeof v.img === 'object' && typeof v.img.id === 'string') {
      out.img = {
        id: String(v.img.id).slice(0, 40),
        w: tRound(v.img.w) || 0,
        h: tRound(v.img.h) || 0,
        bytes: tRound(v.img.bytes) || 0,
        mime: THEME_IMAGE_TYPES.includes(v.img.mime) ? v.img.mime : 'image/jpeg'
      };
    }
    return out;
  },

  _cleanAnalysis(a) {
    if (!a || typeof a !== 'object') return null;
    const l = tClamp(a.luma, 0, 1), s = tClamp(a.sat, 0, 1);
    if (l === null || s === null) return null;
    return { luma: +l.toFixed(3), sat: +s.toFixed(3) };
  },

  _readImg() {
    const raw = this._readKey(this.KEY_IMG);
    if (!raw) return null;
    try {
      const v = JSON.parse(raw);
      if (!v || typeof v.dataUrl !== 'string') return null;
      if (!/^data:image\//i.test(v.dataUrl)) return null;
      return v;
    } catch (e) {
      this._dropKey(this.KEY_IMG);
      return null;
    }
  },

  _readKey(k) {
    try { return localStorage.getItem(k); } catch (e) { return null; }
  },
  _writeKey(k, val) {
    try { localStorage.setItem(k, val); return true; } catch (e) { return false; }
  },
  _dropKey(k) {
    try { localStorage.removeItem(k); } catch (e) {}
  },
  _writeCfg() { return this._writeKey(this.KEY_CFG, JSON.stringify(this.cfg)); },
  _dropImgKey() { this._dropKey(this.KEY_IMG); },

  /* ---------- 诊断 ---------- */

  /** 粗略估算主题占用的 localStorage 体积（字节） */
  usage() {
    let cfg = 0, img = 0;
    try { cfg = (localStorage.getItem(this.KEY_CFG) || '').length; } catch (e) {}
    try { img = (localStorage.getItem(this.KEY_IMG) || '').length; } catch (e) {}
    return { cfg, img, total: cfg + img };
  },

  /** 账务 key 是否完好——用于自检，证明主题层没有污染账务 */
  auditLedger() {
    return {
      records: !!this._readKey('ledger_v2_records'),
      projects: !!this._readKey('ledger_v2_projects')
    };
  }
};

/* =========================================================
   ThemeImage —— 背景图压缩与分析
   ------------------------------------------------------------
   独立于 Theme 的纯工具集，只在用户上传图片时被调用一次。
   规则（来自需求）：
     · 最长边压到 1920px
     · 输出 JPEG quality 0.82
     · 但 PNG / WEBP 不盲目转 JPEG——带透明通道的一律保留原格式
     · 目标控制在 ~600KB 内，超了再降质量
   ========================================================= */
const THEME_IMG_MAX = 1920;
const THEME_IMG_QUALITY = 0.82;
const THEME_IMG_BUDGET = 600 * 1024;

const ThemeImage = {
  /** 读取 File → { dataUrl, w, h, mime, bytes, analysis }；失败返回 { error } */
  async fromFile(file) {
    if (!file) return { error: 'no-file' };
    if (!THEME_IMAGE_TYPES.includes(file.type)) return { error: 'bad-type' };

    let dataUrl;
    try { dataUrl = await this._read(file); }
    catch (e) { return { error: 'read-fail' }; }

    let img;
    try { img = await this._load(dataUrl); }
    catch (e) { return { error: 'decode-fail' }; }

    // 带alpha 的 PNG / WEBP 保留原格式，其余转 JPEG
    const keepAlpha = /png|webp/i.test(file.type) && this._hasAlpha(img);
    const out = await this._resize(img, keepAlpha);

    return {
      dataUrl: out.dataUrl,
      w: out.w,
      h: out.h,
      mime: out.mime,
      bytes: out.dataUrl.length,
      analysis: this.analyze(img)
    };
  },

  _read(file) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = () => rej(fr.error || new Error('read'));
      fr.readAsDataURL(file);
    });
  },

  _load(src) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('decode'));
      im.src = src;
    });
  },

  /** 抽样检测是否有透明像素（只看四角 + 中心，够用且快） */
  _hasAlpha(img) {
    try {
      const w = Math.min(64, img.naturalWidth || img.width);
      const h = Math.min(64, img.naturalHeight || img.height);
      if (!w || !h) return false;
      const cv = this._canvas(w, h);
      const cx = cv.getContext('2d', { willReadFrequently: true });
      cx.drawImage(img, 0, 0, w, h);
      const d = cx.getImageData(0, 0, w, h).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
      return false;
    } catch (e) { return false; }
  },

  /** 等比缩到最长边 1920，输出 dataUrl */
  _resize(img, keepAlpha) {
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    if (!sw || !sh) return { dataUrl: null, w: 0, h: 0, mime: 'image/jpeg' };

    const k = Math.min(1, THEME_IMG_MAX / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * k));
    const h = Math.max(1, Math.round(sh * k));

    const cv = this._canvas(w, h);
    const cx = cv.getContext('2d');
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(img, 0, 0, w, h);

    const mime = keepAlpha ? 'image/png' : 'image/jpeg';
    let q = THEME_IMG_QUALITY;
    let out = keepAlpha ? cv.toDataURL(mime) : cv.toDataURL(mime, q);

    // 超出预算就逐级降质，最低 0.5；仍超就按比例再缩一档
    let guard = 0;
    while (out.length > THEME_IMG_BUDGET && !keepAlpha && q > 0.5 && guard++ < 4) {
      q -= 0.1;
      out = cv.toDataURL(mime, q);
    }
    return { dataUrl: out, w, h, mime };
  },

  /** 平均亮度 0..1 + 平均饱和度 0..1，供 suggestOverlay / suggestGlassOpacity 用 */
  analyze(img) {
    try {
      const w = Math.min(48, img.naturalWidth || img.width);
      const h = Math.min(48, img.naturalHeight || img.height);
      if (!w || !h) return null;
      const cx = this._canvas(w, h).getContext('2d', { willReadFrequently: true });
      cx.drawImage(img, 0, 0, w, h);
      const d = cx.getImageData(0, 0, w, h).data;
      let luma = 0, sat = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 8) continue;                  // 透明像素不参与
        const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
        luma += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        sat += mx > 0 ? (mx - mn) / mx : 0;
        n++;
      }
      if (!n) return null;
      return { luma: +(luma / n).toFixed(3), sat: +(sat / n).toFixed(3) };
    } catch (e) { return null; }
  },

  _canvas(w, h) {
    if (typeof document === 'undefined') throw new Error('no-dom');
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    return cv;
  }
};