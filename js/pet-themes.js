/* =========================================================
   js/pet-themes.js —— AI 桌宠角色注册表（阶段 3A）
   ------------------------------------------------------------
   阶段 3A 的边界（写死在这里，防止以后误越界）：
     ① 原生 JavaScript，**零依赖**：不引入框架、不引入第三方库、不加载外部资源
     ② **零 DOM**：本文件不查询 / 不创建 / 不修改任何 DOM 节点
        （唯一对 window 的写入是挂载命名空间 window.PetThemes）
     ③ **零 LocalStorage**：本文件不读写任何存储键
        （偏好的「读取」发生在调用方 js/ai-pet.js，由它负责 try/catch 与默认回退）
     ④ **零网络**：本文件不出现 fetch / XMLHttpRequest / WebSocket
     ⑤ 不含 API Key、AI 请求，以及记账 / 统计 / 预算 / 储蓄业务逻辑
     ⑥ 不创建任何虚构的 Live2D 模型

   唯一职责：
     · 静态角色数据（第一版仅内置默认角色）
     · 只读查询（列表 / 按 ID 查询 / 默认 ID）
     · **纯函数**偏好校验与回退（不知道 DOM，不知道存储）
     · 渲染器接口工厂（第一版只实现 svg）

   存储读写仍由 js/ai-pet.js 负责 —— 既保持模块化，
   又不改变现有 ledger_v2_ai_pet 的结构与读写行为。
   ========================================================= */
