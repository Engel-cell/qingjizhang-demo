/* =========================================================
   js/ai-pet.js —— 悬浮式 AI 宠物（电脑/手机通用，Mock 阶段）
   ------------------------------------------------------------
   · 纯组件 + 轻量交互；AI 逻辑全部复用 ai-service.js
     （aiRequest / aiValidateDraft）与现有账本/分析/预算层
     （Store / anSummary / anByCategory / Budget）。
   · 不写第二套业务逻辑，不新增独立 Service 层。
   · 不碰 localStorage 业务键：宠物偏好独立键 ledger_v2_ai_pet。
   · 智能记账只产草稿；用户确认后才走现有 Store.add；确认前用现有
     aiValidateDraft() 做字段+分类+项目白名单校验；撤销只删本次新增。
   · 授权门禁：请求传 mode: aiConsentMode()；ai-service 内部还有
     注入式门禁兜底（app.js 启动时注册），传 mode:'mock' 也绕不过。
   · 防重复提交：请求期间 busy 守卫 + 控件禁用；确认/撤销各自幂等守卫。
   · Mock 标识：面板常驻「模拟」徽标；分析建议、对话回复均自带模拟字样。
   · XSS：聊天气泡用 textContent；卡片字段逐字段 escHtml。
   · 本文件在 ai-consent.js 之后、app.js 之前加载；运行期
     调用的 $ / t / money / Store / Budget / aiRequest 等全局均已就绪。
   ========================================================= */