(function () {
  'use strict';

  /* 默认角色 ID —— ★ 持久化契约 ★
     一旦写入用户的 ledger_v2_pet_char，后续即使角色的「显示名 / 描述 / 资源」变更，
     此 ID 也不得改变，否则旧用户会被判为未知 ID 而静默回退。
     新增角色请走 PetThemes.register()，不要动 yuzu-default。 */
  const DEFAULT_ID = 'yuzu-default';

  /* 渲染器类型常量。第一版只有 svg；
     layered（分层 PNG/WebP）与 live2d（Cubism）尚未获批，仅保留常量与回退逻辑。
     image（用户自定义图片）为「自定义桌宠形象」特性新增：assets 存 data URL，
     由调用方（ai-pet.js）从本机存储喂入，本文件只负责渲染，不接触存储。 */
  const RENDERER_SVG     = 'svg';
  const RENDERER_IMAGE   = 'image';
  const RENDERER_LAYERED = 'layered';
  const RENDERER_LIVE2D  = 'live2d';

  /* 显示模式常量（对应阶段 2 §4） */
  const MODE_FLOAT = 'float';   /* 透明背景悬浮 */
  const MODE_GLASS = 'glass';   /* 玻璃质感卡片 */

  /* 合法显示模式集合（用于纯函数校验） */
  const MODES = [MODE_FLOAT, MODE_GLASS];

  /* ---------- 默认角色的真实渲染内容 ----------
     原样迁移自 js/ai-pet.js 的 PET_SVG（逐字符一致）。
     ⚠️ 阶段 3A 硬要求：不得改动其尺寸、颜色、位置、动画与可访问性属性。 */
  const PET_SVG =
    '<svg class="aipet__svg" viewBox="0 0 64 64" aria-hidden="true">' +
      '<defs><linearGradient id="aipetG" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="rgb(var(--theme-accent-rgb,98,120,255))"/>' +
        '<stop offset="1" stop-color="rgb(var(--theme-accent-rgb,98,120,255) / .78)"/>' +
      '</linearGradient></defs>' +
      '<circle cx="32" cy="32" r="26" fill="url(#aipetG)"/>' +
      '<circle cx="23" cy="27" r="4.2" fill="#fff"/>' +
      '<circle cx="41" cy="27" r="4.2" fill="#fff"/>' +
      '<circle cx="24" cy="28" r="2" fill="rgb(var(--theme-ink-rgb,30,34,46))"/>' +
      '<circle cx="40" cy="28" r="2" fill="rgb(var(--theme-ink-rgb,30,34,46))"/>' +
      '<path d="M22 40 Q32 48 42 40" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/>' +
    '</svg>';

  /* ---------- 第二角色 yuzu-bloom 的真实渲染内容 ----------
     ⚠️ 阶段 3B 新增：原创「柚花」形象，与默认圆球在轮廓 / 构图上明显不同。
     配色严格按要求：薄荷绿（发 / 装饰）+ 奶油白（脸 / 花心）+ 深棕（眼 / 嘴），
     不取主题强调色，与默认角色拉开视觉距离。无任何外部资源、脚本或事件处理器。 */
  const BLOOM_SVG =
    '<svg class="aipet__svg" viewBox="0 0 64 64" aria-hidden="true">' +
      '<defs><linearGradient id="bloomHair" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#bff0db"/>' +
        '<stop offset="1" stop-color="#8fd9b8"/>' +
      '</linearGradient></defs>' +
      '<circle cx="17" cy="23" r="8" fill="url(#bloomHair)"/>' +
      '<circle cx="47" cy="23" r="8" fill="url(#bloomHair)"/>' +
      '<rect x="18" y="16" width="28" height="32" rx="14" fill="#fff6e9"/>' +
      '<path d="M18 30 Q32 14 46 30 Q39 23 32 25 Q25 23 18 30 Z" fill="url(#bloomHair)"/>' +
      '<ellipse cx="27" cy="36" rx="3" ry="3.8" fill="#5b3a29"/>' +
      '<ellipse cx="37" cy="36" rx="3" ry="3.8" fill="#5b3a29"/>' +
      '<circle cx="28" cy="34.6" r="1" fill="#ffffff"/>' +
      '<circle cx="38" cy="34.6" r="1" fill="#ffffff"/>' +
      '<circle cx="23" cy="42" r="2" fill="#ffd3c4" opacity=".8"/>' +
      '<circle cx="41" cy="42" r="2" fill="#ffd3c4" opacity=".8"/>' +
      '<path d="M29 44 Q32 47 35 44" stroke="#5b3a29" stroke-width="2" fill="none" stroke-linecap="round"/>' +
      '<g transform="translate(48 47)">' +
        '<circle cx="0" cy="-3.6" r="1.8" fill="#8fd9b8"/>' +
        '<circle cx="3.6" cy="0" r="1.8" fill="#8fd9b8"/>' +
        '<circle cx="0" cy="3.6" r="1.8" fill="#8fd9b8"/>' +
        '<circle cx="-3.6" cy="0" r="1.8" fill="#8fd9b8"/>' +
        '<circle r="2.1" fill="#fff6e9"/>' +
      '</g>' +
    '</svg>';

  /* ---------- 静态角色注册表（只读）---------- */
  const CHARS = [
    {
      id: DEFAULT_ID,
      name: '柚子',                /* 中文原文即 key，走 js/i18n.js */
      desc: '默认伙伴',
      renderer: RENDERER_SVG,
      assets: null,                /* null = 沿用上面的内置内联 SVG */
      expressions: [],             /* 第一版无表情资源 */
      actions: [],                 /* 第一版无动作资源 */
      builtin: true                /* 内置不可删 */
    },
    {
      id: 'yuzu-bloom',
      name: '柚花',                /* 中文原文即 key，走 js/i18n.js */
      desc: '清爽的花朵伙伴',
      renderer: RENDERER_SVG,
      assets: BLOOM_SVG,           /* 非 null ⇒ 渲染器改用本角色自带内联 SVG */
      expressions: [],
      actions: [],
      builtin: true
    }
  ];

  /* ---------- 用户自定义角色（运行时由 ai-pet.js 从本机存储喂入）----------
     本文件仍保持「零 DOM / 零 LocalStorage / 零网络」：注册表只持有内存中的
     角色数组；读存储、写存储、生成 data URL 全是调用方 ai-pet.js 的职责。
     注册仅允许非内置角色；内置角色（builtin:true）不可被覆盖或删除。 */
  function register(char) {
    if (!char || typeof char !== 'object') return false;
    if (typeof char.id !== 'string' || !char.id) return false;
    if (char.builtin) return false;                 // 不可注册为内置
    const i = CHARS.findIndex(c => c.id === char.id);
    if (i >= 0 && CHARS[i].builtin) return false;    // 不可覆盖已有的内置角色（按 id 判定）
    const entry = Object.freeze(Object.assign({}, char, { builtin: false }));
    if (i >= 0) CHARS[i] = entry;                   // 同 id ⇒ 更新
    else CHARS.push(entry);
    return true;
  }
  function unregister(id) {
    if (typeof id !== 'string' || !id) return false;
    const i = CHARS.findIndex(c => c.id === id && !c.builtin);  // 内置角色不可删
    if (i < 0) return false;
    CHARS.splice(i, 1);
    return true;
  }

  /* ---------- 只读查询 ---------- */
  /** 角色列表：返回拷贝的只读快照，外部改动无法穿透（含已注册自定义角色） */
  function list() {
    return CHARS.map(c => Object.freeze(Object.assign({}, c)));
  }

  /** 按 ID 查询；空 / 非字符串 / 未知 ⇒ 回退到默认角色（永不返回空） */
  function get(id) {
    if (typeof id !== 'string' || !id) return get(DEFAULT_ID);
    const hit = CHARS.filter(c => c.id === id)[0];
    if (!hit) return get(DEFAULT_ID);
    return Object.freeze(Object.assign({}, hit));
  }

  /** 该 ID 是否已注册 */
  function exists(id) {
    return typeof id === 'string' && !!id && CHARS.some(c => c.id === id);
  }

  /** 默认角色 ID */
  function defaultId() { return DEFAULT_ID; }

  /* ---------- 偏好：纯函数校验 + 回退 ----------
     输入任意值，永远返回合法偏好对象；不读存储、不写存储、不抛异常。 */
  function normalizePref(raw) {
    const o = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const charId = exists(o.charId) ? o.charId : DEFAULT_ID;
    const displayMode = MODES.indexOf(o.displayMode) >= 0 ? o.displayMode : MODE_FLOAT;
    return Object.freeze({ v: 1, charId: charId, displayMode: displayMode });
  }

  /* ---------- 渲染器接口（阶段 3A 只实现 svg）----------
     契约：
       html()              返回角色标记字符串（首屏拼装用）
       mount(el)           命令式初始化；若标记已注入则 no-op，返回 false
       unmount(el)         释放资源（未来 canvas / live2d 用）
       setState(el, s)     状态视觉（idle / thinking / answer / locked）
       setExpression(name) 表情；返回 false = 不支持
       setAction(name)     一次性动作；返回 false = 不支持
       setDisplayMode(mode) 显示模式；返回 false = 不支持
     ⚠️ 状态语义与改造前完全一致：只在 .aipet 上写 data-state。 */
  function createSvgRenderer(char) {
    /* 阶段 3B：取角色自带 SVG（assets），缺省回退到默认内联球，
       从而让同一套渲染接口真正支持多个角色，无需在调用方硬编码分支。 */
    const svg = (char && char.assets) || PET_SVG;
    return {
      type: RENDERER_SVG,
      charId: char && char.id,
      html: function () { return svg; },
      mount: function (el) {
        if (!el) return false;
        if (el.querySelector('.aipet__svg')) return false;   /* 已由 html() 注入 */
        el.insertAdjacentHTML('afterbegin', svg);
        return true;
      },
      unmount: function (el) {
        const s = el && el.querySelector('.aipet__svg');
        if (s) { s.remove(); return true; }
        return false;
      },
      setState: function (el, s) { if (el) el.dataset.state = s; },
      setExpression: function () { return false; },
      setAction: function () { return false; },
      setDisplayMode: function () { return false; }
    };
  }

  /** 图片渲染器（自定义桌宠形象）：assets 为 data URL，产出 <img class="aipet__img">。
     与 svg 渲染器同契约：html() 首屏拼装、mount() 命令式注入、unmount() 释放。 */
  function createImageRenderer(char) {
    const dataUrl = (char && typeof char.assets === 'string' && char.assets) || '';
    const img = '<img class="aipet__img" src="' + dataUrl + '" alt="" aria-hidden="true">';
    return {
      type: RENDERER_IMAGE,
      charId: char && char.id,
      html: function () { return img; },
      mount: function (el) {
        if (!el) return false;
        if (el.querySelector('.aipet__img')) return false;   /* 已由 html() 注入 */
        el.insertAdjacentHTML('afterbegin', img);
        return true;
      },
      unmount: function (el) {
        const s = el && el.querySelector('.aipet__img');
        if (s) { s.remove(); return true; }
        return false;
      },
      setState: function (el, s) { if (el) el.dataset.state = s; },
      setExpression: function () { return false; },
      setAction: function () { return false; },
      setDisplayMode: function () { return false; }
    };
  }

  /** 渲染器工厂：按 renderer 字段分发；空 / 未知类型 ⇒ 回退默认角色的 svg 渲染器 */
  function createRenderer(char) {
    const c = (char && typeof char === 'object' && typeof char.renderer === 'string') ? char : null;
    if (c && c.renderer === RENDERER_SVG) return createSvgRenderer(c);
    if (c && c.renderer === RENDERER_IMAGE) return createImageRenderer(c);
    return createSvgRenderer(get(DEFAULT_ID));
  }

  /* 独立设置键：新角色偏好专用，与现有业务键完全隔离。
     ⚠️ 不得与 ledger_v2_ai_pet（显示开关 / 减弱动画）混用或改写。 */
  const CHAR_KEY = 'ledger_v2_pet_char';

  window.PetThemes = Object.freeze({
    CHAR_KEY: CHAR_KEY,
    DEFAULT_ID: DEFAULT_ID,
    RENDERER_SVG: RENDERER_SVG,
    RENDERER_IMAGE: RENDERER_IMAGE,
    RENDERER_LAYERED: RENDERER_LAYERED,
    RENDERER_LIVE2D: RENDERER_LIVE2D,
    MODE_FLOAT: MODE_FLOAT,
    MODE_GLASS: MODE_GLASS,
    MODES: MODES,
    defaultId: defaultId,
    list: list,
    get: get,
    exists: exists,
    register: register,
    unregister: unregister,
    normalizePref: normalizePref,
    createRenderer: createRenderer
  });
})();