(function () {
  'use strict';

  const PET_KEY = 'ledger_v2_ai_pet';
  // 仅在「主要页面」显示；设置页 / 原 AI 页 / 记账表单页不显示宠物。
  const MAIN_PAGES = ['home', 'stats', 'total', 'proj', 'budget', 'savings'];

  const rootEl = () => document.getElementById('aiPetRoot');

  let bubble, panel, logEl, inputEl, badgeEl, thinkingEl;
  let panelOpen = false;
  let curPage = 'home';
  let sheetOpen = false;
  let busy = false;          // 请求在途：禁止重复提交
  let confirming = false;    // 草稿确认在途：防双击重复写入
  let pendingCharId = null;  // 角色选择「预览态」；确认前只存内存、不写存储

  /* ---------- 偏好（独立键，不影响任何业务键） ---------- */
  function cfg() {
    let c = { enabled: true, reducedMotion: false };
    try {
      const r = JSON.parse(localStorage.getItem(PET_KEY) || '{}');
      if (r && typeof r === 'object') c = Object.assign(c, r);
    } catch (e) { /* 损坏即回退默认 */ }
    return c;
  }
  function saveCfg(c) {
    try { localStorage.setItem(PET_KEY, JSON.stringify(c)); } catch (e) {}
  }

  function granted() {
    return (typeof aiConsentState === 'function')
      && aiConsentState(aiConsentGet()) === 'granted';
  }
  function isMockRes(r) { return !!(r && r.meta && r.meta.mode === 'mock'); }
  /* 是否已接真实模型：与 app.js 的 useLive 完全同一判据
     （已配置 + 已授权 + 探测成功）。缺任一条件 → 回退 Mock。
     历史 bug：宠物原先只调 aiRequest（Mock），从不判断此项，
     导致「测试连接成功」后宠物依然返回模拟回复。 */
  function petLive() {
    return !!(window.AiLive && typeof AiLive.aiLiveActive === 'function' && AiLive.aiLiveActive());
  }

  /* ---------- 角色偏好（独立键 ledger_v2_pet_char）----------
     ★ 兼容性硬要求：
       · 不修改 ledger_v2_ai_pet 的结构或原有读写行为；
       · 不修改任何已有业务 LocalStorage 键；
       · 缺失 / 非法 JSON / 未知 charId ⇒ 一律安全回退到默认角色；
       · 不在备份文件中写入角色数据；
       · 不在启动时批量重写设置，也不清空或重置任何数据。
     读取与容错放在本文件（原本就持有 cfg()/saveCfg()），注册表保持纯数据。 */
  const CHAR_FALLBACK = Object.freeze({ v: 1, charId: 'yuzu-default', displayMode: 'float' });

  /** 读取并校验角色偏好；任何异常都返回默认偏好，不抛错、不改写存储。 */
  function charCfg() {
    const L = window.PetThemes;
    if (!L || typeof L.normalizePref !== 'function') return CHAR_FALLBACK;
    let raw = null;
    try {
      raw = JSON.parse(localStorage.getItem(L.CHAR_KEY) || 'null');
    } catch (e) {
      raw = null;                    /* 键缺失或 JSON 损坏 ⇒ 回退默认 */
    }
    try {
      return L.normalizePref(raw);
    } catch (e) {
      return CHAR_FALLBACK;
    }
  }

  /** 当前生效角色。未知 ID 由注册表内部回退，永远返回一个合法角色。 */
  function currentChar() {
    const L = window.PetThemes;
    if (!L || typeof L.get !== 'function') {
      return Object.freeze({ id: 'yuzu-default', renderer: 'svg', assets: null });
    }
    return L.get(charCfg().charId);
  }

  /* ---------- 渲染器实例（由注册表工厂产出）---------- */
  let renderer = null;
  let avatarHost = null;
  function ensureRenderer() {
    const L = window.PetThemes;
    if (!L || typeof L.createRenderer !== 'function') return null;
    /* 每次都从偏好重新解析：偏好未配置 / 损坏 / 未知 ID ⇒ 注册表内部回退默认角色 */
    const char = L.get(charCfg().charId);
    if (!renderer || renderer.charId !== char.id) renderer = L.createRenderer(char);
    return renderer;
  }

  /* =========================================================
     角色切换（阶段 3B）
     ------------------------------------------------------------
     · 预览态 pendingCharId 只存于内存；只有用户点「确认使用」才写
       ledger_v2_pet_char，满足「预览不持久化、确认才持久化」。
     · 打开设置面板时重置为当前已确认角色，关闭面板即放弃未确认选择。
     · 全程不动 ledger_v2_ai_pet / 任何业务键 / 备份格式。
     ========================================================= */
  function curCharId() { return charCfg().charId; }

  /** 当前生效显示模式（'float' | 'glass'）。 */
  function curDisplayMode() { return charCfg().displayMode; }

  /** 把当前生效的 displayMode 映射成 .aipet 上的视觉类（阶段 3B-3：方案 A，纯 CSS 类切换，不改渲染器）。 */
  function applyDisplayMode() {
    if (!bubble) return;
    bubble.classList.toggle('aipet--glass', curDisplayMode() === 'glass');
  }

  /** 切换生效角色：按当前存储重建渲染器，并重挂载桌宠气泡里的 SVG。
     只移除/重插 .aipet__svg，气泡按钮本身的 data-state 原样保留，状态语义不变。
     不碰其它任何设置，也不触发业务数据读写。 */
  function applyChar() {
    const rd = ensureRenderer();
    if (!rd || !bubble) return;
    const old = bubble.querySelector('.aipet__svg, .aipet__img');
    if (old) old.remove();
    rd.mount(bubble);
    applyDisplayMode();         /* 切角色后同步玻璃类（displayMode 不变） */
  }

  /** 构建角色选择卡片（每个注册角色一张，展现其内联 SVG 预览）。 */
  function buildCharPicker() {
    const list = document.getElementById('petCharList');
    if (!list) return;
    const L = window.PetThemes;
    if (!L || typeof L.list !== 'function') return;
    pendingCharId = curCharId();           // 打开面板 = 重置预览态，放弃上次的未确认选择
    list.innerHTML = '';
    L.list().forEach(ch => {
      const rd = L.createRenderer(ch);
      /* 名称兜底：t() 对 undefined 返回空串，绝不让卡片退化成「无名卡」 */
      const name = t(ch.name) || ch.id || t('我的桌宠');
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'petchar';
      card.setAttribute('role', 'radio');
      card.dataset.char = ch.id;
      card.setAttribute('aria-label', name);
      card.innerHTML =
        '<span class="petchar__preview">' + (rd ? rd.html() : '') + '</span>' +
        '<span class="petchar__name">' + escHtml(name) + '</span>' +
        '<span class="petchar__tick" aria-hidden="true">✓</span>' +
        '<span class="petchar__badge">' + escHtml(t('当前使用中')) + '</span>';
      card.addEventListener('click', () => { pendingCharId = ch.id; syncCharPicker(); });
      list.appendChild(card);
      /* 自定义角色（非内置）提供删除入口；点删除不触发卡片选中（stopPropagation）。
         用 span[role=button] 而非 button，避免 <button> 内嵌套 <button>（非法且会破坏结构）。 */
      if (!ch.builtin) {
        const del = document.createElement('span');
        del.className = 'petchar__del';
        del.setAttribute('role', 'button');
        del.setAttribute('tabindex', '0');
        del.setAttribute('aria-label', t('删除'));
        del.title = t('删除');
        del.textContent = '×';
        del.addEventListener('click', (ev) => { ev.stopPropagation(); onCharDelete(ch.id); });
        del.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); onCharDelete(ch.id); }
        });
        card.appendChild(del);
      }
    });
    syncCharPicker();
  }

  /** 刷新选中高亮 + 「当前使用中」标记 + 按钮可用态（不触碰存储）。 */
  function syncCharPicker() {
    const list = document.getElementById('petCharList');
    if (!list) return;
    const cur = curCharId();
    list.querySelectorAll('.petchar').forEach(c => {
      const on = c.dataset.char === pendingCharId;
      c.classList.toggle('is-active', on);          // 预览/选中高亮
      c.classList.toggle('is-current', c.dataset.char === cur); // 已确认生效
      c.setAttribute('aria-checked', String(on));
    });
    const confirm = document.getElementById('btnPetCharConfirm');
    const reset = document.getElementById('btnPetCharReset');
    if (confirm) confirm.disabled = (pendingCharId === cur);          // 没改动就不必确认
    if (reset)  reset.disabled = (cur === window.PetThemes.DEFAULT_ID);
  }

  function onCharConfirm() {
    const L = window.PetThemes;
    if (!L || !pendingCharId || !L.exists(pendingCharId)) return;
    try {
      localStorage.setItem(L.CHAR_KEY, JSON.stringify(L.normalizePref({ charId: pendingCharId, displayMode: curDisplayMode() })));
    } catch (e) { toast(t('保存失败，数据未写入')); return; }
    applyChar();
    syncCharPicker();
    buildModePicker();          // 模式预览里的头像跟着当前角色走
    toast(t('角色已切换'));
  }

  function onCharReset() {
    const L = window.PetThemes; if (!L) return;
    pendingCharId = L.DEFAULT_ID;
    try {
      localStorage.setItem(L.CHAR_KEY, JSON.stringify(L.normalizePref({ charId: L.DEFAULT_ID, displayMode: curDisplayMode() })));
    } catch (e) { toast(t('保存失败，数据未写入')); return; }
    applyChar();
    syncCharPicker();
    buildModePicker();
    toast(t('已恢复默认角色'));
  }

  /* =========================================================
     自定义桌宠形象（用户上传图片）
     ------------------------------------------------------------
     · 图片以 data URL 存于独立键 ledger_v2_pet_custom（数组，便于多张 / 删除）；
       前缀 ledger_v2_ 与「清除数据」同批清除，绝不污染业务键。
     · 角色定义不落本文件：注册表仍是真相源。本文件只负责「从存储读出 → 注册到
       PetThemes → 写入生效键」，满足既有「charId 存偏好、assets 存注册表」契约。
     · 启动时把已存自定义角色注册进 PetThemes，使 normalizePref/get/exists 在
       任何 charCfg() 调用前就能识别自定义 ID（跨 reload 生效的关键）。
     ========================================================= */
  const CUSTOM_KEY = 'ledger_v2_pet_custom';
  const CUSTOM_MAX_BYTES = 8 * 1024 * 1024;   // 源文件上限 8MB
  const CUSTOM_DIM = 220;                      // 缩放到 ≤220px，56px 气泡绰绰有余

  /** 读取并净化自定义角色数组；任何异常返回空数组。 */
  function loadCustomChars() {
    let arr = [];
    try { arr = JSON.parse(localStorage.getItem(CUSTOM_KEY) || '[]'); } catch (e) { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    return arr.filter(c => c && typeof c.id === 'string' && typeof c.dataUrl === 'string' && c.dataUrl.indexOf('data:image') === 0);
  }
  function saveCustomChars(arr) {
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(arr)); }
    catch (e) { toast(t('保存失败，数据未写入')); }
  }
  /** 注册单个自定义角色到 PetThemes（幂等：同 id 覆盖）。 */
  function registerCustomChar(c) {
    const L = window.PetThemes;
    if (!L || typeof L.register !== 'function') return;
    L.register({ id: c.id, name: c.name || t('我的桌宠'), desc: '', renderer: L.RENDERER_IMAGE, assets: c.dataUrl, builtin: false });
  }
  /** 启动时把本地已存自定义角色注册进注册表（在任何 charCfg 之前）。 */
  function registerAllCustomChars() {
    loadCustomChars().forEach(registerCustomChar);
  }
  /** 新增一张自定义形象并立即持久化；返回新角色 id（失败返回 null）。 */
  function addCustomChar(c) {
    const arr = loadCustomChars();
    arr.push(c);
    saveCustomChars(arr);
    registerCustomChar(c);
    return c.id;
  }
  /** 删除一张自定义形象（存储 + 注册表）。 */
  function removeCustomChar(id) {
    saveCustomChars(loadCustomChars().filter(c => c.id !== id));
    const L = window.PetThemes;
    if (L && typeof L.unregister === 'function') L.unregister(id);
  }

  /** 把用户所选图片文件 → 缩放到 CUSTOM_DIM 以内 → PNG data URL（保留透明）。 */
  function fileToPetDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onerror = function () { reject(new Error('read')); };
      reader.onload = function () {
        const img = new Image();
        img.onerror = function () { reject(new Error('decode')); };
        img.onload = function () {
          let w = img.naturalWidth || img.width, h = img.naturalWidth ? (img.naturalHeight || img.height) : img.height;
          if (!w || !h) { reject(new Error('size')); return; }
          if (w > CUSTOM_DIM || h > CUSTOM_DIM) {
            const r = Math.min(CUSTOM_DIM / w, CUSTOM_DIM / h);
            w = Math.max(1, Math.round(w * r)); h = Math.max(1, Math.round(h * r));
          }
          const cv = document.createElement('canvas');
          cv.width = w; cv.height = h;
          const ctx = cv.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          try { resolve(cv.toDataURL('image/png')); }
          catch (e) { reject(e); }
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /** 触发隐藏 file input 的选择对话框。 */
  function onPetUpload() {
    const input = document.getElementById('petUploadInput');
    if (input && input.click) input.click();
  }
  /** file input 的 change 处理：校验 → 缩放 → 存自定义角色 → 立即启用。 */
  function onPetUploadChange(e) {
    const input = e && e.target;
    const file = input && input.files && input.files[0];
    if (input) input.value = '';                 // 允许重复选同一文件
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast(t('请选择图片文件')); return; }
    if (file.size > CUSTOM_MAX_BYTES) { toast(t('图片太大（建议小于 8MB）')); return; }
    fileToPetDataUrl(file).then(function (dataUrl) {
      const id = 'custom-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const rawName = (file.name || '').replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*]/g, '').trim();
      const name = rawName.slice(0, 10) || t('我的桌宠');
      addCustomChar({ id: id, name: name, dataUrl: dataUrl });
      const L = window.PetThemes; if (!L) return;
      try {
        localStorage.setItem(L.CHAR_KEY, JSON.stringify(L.normalizePref({ charId: id, displayMode: curDisplayMode() })));
      } catch (err) { toast(t('保存失败，数据未写入')); return; }
      pendingCharId = id;
      applyChar();
      buildCharPicker();
      buildModePicker();
      /* 新卡出现在列表末尾，可能落在可视区外：滚到位 + 一闪高亮，
         让「上传成功」不只剩一个 toast，而是看得见摸得着。 */
      const newCard = document.querySelector('#petCharList .petchar[data-char="' + id + '"]');
      if (newCard) {
        newCard.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
        newCard.classList.add('petchar--flash');
        setTimeout(function () { newCard.classList.remove('petchar--flash'); }, 1600);
      }
      toast(t('自定义形象已启用'));
    }).catch(function () { toast(t('图片读取失败')); });
  }

  /** 删除自定义角色：从存储与注册表移除；若当前生效则回退默认。 */
  function onCharDelete(id) {
    const L = window.PetThemes; if (!L) return;
    const wasActive = (curCharId() === id);
    removeCustomChar(id);
    if (wasActive) {
      try {
        localStorage.setItem(L.CHAR_KEY, JSON.stringify(L.normalizePref({ charId: L.DEFAULT_ID, displayMode: curDisplayMode() })));
      } catch (e) { /* 忽略 */ }
      pendingCharId = L.DEFAULT_ID;
      applyChar();
    }
    buildCharPicker();
    buildModePicker();
    toast(t('已删除自定义形象'));
  }

  /* ---------- 显示模式选择器（阶段 3B-3：经典 / 玻璃）----------
     与角色选择器同一套 radiogroup 机制与「打开面板即构建、关闭即丢弃」约定；
     选中即写入并即时生效（不做独立预览态：选择本身就是显式用户动作，
     满足「用户主动切换时才更新 displayMode」「存储值=界面」）。
     恢复默认角色 / 切换角色均不动 displayMode（见 onCharReset / onCharConfirm）。 */
  function buildModePicker() {
    const list = document.getElementById('petModeList');
    if (!list) return;
    const L = window.PetThemes;
    if (!L || !L.MODES) return;
    list.innerHTML = '';
    /* 预览里放「当前生效角色」的小头像：两种模式用同一个头像，
       差异只在底色材质（透明 / 玻璃），用户一眼看懂选的是什么。
       自定义图片角色同样适用（渲染器产出 .aipet__img）。 */
    let previewInner = '';
    try {
      const curChar = L.get(curCharId());
      const rd = curChar ? L.createRenderer(curChar) : null;
      if (rd && typeof rd.html === 'function') previewInner = rd.html();
    } catch (e) { previewInner = ''; }
    L.MODES.forEach(function (m) {
      const isGlass = m === L.MODE_GLASS;
      const label = t(isGlass ? '玻璃模式' : '经典模式');
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'petchar';
      card.setAttribute('role', 'radio');
      card.dataset.mode = m;
      card.setAttribute('aria-label', label);
      card.innerHTML =
        '<span class="petchar__preview ' + (isGlass ? 'petchar__preview--glass' : 'petchar__preview--float') + '">' + previewInner + '</span>' +
        '<span class="petchar__name">' + escHtml(label) + '</span>' +
        '<span class="petchar__tick" aria-hidden="true">✓</span>' +
        '<span class="petchar__badge">' + escHtml(t('当前使用中')) + '</span>';
      card.addEventListener('click', function () { onModeSelect(m); });
      list.appendChild(card);
    });
    syncModePicker();
  }

  /** 刷新高亮（不触碰存储）。 */
  function syncModePicker() {
    const list = document.getElementById('petModeList');
    if (!list) return;
    const cur = curDisplayMode();
    list.querySelectorAll('.petchar').forEach(function (c) {
      const on = c.dataset.mode === cur;
      c.classList.toggle('is-active', on);
      c.classList.toggle('is-current', on);
      c.setAttribute('aria-checked', String(on));
    });
  }

  /** 显式切换显示模式：写入合法偏好 + 即时应用玻璃类。 */
  function onModeSelect(mode) {
    const L = window.PetThemes;
    if (!L || L.MODES.indexOf(mode) < 0) return;
    try {
      localStorage.setItem(L.CHAR_KEY, JSON.stringify(L.normalizePref({ charId: curCharId(), displayMode: mode })));
    } catch (e) { toast(t('保存失败，数据未写入')); return; }
    applyDisplayMode();
    syncModePicker();
    toast(mode === L.MODE_GLASS ? t('已切换玻璃模式') : t('已切换经典模式'));
  }

  /* 面板模式徽标：接真实模型显示「实时」，否则「模拟」。绝不能写死。 */
  function refreshModeBadge() {
    const el = document.getElementById('aiPetModeBadge');
    if (!el) return;
    const live = petLive();
    el.textContent = live ? t('实时') : t('模拟');
    el.classList.toggle('aipet-panel__mock--live', live);
    /* 未连接行动条（可发现性修复）：授权过、配置过、但没连上真实模型时出现；
       已连接（实时）或未授权时都不显示，避免打扰。点击直达 AI 助手页密钥输入框。 */
    const hint = document.getElementById('aiPetConnHint');
    if (hint) {
      let consented = false;
      try { consented = typeof aiConsentAllows === 'function' && aiConsentAllows(); } catch (e) { /* 忽略 */ }
      const show = !live && consented;
      hint.hidden = !show;
      if (show) hint.textContent = t('AI 未连接（模拟模式）· 点此设置 API 密钥');
    }
  }

  /* ---------- 状态视觉 ----------
     阶段 3A：状态改由渲染器写入；语义与改造前逐值一致（只写 .aipet 的 data-state）。 */
  function setState(s) {
    const rd = ensureRenderer();
    if (rd && typeof rd.setState === 'function') rd.setState(bubble, s);
    else if (bubble) bubble.dataset.state = s;      /* 兜底，行为不变 */
    if (badgeEl) badgeEl.hidden = (s !== 'locked');
  }

  /* ---------- 加载指示：全日志只允许一个，绝不重复添加 ---------- */
  function showLoading() {
    if (!logEl) return;
    hideLoading();
    const d = document.createElement('div');
    d.className = 'aipet-loading';
    d.id = 'aiPetLoading';
    d.textContent = t('思考中…');
    logEl.appendChild(d);
    logEl.scrollTop = logEl.scrollHeight;
  }
  function hideLoading() {
    const e = logEl && logEl.querySelector('#aiPetLoading');
    if (e) e.remove();
  }

  /* ---------- 交互锁定（请求期间防重复提交；关闭按钮始终保持可用） ---------- */
  function lockControls(on) {
    busy = !!on;
    if (panel) {
      const list = panel.querySelectorAll('[data-petact]');
      for (let i = 0; i < list.length; i++) list[i].disabled = !!on;
    }
    if (inputEl) inputEl.disabled = !!on;
    if (thinkingEl) thinkingEl.hidden = !on;
    if (bubble && on) bubble.dataset.state = 'thinking';
  }

  /* ---------- 显隐策略（与授权解耦） ---------- */
  function showPet() {
    const r = rootEl(); if (!r) return;
    const c = cfg();
    const visible = c.enabled
      && MAIN_PAGES.indexOf(curPage) >= 0
      && !sheetOpen;
    r.hidden = !visible;
    if (!visible) { closePanel(); return; }
    setState(granted() ? (panelOpen ? 'answer' : 'idle') : 'locked');
  }

  /* ---------- 面板开关 ---------- */
  function openPanel() {
    if (!granted()) { renderLocked(); panel.hidden = false; panelOpen = true; setState('locked'); return; }
    panel.hidden = false; panelOpen = true; setState('answer');
    refreshModeBadge();          // 每次开面板都按当前真实状态刷新「实时/模拟」
    /* 启动时探测可能因网络未就绪而失败（真机实证：force-stop 后秒开，88ms 就 unreachable）。
       若密钥/配置都在、仅因网络失败停留模拟态，且距上次探测已过 10s：开面板时静默重试一次，
       网络恢复后用户一开面板就是「实时」，不必跑去手动点测试连接。 */
    try {
      var L = window.AiLive;
      if (L && !petLive() && L.aiLiveConfigured() && L.aiLiveHasKey() && typeof L.aiLiveProbe === 'function') {
        var lp = L.aiLiveLastProbe();
        if (lp && String(lp.status || '').indexOf('network-error') === 0 && Date.now() - lp.at > 10000) {
          Promise.resolve(L.aiLiveProbe()).then(function () { refreshModeBadge(); }).catch(function () { /* 忽略 */ });
        }
      }
    } catch (e) { /* 忽略 */ }
    if (logEl && !logEl.childElementCount) {
      appendBubble('ai', t('我是你的记账小助手，点下面的按钮就能分析、查预算或记账～'));
    }
  }
  function closePanel() {
    if (panel) panel.hidden = true;
    panelOpen = false;
    const r = rootEl();
    if (r && !r.hidden) setState(granted() ? 'idle' : 'locked');
  }
  function togglePanel() { if (panelOpen) closePanel(); else openPanel(); }

  /* ---------- 消息渲染（XSS 安全） ---------- */
  function appendBubble(role, text) {
    const div = document.createElement('div');
    div.className = 'aipet-bubble aipet-bubble--' + role;
    div.textContent = text;                 // textContent：杜绝 XSS
    logEl.appendChild(div);
    logEl.scrollTop = logEl.scrollHeight;
    return div;
  }
  function appendCard(html) {
    const div = document.createElement('div');
    div.className = 'aipet-card';
    div.innerHTML = html;                   // 动态字段已逐字段 escHtml
    logEl.appendChild(div);
    logEl.scrollTop = logEl.scrollHeight;
    return div;
  }
  function renderLocked() {
    logEl.innerHTML = '';
    appendCard('<p class="aipet-lock">' + escHtml(t('AI 功能需要授权后启用')) + '</p>');
    const btn = document.createElement('button');
    btn.className = 'aipet-btn aipet-btn--primary';
    btn.textContent = t('去设置授权');
    btn.addEventListener('click', () => { if (typeof openSettings === 'function') openSettings(); });
    logEl.appendChild(btn);
  }
  /** 错误卡：文字说明 + 可选「重试」（重试携带原参数，不重复添加历史错误） */
  function appendError(code, retryFn) {
    appendCard('<p class="aipet-err">' + escHtml(t('出错了') + '：' + aiErrText(code)) + '</p>');
    if (typeof retryFn === 'function') {
      const btn = document.createElement('button');
      btn.className = 'aipet-btn aipet-btn--ghost';
      btn.textContent = t('重试');
      btn.addEventListener('click', () => { btn.disabled = true; retryFn(); });
      logEl.appendChild(btn);
      logEl.scrollTop = logEl.scrollHeight;
    }
  }

  /* ---------- 月份工具（仅用于把「上月」的本地汇总取出来对比） ---------- */
  function prevMonthOf(month) {
    const p = String(month || '').split('-');
    let y = Number(p[0]), m = Number(p[1]);
    if (!y || !m) return month;
    m -= 1; if (m < 1) { m = 12; y -= 1; }
    return y + '-' + (m < 10 ? '0' : '') + m;
  }

  /* ---------- 对话 ---------- */
  async function doChat(preset) {
    if (busy) return;
    const msg = (typeof preset === 'string' ? preset : (inputEl.value || '')).trim();
    if (!msg) { toast(t('请先输入内容')); if (inputEl) inputEl.focus(); return; }
    if (!granted()) { appendBubble('ai', t('AI 功能需要授权后启用')); return; }
    appendBubble('user', msg);
    if (typeof preset !== 'string') inputEl.value = '';
    lockControls(true); showLoading();
    const useLive = petLive();
    let r;
    try {
      const month = curMonth();
      /* 已配置真实模型且探测成功 → 走真实模型；否则回退 Mock（与 app.js aiSendChat 同判据） */
      r = useLive
        ? await AiLive.aiLiveChat({ message: msg, month, records: Store.byScope(App.scope, month) })
        : await aiRequest({
            task: 'chat', message: msg, month,
            records: Store.byScope(App.scope, month), budget: null,
            mode: aiConsentMode()
          });
    } finally {
      hideLoading(); lockControls(false);
      if (panelOpen) setState('answer');
    }
    if (!r.ok) { appendError(r.error && r.error.code, () => doChat(msg)); return; }
    /* 真实模型的回复明确标注来源，绝不与 Mock 混淆 */
    appendBubble('ai', (useLive ? t('实时模型') + '：' : '') + r.data.reply);
  }

  /* ---------- 消费分析 ----------
     真实统计值全部来自现有 analytics（anSummary / anByCategory）；
     解释性文案来自 Mock 响应，并自带模拟字样。二者视觉分区。 */
  function renderAnalysis(r, useLive) {
    const month = curMonth();
    const recs = Store.byScope(App.scope, month);
    const sum = anSummary(recs);

    if (!sum.expense && !sum.income) {
      appendCard(
        '<div class="aipet-result aipet-result--empty">' +
          '<p class="aipet-empty">' + escHtml(t('本月还没有记录，先记一笔再看看分析～')) + '</p>' +
        '</div>');
      return;
    }

    const cats = anByCategory(recs, 'expense').slice(0, 3);
    const catRows = cats.map(c =>
      '<div class="aipet-result__row"><span>' + escHtml(c.name) + '</span><b>' +
        money(c.amount) + ' · ' + Math.round((c.share || 0) * 100) + '%</b></div>').join('');

    const prevSum = anSummary(Store.byScope(App.scope, prevMonthOf(month)));
    let mom = '';
    if (prevSum.expense > 0) {
      const d = sum.expense - prevSum.expense;
      const pct = Math.round(Math.abs(d) / prevSum.expense * 100);
      mom = '<div class="aipet-result__row"><span>' + escHtml(t('较上月')) + '</span><b>' +
        (d > 0 ? '+' : d < 0 ? '-' : '') + pct + '%</b></div>';
    }

    const advice = (r.data.advice || []).map(a => '<li>' + escHtml(a) + '</li>').join('');

    appendCard(
      '<div class="aipet-result">' +
        '<div class="aipet-result__row"><span>' + t('支出') + '</span><b>' + money(sum.expense) + '</b></div>' +
        '<div class="aipet-result__row"><span>' + t('收入') + '</span><b>' + money(sum.income) + '</b></div>' +
        '<div class="aipet-result__row"><span>' + t('当月净收支') + '</span><b>' + moneySigned(sum.net) + '</b></div>' +
        (catRows ? '<div class="aipet-result__sub">' + escHtml(t('主要支出')) + '</div>' + catRows : '') +
        mom +
        /* 「模拟文案」只在真走 Mock 时标注；接了真实模型就不能再这么说 */
        (advice ? (useLive ? '' : '<div class="aipet-result__sub aipet-result__sub--mock">' + escHtml(t('模拟文案')) + '</div>') +
          '<ul class="aipet-advice">' + advice + '</ul>' : '') +
      '</div>');
  }

  async function doAnalyze() {
    if (busy) return;
    if (!granted()) { renderLocked(); return; }
    lockControls(true); showLoading();
    const useLive = petLive();
    let r;
    try {
      const month = curMonth();
      /* 已配置真实模型且探测成功 → 走真实模型；否则回退 Mock（与 app.js aiAnalyze 同判据） */
      r = useLive
        ? await AiLive.aiLiveAnalyze({ month: month, records: Store.byScope(App.scope, month), budget: null })
        : await aiRequest({
            task: 'analyze', month,
            records: Store.byScope(App.scope, month), budget: null,
            mode: aiConsentMode()
          });
    } finally {
      hideLoading(); lockControls(false);
      if (panelOpen) setState('answer');
    }
    if (!r.ok) { appendError(r.error && r.error.code, doAnalyze); return; }
    renderAnalysis(r, useLive);
  }

  /* ---------- 预算查看（全部来自现有 Budget 模块的真实计算） ---------- */
  function doBudget() {
    if (busy) return;
    if (!granted()) { renderLocked(); return; }
    const u = Budget.getUsage(App.budgetType);
    const has = u.budget !== null && u.budget > 0;      // 与 Budget 内部 hasBudget 一致
    const pct = has ? Math.round((u.ratio || 0) * 100) : null;
    const statusZh = has
      ? ({ normal: t('正常'), near: t('接近上限'), over: t('超出预算') }[u.status] || t('正常'))
      : t('未设置');

    const row = (k, v, cls) => '<div class="aipet-result__row"><span>' + escHtml(k) + '</span><b' +
      (cls ? ' class="' + cls + '"' : '') + '>' + v + '</b></div>';

    appendCard(
      '<div class="aipet-result">' +
        row(t('本期预算'), has ? money(u.budget) : escHtml(t('未设置'))) +
        row(t('已花费'), money(u.spent)) +
        (has ? row(t('剩余'), money(Math.abs(u.remaining || 0))) : '') +
        (has ? row(t('使用比例'), pct + '%') : '') +
        row(t('预算状态'), escHtml(statusZh), 'aipet-badge aipet-badge--' + u.status) +
        (has ? '' : '<button class="aipet-btn" data-petgoto="budget" type="button">' + escHtml(t('去设置预算')) + '</button>') +
      '</div>');
  }

  /* ---------- 智能记账 ---------- */
  async function doBookkeep() {
    if (busy) return;
    if (!granted()) { renderLocked(); return; }
    const hint = (inputEl.value || '').trim();
    if (!hint) {                                  // 输入不足：明确要求补充，绝不猜
      toast(t('请先描述这笔消费，例如：今天午饭 25 元'));
      inputEl.focus();
      return;
    }
    lockControls(true); showLoading();
    const useLive = petLive();
    let r;
    try {
      const month = curMonth();
      // 与 app.js aiBookkeep 同源：bookkeep 载荷不接受 message 字段（仅 chat 可带）。
      r = useLive
        ? await AiLive.aiLiveBookkeep({ message: hint, month, records: Store.byScope(App.scope, month) })
        : await aiRequest({
            task: 'bookkeep', month,
            records: Store.byScope(App.scope, month), budget: null,
            mode: aiConsentMode()
          });
    } finally {
      hideLoading(); lockControls(false);
      if (panelOpen) setState('answer');
    }
    if (!r.ok) { appendError(r.error && r.error.code, doBookkeep); return; }
    const drafts = (r.data.drafts || []);
    if (!drafts.length) { appendError('empty-response', doBookkeep); return; }
    renderDrafts(drafts, hint, useLive);
  }

  /* ---------- 智能记账：只出草稿，确认才写账本 ---------- */
  function renderDrafts(drafts, hint, useLive) {
    const rows = drafts.map(d => {
      const typeZh = d.type === 'income' ? t('收入') : t('支出');
      const cat = (typeof catLabelOf === 'function') ? catLabelOf(d.catId, d.type) : d.catId;
      return '<div class="aipet-draft__row">' +
        '<span class="aipet-draft__type">' + escHtml(typeZh) + '</span>' +
        '<span class="aipet-draft__cat">' + escHtml(cat) + '</span>' +
        '<span class="aipet-draft__amt">' + money(d.amount) + '</span>' +
        '<span class="aipet-draft__date">' + escHtml(d.date) + '</span>' +
        (d.note ? '<span class="aipet-draft__note">' + escHtml(d.note) + '</span>' : '') +
      '</div>';
    }).join('');
    const card = appendCard(
      '<div class="aipet-draft">' +
        /* 接了真实模型就不该再写「未连接真实 AI」；改成明确的 AI 来源提示 */
        (useLive
          ? '<p class="aipet-draft__tag aipet-draft__tag--live">' + escHtml(t('AI 生成，请核对后确认')) + '</p>'
          : '<p class="aipet-draft__tag">' + escHtml(t('模拟示例（未连接真实 AI）')) + '</p>') +
        (hint ? '<p class="aipet-draft__src">' + escHtml(t('你的描述') + '：' + hint) + '</p>' : '') +
        '<p class="aipet-draft__title">' + escHtml(t('确认以下草稿？')) + '</p>' +
        rows +
        '<div class="aipet-draft__acts">' +
          '<button class="aipet-btn" id="aiPetCancel" type="button">' + escHtml(t('取消')) + '</button>' +
          '<button class="aipet-btn aipet-btn--primary" id="aiPetConfirm" type="button">' + escHtml(t('确认记入')) + '</button>' +
        '</div>' +
      '</div>');
    card.querySelector('#aiPetCancel').addEventListener('click', () => {
      card.remove();                                 // 取消不写任何记录
      toast(t('已取消草稿'));
    });
    card.querySelector('#aiPetConfirm').addEventListener('click', () => confirmDrafts(drafts, card));
  }

  function confirmDrafts(drafts, card) {
    if (confirming) return;                          // 防双击/连点重复写入
    confirming = true;
    const btn = card.querySelector('#aiPetConfirm');
    if (btn) { btn.disabled = true; }

    const projectIds = (Store.projects || []).map(p => p.id);
    const added = [];
    const rejected = [];
    for (const d of drafts) {
      // 确认前用**现有** aiValidateDraft 复核：字段、金额、日期、分类/项目白名单
      const cats = ((typeof CATS !== 'undefined' && (CATS[d.type] || CATS.expense)) || []).map(c => c.id);
      const v = aiValidateDraft(d, { catIds: cats, projectIds: projectIds, defaultProjectId: 'daily' });
      if (!v.ok) { rejected.push(v.error && v.error.code); continue; }
      const rec = Store.add({
        type: v.data.type, catId: v.data.catId, amount: v.data.amount,
        date: v.data.date, note: v.data.note || '', projectId: v.data.projectId || 'daily'
      });
      if (rec) added.push(rec.id); else rejected.push('save-failed');
    }
    confirming = false;

    if (!added.length) {
      const why = rejected.length ? aiErrText(rejected[0]) : t('保存失败，数据未写入');
      card.innerHTML = '<p class="aipet-err">' + escHtml(t('草稿内容不合法，未写入') + '：' + why) + '</p>';
      toast(t('保存失败，数据未写入'));
      return;
    }

    toast(t('草稿已记入'));
    card.innerHTML = '<p>' + escHtml(t('草稿已记入') + '（' + added.length + '）') +
      (rejected.length ? '　<span class="aipet-err">' + escHtml(t('部分草稿未写入')) + '</span>' : '') +
      '</p><div class="aipet-draft__acts">' +
      '<button class="aipet-btn" id="aiPetUndo" type="button">' + escHtml(t('撤销')) + '</button></div>';
    const undoBtn = card.querySelector('#aiPetUndo');
    undoBtn.addEventListener('click', () => {
      if (undoBtn.disabled) return;                  // 防撤销连点
      undoBtn.disabled = true;
      let okAll = true;
      for (const id of added) { if (!Store.remove(id)) okAll = false; }   // 只撤销本次新增
      toast(okAll ? t('已撤销记入') : t('保存失败，数据未写入'));
      if (okAll) card.remove(); else undoBtn.disabled = false;
    });
  }

  /* ---------- 布局：避开底部导航 / 安全区 / 软键盘 / 桌面居中框 ---------- */
  function reposition() {
    const r = rootEl(); if (!r) return;
    const vv = window.visualViewport;
    const vvH = (vv && vv.height) || window.innerHeight;
    const vvTop = (vv && vv.offsetTop) || 0;

    // 垂直：默认贴在底部导航上方。
    const tb = document.querySelector('.tabbar');
    let bottom = 96;
    if (tb) {
      const rect = tb.getBoundingClientRect();
      bottom = Math.max(96, window.innerHeight - rect.top + 12);
    }
    // 软键盘：可视视口收缩时，把宠物/面板抬到「可视区底部」之上，保证输入框不被键盘挡。
    // （Android 有的实现是缩小布局视口，有的是键盘浮层不动布局 —— 两种都能覆盖。）
    const shrink = Math.max(0, window.innerHeight - (vvH + vvTop));
    if (shrink > 0) bottom = Math.max(bottom, shrink + 12);
    r.style.bottom = bottom + 'px';

    // 水平：锚定「应用外框」.phone 的右边缘，而不是视口右边缘。
    const ph = document.querySelector('.phone');
    if (ph) {
      const pr = ph.getBoundingClientRect();
      const gap = Math.max(0, window.innerWidth - pr.right);
      r.style.right = (gap + 14) + 'px';
    } else {
      r.style.right = '14px';
    }

    if (panel) {
      panel.style.maxHeight = Math.max(200, vvH - 110) + 'px';
      if (panelOpen && logEl) logEl.scrollTop = logEl.scrollHeight;
    }
  }

  /* ---------- 弹层显隐：开弹层时隐藏宠物，防遮挡/穿透 ---------- */
  function onSheetChange() {
    sheetOpen = false;
    document.querySelectorAll('.sheet').forEach(s => { if (!s.hidden) sheetOpen = true; });
    showPet();
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    bubble.addEventListener('click', () => { if (rootEl().hidden) return; togglePanel(); });
    panel.addEventListener('click', (e) => {
      const act = e.target.closest && e.target.closest('[data-petact]');
      if (act) {
        if (act.disabled) return;                 // 请求在途：忽略点击
        const a = act.dataset.petact;
        if (a === 'chat') doChat();
        else if (a === 'analyze') doAnalyze();
        else if (a === 'budget') doBudget();
        else if (a === 'bookkeep') doBookkeep();
        return;
      }
      const go2 = e.target.closest && e.target.closest('[data-petgoto]');
      if (go2) { closePanel(); if (typeof go === 'function') go(go2.dataset.petgoto); return; }
      if (e.target.id === 'aiPetClose') closePanel();
    });
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doChat(); }   // Shift+Enter 换行
    });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', reposition);
    window.addEventListener('resize', reposition);
    window.addEventListener('orientationchange', reposition);
    // 软键盘弹出/收起会改变可视视口，且动画有延迟 —— 聚焦后再量一次
    inputEl.addEventListener('focus', () => setTimeout(reposition, 300));
    inputEl.addEventListener('blur', () => setTimeout(reposition, 150));

    // 设置开关（静态 markup，绑定一次）
    const tog = document.getElementById('petToggle');
    if (tog) {
      tog.checked = cfg().enabled;
      tog.addEventListener('change', () => { const c = cfg(); c.enabled = tog.checked; saveCfg(c); showPet(); });
    }
    const rm = document.getElementById('petReduced');
    if (rm) {
      rm.checked = cfg().reducedMotion;
      rm.addEventListener('change', () => {
        const c = cfg(); c.reducedMotion = rm.checked; saveCfg(c);
        const r = rootEl(); if (r) r.classList.toggle('aipet-rm', rm.checked);
      });
    }

    /* 宠物面板设置入口（可发现性修复）：⚙ 直达设置抽屉的「宠物形象」分组 */
    const gearBtn = document.getElementById('aiPetGearBtn');
    if (gearBtn) {
      gearBtn.addEventListener('click', () => {
        if (typeof openSettings === 'function') openSettings();
        /* 等抽屉与选择器构建完再滚动到宠物分组 */
        setTimeout(() => {
          const el = document.getElementById('petCharList');
          if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
        }, 350);
      });
    }
    /* 未连接行动条：直达 AI 助手页的密钥输入框 */
    const connHint = document.getElementById('aiPetConnHint');
    if (connHint) {
      connHint.addEventListener('click', () => {
        if (typeof go === 'function') go('ai');
        setTimeout(() => {
          const card = document.getElementById('aiConnCard');
          if (card && card.scrollIntoView) card.scrollIntoView({ block: 'start' });
          const key = document.getElementById('aiConnKeyInput');
          if (key && key.focus) key.focus();
        }, 350);
      });
    }

    // 角色切换 UI（阶段 3B）：确认才写存储，取消/关闭设置面板放弃未确认预览
    const confirmCharBtn = document.getElementById('btnPetCharConfirm');
    if (confirmCharBtn) confirmCharBtn.addEventListener('click', onCharConfirm);
    const resetCharBtn = document.getElementById('btnPetCharReset');
    if (resetCharBtn) resetCharBtn.addEventListener('click', onCharReset);
    // 自定义形象上传（用户图片 → data URL → 注册 → 立即启用）
    const uploadBtn = document.getElementById('btnPetUpload');
    if (uploadBtn) uploadBtn.addEventListener('click', onPetUpload);
    const uploadInput = document.getElementById('petUploadInput');
    if (uploadInput) uploadInput.addEventListener('change', onPetUploadChange);
    // 打开设置页时重建角色选择器（离开设置页即丢弃 pendingCharId 预览态）
    // 2026-10-16：设置由侧滑抽屉（#sheetSettings 的 hidden 属性）迁入 .page 体系
    //（#pageSettings 的 is-active 类），观察目标与判据随之更改；显隐逻辑不变
    //（MAIN_PAGES 不含 settings，进入设置页桌宠自动隐藏）。
    const setPage = document.getElementById('pageSettings');
    if (setPage) {
      const sobs = new MutationObserver(() => { if (setPage.classList.contains('is-active')) { buildCharPicker(); buildModePicker(); } });
      sobs.observe(setPage, { attributes: true, attributeFilter: ['class'] });
    }

    const obs = new MutationObserver(onSheetChange);
    document.querySelectorAll('.sheet').forEach(s => obs.observe(s, { attributes: true, attributeFilter: ['hidden'] }));
  }

  /* ---------- 宠物外观 ----------
     阶段 3A：外观数据（内联 SVG）已迁至 js/pet-themes.js 的角色注册表中，
     本文件不再直接持有角色图像，改由渲染器接口绘制 —— 目的：
     把「选哪个角色」与「怎么把角色画出来」解耦。
     ⚠️ 迁移为逐字符原样搬运，尺寸 / 颜色 / 位置 / 动画 / 可访问性属性均不变。 */

  /* ---------- 初始化（由 app.js 在启动末尾调用） ---------- */
  function init() {
    const r = rootEl(); if (!r) return;
    /* 由注册表工厂产出渲染器：把「选哪个角色」与「怎么画」解耦 */
    const rd = ensureRenderer();
    r.innerHTML =
      '<button class="aipet" id="aiPetBubble" data-state="idle" type="button" aria-label="AI 宠物">' +
        (rd ? rd.html() : '') +
        '<span class="aipet__badge" id="aiPetBadge" hidden>🔒</span>' +
        '<span class="aipet__thinking" id="aiPetThinking" hidden>…</span>' +
      '</button>' +
      '<div class="aipet-panel" id="aiPetPanel" hidden>' +
        '<div class="aipet-panel__head">' +
          '<span class="aipet-panel__title">' + t('AI 宠物') + '</span>' +
          '<span class="aipet-panel__mock" id="aiPetModeBadge">' + t('模拟') + '</span>' +
          '<button class="aipet-panel__x" id="aiPetGearBtn" type="button" aria-label="' + t('宠物设置') + '" title="' + t('宠物设置') + '">⚙</button>' +
          '<button class="aipet-panel__x" id="aiPetClose" type="button" aria-label="关闭">✕</button>' +
        '</div>' +
        /* 未连接真实模型时的行动条：点一下直达 AI 助手页的密钥输入框（可发现性修复） */
        '<button class="aipet-panel__hint" id="aiPetConnHint" type="button" hidden></button>' +
        '<div class="aipet-panel__log" id="aiPetLog"></div>' +
        '<div class="aipet-panel__quick">' +
          '<button class="aipet-qbtn" data-petact="chat" type="button">' + t('对话') + '</button>' +
          '<button class="aipet-qbtn" data-petact="analyze" type="button">' + t('分析') + '</button>' +
          '<button class="aipet-qbtn" data-petact="budget" type="button">' + t('预算') + '</button>' +
          '<button class="aipet-qbtn" data-petact="bookkeep" type="button">' + t('记账') + '</button>' +
        '</div>' +
        '<div class="aipet-panel__input">' +
          '<textarea id="aiPetInput" rows="1" placeholder="' + t('输入消息，或描述一笔消费…') + '"></textarea>' +
          '<button class="aipet-btn aipet-btn--primary" data-petact="chat" type="button">' + t('发送') + '</button>' +
        '</div>' +
      '</div>';

    bubble     = document.getElementById('aiPetBubble');
    panel      = document.getElementById('aiPetPanel');
    logEl      = document.getElementById('aiPetLog');
    inputEl    = document.getElementById('aiPetInput');
    badgeEl    = document.getElementById('aiPetBadge');
    thinkingEl = document.getElementById('aiPetThinking');

    /* 挂载角色：宿主为 .aipet 气泡；svg 渲染器发现标记已由 html() 注入则 no-op */
    avatarHost = bubble;
    if (rd && typeof rd.mount === 'function') rd.mount(avatarHost);
    applyDisplayMode();          /* 初始装配时按当前 displayMode 挂玻璃类 */

    refreshModeBadge();
    bind();
    const c = cfg();
    if (rootEl()) rootEl().classList.toggle('aipet-rm', c.reducedMotion);
    reposition();
    showPet();
  }

  /* ---------- 暴露给 app.js 的钩子 ---------- */

  /* 启动时把本地已存自定义角色注册进 PetThemes，使 charId 校验在首屏渲染前就生效。 */
  registerAllCustomChars();

  window.AiPet = {
    init,
    onPage(page) { curPage = page || 'home'; showPet(); },
    onConsentChange() {
      showPet();
      const g = granted();
      if (panelOpen && !g) { renderLocked(); setState('locked'); }
      else if (panelOpen && g) { setState('idle'); }
    },
    setEnabled(v) { const c = cfg(); c.enabled = !!v; saveCfg(c); showPet(); },
    isEnabled() { return cfg().enabled; }
  };
})();
