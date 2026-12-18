/* =========================================================
   app.js —— 视图层
   作用域：total（总账户） | all（全部项目） | 项目 id
   ========================================================= */

const $  = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

/* ---------------------------------------------------------
   HTML 文本转义（F2 修复）
   ---------------------------------------------------------
   本文件大量使用模板字符串 + innerHTML 渲染；凡是**动态数据**
   （账单备注、项目名/图标/颜色、AI 草稿、洞察里带的用户原文、
   备份导入的数据）进入 innerHTML 前，必须过这一道。
   转义 & < > " ' 以及反引号（反引号在部分浏览器可作属性分隔符）。
   ⚠️ 只用于「文本 / 属性值」位置；已转义的内容不要再转义一次。
   ⚠️ 开发者可控的静态文案（t() 词典、内置分类名）不需要转义 ——
      但它们若掺了用户数据（如 anaText 的 {raw} 备注），成品必须转义。
   --------------------------------------------------------- */
function escHtml(s) {
  const v = (s === null || s === undefined) ? '' : String(s);
  return v.replace(/[&<>"'`]/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;'
  })[c]);
}

const App = {
  page: 'home',
  scope: 'total',        // 当前作用域
  filter: 'all',
  homeMonth: null,
  statMonth: null,
  statType: 'expense',
  editId: null,
  form: null,
  budgetType: 'week',    // 预算页当前周期：week / month / year
  savFrom: 'home',       // 存钱页的返回目标（从哪个页面进来）
  setFrom: 'home',       // 设置页的返回目标（2026-10-16 设置由抽屉迁入 .page 后启用）
  search: searchDefault(), // 搜索 + 高级筛选条件（**只读**，绝不写回 Store）
  // 趋势图口径。属于「看哪里」的浏览状态 —— 与 filter/search 一样不落盘。
  // 单一事实来源就是这里：UI 只读它、只改它，不另存第二份。
  trendKind: 'last7',   // last7 | last30 | last3m
  trendSide: 'expense', // expense | income
  // 排序。与 App.filter（收支）、App.search（关键词/分类/项目/金额）**互不相干**：
  // 三者各自单一来源，永不互相覆盖。清除筛选不会动排序，反之亦然。
  sort: 'date_desc'     // date_desc | date_asc | amount_desc | amount_asc
};

function blankForm(projectId = 'daily') {
  return {
    type: 'expense', catId: 'food', amountStr: '',
    date: ymd(new Date()), note: '',
    projectId, excludeFromTotal: false,
    // 钱包：支付账户（null = 未关联）。旧记录没有这个字段，保持原状。
    accountId: null,
    // Wallet 2.0：扣款 / 入账项目（null = 不指定）。绝不默认选任何钱包。
    walletId: null
  };
}

/* ---------- 日期辅助 ----------
   ⚠️ 这里的所有「年 / 月 / 日 / 周几 / 今天 / 昨天」都必须过 t()。
   之前是硬编码中文，切英文时日期栏完全不变 —— 是全量 i18n 的主要缺口之一。
   **只改显示，绝不碰 date 字段格式**（'YYYY-MM-DD' 是排序与存储的依据）。*/
function curMonth() { return ymd(new Date()).slice(0, 7); }
function shiftMonth(m, d) {
  const [y, mm] = m.split('-').map(Number);
  const o = new Date(y, mm - 1 + d, 1);
  return `${o.getFullYear()}-${pad2(o.getMonth() + 1)}`;
}

/** 星期几 → 词典 key。用数组索引取，索引本身就是 0..6 的 Sunday-first。 */
const WEEK_KEYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEK_KEYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function weekKey(d) {
  return (I18N.get() === 'en' ? WEEK_KEYS_EN : WEEK_KEYS)[new Date(d).getDay()];
}

function monthLabel(m) {
  const [y, mm] = m.split('-').map(Number);
  // 英文用 "October 2026" 的语序，不能沿用「2026年10月」的字面拼接
  if (I18N.get() === 'en') {
    const NAME_EN = ['January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'];
    return NAME_EN[mm - 1] + ' ' + y;
  }
  return t('{0}年{1}月', y, mm);
}

function dayLabel(s) {
  const today = ymd(new Date());
  const yest = ymd(new Date(Date.now() - 86400000));
  const [y, m, d] = s.split('-').map(Number);
  const wk = t(weekKey(new Date(y, m - 1, d)));
  const md = t('{0}月{1}日 周{2}', m, d, wk);
  if (s === today) return t('今天 · {0}', md);
  if (s === yest) return t('昨天 · {0}', md);
  return md;
}

/** 作用域展示信息 */
function scopeInfo() {
  if (App.scope === 'total') return { icon: '📊', name: t('总账户') };
  if (App.scope === 'all') return { icon: '🗂', name: t('全部项目') };
  const p = Store.project(App.scope);
  // 项目名是**用户输入**，不翻译；但缺失时回退到词典里的默认名。
  return p ? { icon: p.icon, name: p.name, project: p } : { icon: '📊', name: t('总账户') };
}

/* ---------- 消费趋势 ---------- */

/** 把趋势区间说清楚 —— 用户必须知道在看哪段时间。 */
function trendRangeLabel(tr) {
  if (!tr || !tr.from || !tr.to) return '';
  if (tr.kind === 'last3m') {
    // 3 个自然月：按「8月 – 10月」说，不暴露内部 key
    const a = Number(tr.from.slice(5, 7)), b = Number(tr.to.slice(5, 7));
    return t('{0}月 – {1}月', a, b);
  }
  const a = Number(tr.from.slice(5, 7)), ad = Number(tr.from.slice(8, 10));
  const b = Number(tr.to.slice(5, 7)), bd = Number(tr.to.slice(8, 10));
  if (a === b) return t('{0}月{1}日 – {2}日', a, ad, bd);
  return t('{0}月{1}日 – {2}月{3}日', a, ad, b, bd);
}

/**
 * 渲染消费趋势卡。
 *
 * ⚠️ 数据每次现算（anTrend），**不缓存任何汇总**——
 *    记一笔之后切回统计页，趋势立刻跟着变。
 * ⚠️ 只重画这一张卡的内部，**不重建整页**。
 */
function renderTrend(scope) {
  const card = $('#anaTrendCard');
  if (!card) return;
  card.hidden = false;

  // 全部流水（跨月）—— 趋势自己按区间过滤，所以这里不能只取当月
  const all = Store.byScope(scope, null);
  const tr = anTrend({
    records: all,
    kind: App.trendKind,
    refDate: ymd(new Date())
  });

  // 按钮态
  $$('#trendSeg .trendbar__btn').forEach(b => {
    const on = b.dataset.tk === App.trendKind;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  $$('#trendSide .seg__btn').forEach(b => {
    const on = b.dataset.ts === App.trendSide;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-pressed', String(on));
  });

  // 区间说明
  const rg = $('#trendRange');
  const rl = trendRangeLabel(tr);
  rg.textContent = rl;
  rg.hidden = !rl;

  // 图：支出/收入两种配色靠 CSS class 切换，SVG 内零颜色
  const income = App.trendSide === 'income';
  $('#trendWrap').innerHTML =
    `<div class="trend${income ? ' trend--in' : ''}">`
    + trendChart(tr.points, { side: App.trendSide }) + '</div>';

  // 合计：两侧都给，用户切到哪边都能立刻看到区间总额
  const daily = tr.days > 0 ? tr.totalExpense / tr.days : 0;
  $('#trendSums').innerHTML = `
    <span>${t('区间总支出')}<b>${money(tr.totalExpense)}</b></span>
    <span>${t('区间总收入')}<b>${money(tr.totalIncome)}</b></span>
    ${tr.points.length > 1 && tr.totalExpense > 0
      ? `<span>${t('日均支出')}<b>${money(daily)}</b></span>` : ''}
  `;
}

/** 趋势卡的事件：只改 App.trendKind / App.trendSide，不碰数据 */
function bindTrendEvents() {
  $('#trendSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-tk]');
    if (!b || b.dataset.tk === App.trendKind) return;
    App.trendKind = b.dataset.tk;
    // 只重画这一张卡，不重建整页
    renderTrend(App.scope);
  });
  $('#trendSide').addEventListener('click', e => {
    const b = e.target.closest('[data-ts]');
    if (!b || b.dataset.ts === App.trendSide) return;
    App.trendSide = b.dataset.ts;
    renderTrend(App.scope);
  });
}

/* ---------- 搜索 / 筛选 ---------- */

/** 名称解析器：让 srFilter 能搜「用户看得见的文本」而不是内部 id */
function searchCtx() {
  return {
    catName: (type, id) => (catInfo(type, id) || {}).name || '',
    projectName: id => {
      const p = Store.project(id);
      return p ? p.name : '';
    }
  };
}

/** 筛选态提示条：命中条数 + 条件数徽标 + 清除按钮 */
function renderSearchMeta(shown) {
  const chipN = App.filter === 'all' ? 0 : 1;
  const all = srCount(App.search) + chipN;

  const badge = $('#filterBadge');
  badge.textContent = all;
  badge.hidden = all === 0;

  const countEl = $('#searchCount');
  if (all > 0) {
    countEl.textContent = t('找到 {0} 笔流水', shown.length);
    countEl.hidden = false;
  } else {
    countEl.hidden = true;
  }

  $('#btnClearFilter').hidden = all === 0;
  $('#searchScope').textContent = t('仅搜索 {0}', monthLabel(App.homeMonth));

  // ---- 排序状态：独立显示，绝不复用筛选的徽标 ----
  // 排序不是「筛选」：它不减少条数，只改变摆放。
  // 混在一个徽标里会让用户以为「排序也在筛掉东西」。
  const isDefault = App.sort === 'date_desc';
  const sortBadge = $('#sortBadge');
  sortBadge.textContent = '1';
  sortBadge.hidden = isDefault;              // 默认排序不算「生效中的条件」
  $('#sortNow').textContent = isDefault ? '' : t('排序：{0}', srSortLabel(App.sort));
  $('#sortNow').hidden = isDefault;
  $('#btnClearSort').hidden = isDefault;
}

/** 备份时间戳 → 当前语言的日期时间。
 *
 *  ⚠️ 绝不用 `dt.toLocaleString()` 直接显示：它跟随**浏览器语言**而不是 App 语言，
 *    切到英文后时间还是中文格式 —— 这正是本项目踩过的「半中半英」。
 *    这里显式传 locale。
 *  ⚠️ 解析失败就**原样显示原值**，绝不吞掉、也绝不拿当前时间顶替 ——
 *    拿当前时间伪造「备份创建时间」是最恶劣的一种撒谎。
 */
function fmtDateTime(v) {
  if (v === null || v === undefined || v === '') return '—';
  const dt = new Date(v);
  if (isNaN(dt.getTime())) return String(v);       // 非法值原样透传
  const loc = { zh: 'zh-CN', tw: 'zh-TW', en: 'en-US' }[I18N.get()] || 'zh-CN';
  try {
    return dt.toLocaleString(loc, {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit'
    });
  } catch (e) {
    return dt.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/** 金额档的显示名 */
/** 排序 id → 当前语言的显示名（唯一入口，避免各处硬编码） */
function srSortLabel(id) {
  const M = {
    date_desc: () => t('最新在前'),
    date_asc: () => t('最旧在前'),
    amount_desc: () => t('金额最高'),
    amount_asc: () => t('金额最低')
  };
  return (M[id] || M.date_desc)();
}

function srAmountLabel(id) {
  const M = {
    any: () => t('不限'),
    lt50: () => t('0 - 50'),
    '50to200': () => t('50 - 200'),
    gt200: () => t('200 以上')
  };
  return (M[id] || M.any)();
}

/** 打开筛选 sheet 前把当前条件渲染进去 */
function renderFilterSheet() {
  $$('#fltType .seg__btn').forEach(b =>
    b.classList.toggle('is-active', b.dataset.ft === App.filter));
  $$('#filterChips .chip').forEach(c =>
    c.classList.toggle('is-active', c.dataset.filter === App.filter));

  // 分类：支出 + 收入分组列出
  const mkCat = (type, label) => {
    const list = (CATS[type] || []).map(c => {
      const on = App.search.cats.indexOf(c.id) >= 0;
      return '<button class="chip ' + (on ? 'is-active' : '')
           + '" data-fcat="' + c.id + '">' + c.icon + ' ' + t(c.name) + '</button>';
    }).join('');
    return '<div class="fltgroup"><span class="fltgroup__label">' + label
         + '</span><div class="chips chips--wrap">' + list + '</div></div>';
  };
  $('#fltCats').innerHTML = mkCat('expense', t('支出')) + mkCat('income', t('收入'));

  // 项目（单选）
  $('#fltProjects').innerHTML =
    '<button class="optrow ' + (App.search.project === '' ? 'is-active' : '')
    + '" data-fprj=""><span class="optrow__ico">🗂</span>'
    + '<span class="optrow__name">' + t('全部项目') + '</span></button>'
    + Store.projects.map(p =>
        '<button class="optrow ' + (App.search.project === p.id ? 'is-active' : '')
        + '" data-fprj="' + escHtml(p.id) + '">'
        + '<span class="optrow__ico" style="background:' + escHtml(p.color) + '1a">'
        + escHtml(p.icon) + '</span>'
        + '<span class="optrow__name">' + escHtml(p.name)
        + '<span class="optrow__hint" style="display:block">'
        + (p.includeInTotal ? t('计入总账户') : t('不计入总账户'))
        + '</span></span></button>').join('');

  // 排序（四选一，单选）—— 标签走 srSortLabel，全站唯一入口
  $('#fltSort').innerHTML = SEARCH_SORTS.map(id =>
    '<button class="chip ' + (App.sort === id ? 'is-active' : '')
    + '" data-fsort="' + id + '" aria-pressed="' + (App.sort === id) + '">'
    + srSortLabel(id) + '</button>').join('');

  // 金额（单选）
  $('#fltAmount').innerHTML = SEARCH_AMOUNT_RANGES.map(r =>
    '<button class="chip ' + (App.search.amount === r.id ? 'is-active' : '')
    + '" data-famt="' + r.id + '">' + srAmountLabel(r.id) + '</button>').join('');
}

/** 清空全部筛选条件（chips + 搜索词 + sheet 里的选择） */
/** 只清「筛选与搜索」，**绝不碰 App.sort**。
 *  排序与筛选是两件事，「清除筛选」不该顺手把用户的排序也倒回去。*/
function clearAllFilters() {
  App.search = srClear(App.search);
  App.filter = 'all';
  $('#qInput').value = '';
  $$('#filterChips .chip').forEach(c =>
    c.classList.toggle('is-active', c.dataset.filter === 'all'));
  renderFilterSheet();
  renderHome();
}

/** 绑定搜索 / 筛选的全部事件（只写 App.search，绝不碰 Store） */
function bindSearchEvents() {
  const q = $('#qInput');
  // ⚠️ 输入时绝不落盘 —— 搜索词是**浏览状态**不是数据。
  // 用 rAF 合并同一帧内的多次 input，避免每敲一个字就重排整个列表。
  let raf = 0;
  const RA = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 0); };
  q.addEventListener('input', () => {
    if (raf) return;
    raf = RA(() => {
      raf = 0;
      App.search.q = q.value;
      renderHome();
    });
  });

  $('#btnFilter').addEventListener('click', () => {
    renderFilterSheet();
    openSheet('sheetFilter');
  });
  $('#btnClearFilter').addEventListener('click', clearAllFilters);
  $('#fltClear').addEventListener('click', clearAllFilters);

  // 空态里的「清除筛选」是第二个入口
  $('#pageHome').addEventListener('click', e => {
    if (e.target.closest('#btnEmptyClear')) clearAllFilters();
  });

  // 排序（单选）—— 只改 App.sort
  $('#fltSort').addEventListener('click', e => {
    const b = e.target.closest('[data-fsort]'); if (!b) return;
    App.sort = b.dataset.fsort;
    renderFilterSheet(); renderHome();
  });

  // 排序入口：复用筛选 sheet，但**按钮独立**（可以只看排序不改筛选）
  $('#btnSort').addEventListener('click', () => {
    renderFilterSheet();
    openSheet('sheetFilter');
  });

  // 清除排序：只复位排序，关键词与筛选原样保留
  $('#btnClearSort').addEventListener('click', () => {
    App.sort = 'date_desc';
    renderFilterSheet(); renderHome();
  });

  $('#fltType').addEventListener('click', e => {
    const b = e.target.closest('.seg__btn'); if (!b) return;
    // 与工具栏 chips 共用 App.filter —— 一处状态，两处 UI
    App.filter = b.dataset.ft;
    renderFilterSheet(); renderHome();
  });
  // 分类多选：再点一次取消
  $('#fltCats').addEventListener('click', e => {
    const b = e.target.closest('[data-fcat]'); if (!b) return;
    const id = b.dataset.fcat;
    const i = App.search.cats.indexOf(id);
    if (i >= 0) App.search.cats.splice(i, 1); else App.search.cats.push(id);
    renderFilterSheet(); renderHome();
  });
  $('#fltProjects').addEventListener('click', e => {
    const b = e.target.closest('[data-fprj]'); if (!b) return;
    App.search.project = b.dataset.fprj;
    renderFilterSheet(); renderHome();
  });
  $('#fltAmount').addEventListener('click', e => {
    const b = e.target.closest('[data-famt]'); if (!b) return;
    App.search.amount = b.dataset.famt;
    renderFilterSheet(); renderHome();
  });
}

/* ---------- Toast ---------- */
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-show'), 1700);
}

/* ---------- 弹层 ---------- */
function openSheet(id) { $('#' + id).hidden = false; }
function closeSheet(id) { $('#' + id).hidden = true; }
$$('.sheet').forEach(s => s.addEventListener('click', e => {
  if (e.target.hasAttribute('data-close')) s.hidden = true;
}));

/* =========================================================
   作用域切换条
   ========================================================= */
function renderScopeBar() {
  const box = $('#scopeChips');
  const totalChip = `
    <button class="scopechip scopechip--total ${App.scope === 'total' ? 'is-active' : ''}" data-scope="total">
      📊 ${t('总账户')}
    </button>
    <span class="scopebar__sep"></span>`;

  const allChip = `
    <button class="scopechip ${App.scope === 'all' ? 'is-active' : ''}" data-scope="all">
      🗂 ${t('全部项目')}
    </button>`;

  const chips = Store.projects.map(p => `
    <button class="scopechip ${App.scope === p.id ? 'is-active' : ''}" data-scope="${escHtml(p.id)}">
      <span class="scopechip__dot" style="background:${escHtml(p.color)}"></span>${escHtml(p.icon)} ${escHtml(p.name)}
      ${p.includeInTotal ? '' : `<span class="scopechip__off">${t('不入总账')}</span>`}
    </button>`).join('');

  box.innerHTML = totalChip + chips + allChip;

  // 选中项滚入可视区
  const act = box.querySelector('.is-active');
  if (act) act.scrollIntoView({ block: 'nearest', inline: 'center' });
}

/* =========================================================
   页面切换
   ========================================================= */
/* ============================================================
   统一返回导航（Phase 3）
   ------------------------------------------------------------
   · 单一入口 handleBack(source)：系统返回键与顶栏返回按钮共用。
   · 四级优先级：关最上层弹窗 → 内部子页(当前项目无可返回子页) → 页面历史 → 根页面。
   · 历史栈只记录有效页面、不重复压入当前页、上限 20、避免 A→B→A→B 循环。
   · go(page, {fromBack:true}) 表示"由返回触发"，不再压栈（避免回退时反向增长）。
   · 本模块零 localStorage、零新依赖；监听 App 插件只在存在时注册一次。
   ============================================================ */
const BACK_VALID_PAGES = ['home','add','stats','proj','total','budget','savings','wallet','wallet2','ai','settings'];
const BACK_STACK_MAX = 20;
let _backStack = [];
let _editSnapshot = null;          // 进入编辑态时的表单快照，用于脏检测
let _backListenerRegistered = false;
let _backInFlight = false;         // 异步返回去重：同一时刻只处理一次

function backValidPage(p) { return BACK_VALID_PAGES.indexOf(p) >= 0; }

/** go() 压栈：把"离开的页面"(from)压入返回栈，作为将来返回的目标 */
function backPushHistory(from, to) {
  if (!backValidPage(from)) return;
  if (from === to) return;                        // 不重复压入当前页
  const top = _backStack[_backStack.length - 1];
  if (top === from) return;                       // 栈顶已是该页，不重复
  // 避免 A→B→A→B 循环：目标页已在栈中且紧邻栈顶时，收缩而非增长
  const idx = _backStack.lastIndexOf(to);
  if (idx >= 0) { _backStack.length = idx + 1; return; }
  _backStack.push(from);
  if (_backStack.length > BACK_STACK_MAX) _backStack.shift();
}

/** 进入编辑态时记录快照；保存/取消后由 clearEditSnapshot 清掉 */
function markEditSnapshot() {
  _editSnapshot = App.editId ? JSON.stringify(App.form) : null;
}
function clearEditSnapshot() { _editSnapshot = null; }
function isFormDirty() {
  if (!App.editId || _editSnapshot === null) return false;
  try { return JSON.stringify(App.form) !== _editSnapshot; } catch (e) { return false; }
}

/**
 * 统一返回入口。返回 true=本次已消费（调用方应结束流程）；false=未处理。
 * @param {string} source 'system'（系统返回键）| 'ui'（顶栏按钮）| 'test'
 */
async function handleBack(source) {
  if (_backInFlight) return true;                 // 连续快速触发：只处理一次
  _backInFlight = true;
  try {
    // 0) Wallet PIN 层在最上：返回 = 取消（锁定时绝不因返回而露出金额）
    const wlkLayer = document.getElementById('walletLock');
    if (wlkLayer && !wlkLayer.hidden) {
      const mode = _pinFlow && _pinFlow.mode;
      closeWalletLock();
      if ((mode === 'unlock' || mode === 'setup') && App.page !== 'home') go('home', { fromBack: true });
      return true;
    }
    // 0.5) 堆叠导航展开时：返回先收起，不跳页、不卡死
    if (navStackOpen()) { closeNavStack(); return true; }
    // 1) 最上层弹窗（现有机制是"先关后开"无嵌套栈，故取当前唯一可见 sheet）
    const openSheetEl = Array.prototype.slice.call(document.querySelectorAll('.sheet'))
      .filter(el => !el.hidden).pop();
    if (openSheetEl) {
      closeSheet(openSheetEl.id);
      return true;                                 // 处理成功即结束，不再触发页面返回
    }
    // 2) 内部子页：AI 4 panel 是平级 tab、设置无子页 ⇒ 当前无可返回子页，明确跳过
    //    （不伪造层级；若未来新增二级页，在此加分支）
    // 3) 页面历史回退一层
    if (_backStack.length >= 1) {
      const target = _backStack.pop();
      if (backValidPage(target) && target !== App.page) {
        // 未保存表单：优先保护（复用原生 confirm，不自造弹窗系统）
        if (isFormDirty() && !confirm(t('表单有未保存的修改，确定离开吗？'))) {
          _backStack.push(target);                 // 取消离开：恢复栈，保留输入
          return true;
        }
        if (App.editId) { App.editId = null; clearEditSnapshot(); }
        go(target, { fromBack: true });
        return true;
      }
    }
    // 4) 根页面：没有历史就不回退、不退空白；退出交给系统 App 插件默认行为
    return false;
  } finally {
    _backInFlight = false;
  }
}

/** 原生返回监听：只注册一次；App 插件不存在（桌面浏览器）时静默跳过 */
function registerBackButtonListener() {
  if (_backListenerRegistered) return;
  const AppPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (!AppPlugin || typeof AppPlugin.addListener !== 'function') return;   // 桌面：不注册
  try {
    AppPlugin.addListener('backButton', () => { handleBack('system'); });
    _backListenerRegistered = true;
  } catch (e) { /* 原生插件异常：不阻断 App 启动 */ }
}

function go(page, opts) {
  if (!backValidPage(page)) return;                            // 无效页面拒绝切换与入栈
  const fromBack = !!(opts && opts.fromBack);
  if (!fromBack && page !== App.page) backPushHistory(App.page, page); // 压入离开页（回退不压）
  closeNavStack();                       // 任何页面切换都收起堆叠
  updateNavMoreState(page);              // 「更多」是否承载当前页
  /* Wallet PIN 守卫：未解锁时不切页渲染，改用全屏 PIN 层遮挡（防闪现金额） */
  if (walletGuardBlocks(page)) return;
  App.page = page;
  $$('.page').forEach(p => p.classList.remove('is-active'));
  $('#page' + page[0].toUpperCase() + page.slice(1)).classList.add('is-active');
  $$('.tab').forEach(t => t.classList.toggle('is-active', t.dataset.go === page));

  const titles = {
    home:    scopeInfo().name,
    add:     App.editId ? t('编辑记录') : t('记一笔'),
    stats:   scopeInfo().name,
    proj:    t('我的项目'),
    total:   t('总账户'),
    budget:  t('预算'),
    savings: t('存钱计划'),
    ai:      t('AI 助手'),
    settings: t('设置'),
    wallet:  t('我的账户'),
    wallet2: t('我的钱包')
  };
  $('#topTitle').textContent = titles[page];
  // 预算页从项目页进入，所以返回键可用
  $('#btnMenu').disabled = page === 'home' || page === 'proj' || page === 'total';

  // 作用域条只在流水/统计页显示
  $('#scopeBar').style.display = (page === 'home' || page === 'stats') ? '' : 'none';

  if (page === 'home') renderHome();
  if (page === 'stats') renderStats();
  if (page === 'add') renderAdd();
  if (page === 'proj') renderProj();
  if (page === 'total') renderTotal();
  if (page === 'budget') renderBudget();
  if (page === 'savings') renderSavings();
  if (page === 'ai') renderAi();
  if (page === 'wallet') renderWallet();
  if (page === 'wallet2') renderWallet2();
  // 设置页（2026-10-16 起为独立页面）：进入时重建控件并回到顶部
  if (page === 'settings') { renderSettings(); const ps = $('#pageSettings'); if (ps) ps.scrollTop = 0; }

  // 悬浮 AI 宠物：通知当前页面（决定显隐，与授权解耦）
  if (window.AiPet) AiPet.onPage(page);
}

/* =========================================================
   首页预算状态卡（只读组件）
   ------------------------------------------------------------
   ⚠️ 严格只读：只调Budget.getUsage() 与 budgetAdvice()，
      **不写 localStorage、不改预算、不改流水**。
      每日建议复用预算页同一个 budgetAdvice()，绝不复制第二套算法。
   ========================================================= */
function renderHomeBudget() {
  const el = $('#hBudgetCard');
  if (!el) return;
  const u = Budget.getUsage('week');            // 固定看本周
  u.hasRatio = u.ratio !== null;
  const adv = budgetAdvice(u);                  // ← 与预算页同一个函数

  el.className = 'hcard is-' + u.status;
  $('#hBudgetIco').textContent =
    u.status === 'normal' ? '✓' : u.status === 'unset' ? '◔' : '!';
  $('#hBudgetTitle').textContent = t('本周预算');

  const sub = $('#hBudgetSub');
  if (!u.hasRatio) {
    sub.textContent = t('尚未设置预算 · 去设置 ›');
  } else if (u.status === 'over') {
    sub.textContent = t('已超预算 ') + money(Math.abs(u.remaining));
  } else {
    // 还有余额时把「今日建议」也带出来，这才是用户每天真正要看的数
    sub.textContent = u.status === 'near'
      ? t('即将用尽 · 剩余 ') + money(u.remaining)
      : t('还可消费 ') + money(u.remaining)
        + (adv.daily !== null ? t(' · 今日 ≤ ') + money(adv.daily) : '');
  }
}

/* =========================================================
   上周期复盘弹窗
   ------------------------------------------------------------
   触发：**只在启动时检查一次** getReminder()，无定时器、无后台任务。
   是否已提醒由 Budget 自己管（lastReminderPeriod），
   本模块不自己判断「该不该提醒」。
   ========================================================= */
let pendingReview = null;     // 当前待展示的 reminder，null 表示无

/** 启动时调用一次：若有未确认的复盘就弹出 */
function checkReviewOnLaunch() {
  const r = Budget.getReminder('week');
  if (!r) { pendingReview = null; return false; }
  pendingReview = r;
  openReviewSheet(r);
  return true;
}

function openReviewSheet(r) {
  const name = budgetPeriodName(r.type);
  // 周预算的标题是「上周消费复盘」；月/年目前只接入周，故也用「上周」。
  // 判定用正则而不是 indexOf('W') —— '2026-W40'.indexOf('W') 是 7 不是 4，
  // 写死索引会永远走错分支。
  // ⚠️ 正则里必须写单反斜杠 \d；写 \\d 是在匹配「反斜杠字符+d」，永远不成立。
  $('#rvTitle').textContent = /^\d{4}-W\d{2}$/.test(r.period)
    ? t('上周消费复盘') : t('上期消费复盘');
  $('#rvBudgetKey').textContent = t('预算（') + r.period + ')';
  $('#rvBudget').textContent = money(r.budget);
  $('#rvSpent').textContent  = money(r.spent);
  $('#rvOver').textContent   = money(r.over);

  const top = $('#rvTop');
  if (r.topCat) {
    const info = catInfo('expense', r.topCat.catId);
    top.hidden = false;
    $('#rvTopIco').textContent  = info.icon;
    $('#rvTopName').textContent = t(info.name);
    $('#rvTopVal').textContent  = '+' + money(r.topCat.over);
  } else {
    top.hidden = true;
  }
  openSheet('sheetReview');
}

/** 「知道了」：交给 Budget 记状态，本模块不碰 localStorage */
function ackReview() {
  // 写盘失败也照样关掉弹窗，但要告诉用户 —— 否则下次打开还会再弹一次复盘
  if (pendingReview && !Budget.ackReminder(pendingReview.type, pendingReview.period)) {
    toast(t('保存失败，数据未写入'));
  }
  pendingReview = null;
  closeSheet('sheetReview');
  renderBudget();          // 预算页的复盘卡同步消失
  renderHomeBudget();      // 首页卡同步
}

/** 「查看上周账单」：跳流水页并定位到上一周期所在月份 */
function gotoPrevBills() {
  if (!pendingReview) return;
  const type = pendingReview.type;
  const id   = pendingReview.period;
  // 流水页目前只支持按月筛选（App.homeMonth），因此定位到该周期所在月份。
  // ⚠️ 不为此需求重写流水筛选系统。
  const m = type === 'week'
    ? Budget.getPeriod('week', dateOfPeriodId(type, id)).start.slice(0, 7)
    : id;
  // 看过即不再提醒（写盘失败会再提醒一次，所以要提示）
  if (!Budget.ackReminder(type, id)) toast(t('保存失败，数据未写入'));
  pendingReview = null;
  closeSheet('sheetReview');
  App.homeMonth = m;
  App.scope = 'total';
  renderScopeBar();
  go('home');
}

/** 由周期 id 取出该周期的起始日期（复用 Budget 内部的反解能力） */
function dateOfPeriodId(type, id) {
  const p = Budget.getPeriod(type);
  // Budget.getPeriod 只认「今天」，历史周期用 _periodById 反解。
  // 它是内部方法，但这里的用法是纯查询；为避免依赖下划线方法，
  // 退而用 getSpending 的回显：传入 periodId 看它算出的 start。
  const sp = Budget.getSpending(type, id);
  return parseYmd(sp.start);
}

/* =========================================================
   页面 1：流水列表
   ========================================================= */
function renderHome() {
  renderHomeBudget();
  // 每日名言跑马灯：幂等（同日同句不重排），放在最前面保证跨天/返回首页都能刷新
  if (window.Quote && typeof window.Quote.mount === 'function') {
    try { window.Quote.mount(); } catch (e) { /* 装饰性功能，绝不影响记账 */ }
  }
  const month = App.homeMonth;
  const info = scopeInfo();
  const isTotal = App.scope === 'total';
  const isAll = App.scope === 'all';

  $('#monthLabel').textContent = monthLabel(month);
  $('#summaryMonth').textContent = t('{0}末总账结余', monthLabel(month));
  $('#summaryCard').classList.toggle('summary--project', !isTotal);

  const recs = Store.byScope(App.scope, month);
  const { expense, income, count } = Store.sum(recs);

  $('#summaryBalance').textContent = moneySigned(ledgerMonthBalance(month).balance);
  $('#summaryMonthNet').textContent = moneySigned(income - expense);
  $('#sumExpense').textContent = money(expense);
  $('#sumIncome').textContent = money(income);

  // 口径说明
  const noteEl = $('#summaryNote');
  if (isTotal) {
    const off = Store.projects.filter(p => !p.includeInTotal);
    const excluded = recs.filter(r => r.excludeFromTotal).length;
    // 不要叫 t —— 同函数下面的模板里要用全局 t() 做 i18n，
    // 局部同名会把它遮蔽（症状是 "t is not a function"）。
    let note = '';
    if (off.length) note += t('{0} 个项目未计入总账（{1}）',
                            off.length, off.map(p => p.name).join('、'));
    if (excluded) note += (note ? '；' : '') + t('本月 {0} 笔单独排除', excluded);
    if (!note) note = t('已汇总所有项目的账目');
    noteEl.textContent = note;
    noteEl.hidden = false;
  } else if (isAll) {
    noteEl.textContent = t('汇总全部 {0} 个项目，共 {1} 笔', Store.projects.length, count);
    noteEl.hidden = false;
  } else {
    const p = info.project;
    noteEl.textContent = p && !p.includeInTotal
      ? t('该项目未计入总账户，仅在此独立统计')
      : t('该项目已开启计入总账户');
    noteEl.hidden = false;
  }

  // ---- 搜索 + 筛选 ----
  // chips（全部/支出/收入）与筛选 sheet 都管「收支」，但存在两个地方：
  //   App.filter   —— 工具栏 chips，既有逻辑
  //   App.search.type —— 筛选 sheet 里的 seg
  // ⚠️ 合并时**不能**无条件 `{ type: App.filter }` ——
  // chips 处于「全部」时会把 sheet 里选的 income 覆盖成 all，
  // 表现为「在 sheet 里选了收入，结果还是全部」（踩过）。
  // 正确做法：chips 是 all 时**保留** sheet 的选择。
  // 收支的**单一事实来源**是 App.filter：工具栏 chips 与筛选 sheet 的 seg
  // 都改它。之前 sheet 另存 App.search.type，两处状态会打架 ——
  // chips 在「全部」时会把 sheet 的选择覆盖掉（实测「选了收入还是全部」）。
  // 现在只留一处，从根上不可能打架。
  const f = Object.assign({}, App.search, { type: App.filter });
  // ⚠️ 管线严格分层：**先筛后排**。
  //   srFilter 只回答「哪些命中」，srSort 只回答「按什么顺序摆」。
  //   绝不能把排序塞进 srFilter —— 那样筛选结果就不再保持入参顺序，
  //   而且一个函数背两个职责，之后任何一方改动都会互相踩。
  const shown = srSort(srFilter(recs, f, searchCtx()), App.sort);
  renderSearchMeta(shown);

  // 空态有两种：「这个月没记录」与「筛完没结果」，提示语不同
  const emptyEl = $('#homeEmpty');
  const filtering = srCount(App.search) > 0 || App.filter !== 'all';
  if (filtering) {
    emptyEl.innerHTML = `
      <div class="empty__icon">🔍</div>
      <p class="empty__text" data-i18n="没有找到匹配的流水">没有找到匹配的流水</p>
      <p class="empty__hint" data-i18n="试试：换一个关键词 · 清除筛选 · 更换月份">试试：换一个关键词 · 清除筛选 · 更换月份</p>
      <button class="btn-mini" id="btnEmptyClear" data-i18n="清除筛选">清除筛选</button>`;
  } else {
    emptyEl.innerHTML = `
      <div class="empty__icon">🧾</div>
      <p class="empty__text" data-i18n="这个月还没有记录">这个月还没有记录</p>
      <p class="empty__hint" data-i18n="点下方「记一笔」开始">点下方「记一笔」开始</p>`;
  }
  emptyEl.hidden = shown.length > 0;

  // 金额排序时**不能保留日期分组的小计** —— 一天被拆成几段后，
  // 「今天支出 ¥120」会变成误导。改为扁平列表，每行自带日期标签。
  const grouped = App.sort !== 'amount_desc' && App.sort !== 'amount_asc';

  // 抽出行渲染，避免两种模式各写一份（重复的模板迟早会走样）
  const rowHtml = r => {
    // 资金流水（transfer / repay）：独立图标、文案与金额样式，
    // **绝不套用分类表、绝不算进收支部**（见 store.sum / search.srSummary）。
    const fm = wFlowMeta(r);
    const c = fm || catInfo(r.type, r.catId);
    const p = Store.project(r.projectId);
    const showProj = isTotal || isAll;                 // 单项目视图下不必重复显示
    const exclTag = !fm && (isTotal || isAll) && r.excludeFromTotal
      ? '<span class="tag tag--excl">' + t('未入总账') + '</span>' : '';
    // ⚠️ 项目名/图标/色值属于用户数据（也可能来自 AI 草稿或备份导入），必须转义；
    //    p.color 还会拼进 style 属性，不转义可注入 onmouseover 之类的事件属性。
    const projTag = showProj && p
      ? '<span class="tag tag--proj">' + escHtml(p.icon) + ' ' + escHtml(p.name) + '</span>' : '';
    const typeTag = showProj ? '' : '<span class="tag">' + (r.type === 'income' ? t('收入') : t('支出')) + '</span>';
    // 资金流水：带上「转出 → 转入」的账户名，一眼看出钱从哪来到哪去
    const flowTag = fm ? '<span class="tag tag--flow">' + wFlowAccText(r) + '</span>' : '';
    // Wallet 2.0：绑定了钱包就显示钱包名；没绑定且用户已建钱包则显示「未指定钱包」，
    // 让用户看得懂「为什么钱包余额变了 / 没变」。旧数据无 walletId → 一律「未指定」。
    const walTag = (!fm && typeof Store.wallet === 'function' && Store.wallets.length)
      ? '<span class="tag tag--wallet">' + escHtml(
          r.walletId ? ((Store.wallet(r.walletId) || {}).name || t('钱包')) : t('未指定钱包')
        ) + '</span>'
      : '';
    const dateTag = grouped ? '' : '<span class="tag">' + dayLabel(r.date) + '</span>';
    return '<div class="row" data-id="' + escHtml(r.id) + '">'
      + '<div class="row__ico" style="background:' + (fm ? fm.color : escHtml(c.color) + '1a') + '">'
      + (fm ? fm.icon : escHtml(c.icon)) + '</div>'
      + '<div class="row__body">'
      + '<div class="row__name">' + (fm ? fm.name : t(c.name)) + dateTag + typeTag + projTag + exclTag + flowTag + walTag + '</div>'
      // 备注是用户原文（也可能是 AI 生成的草稿），只当文本显示，绝不当 HTML 解析
      + '<div class="row__note">' + (r.note ? escHtml(r.note) : t('无备注')) + '</div>'
      + '</div>'
      + '<div class="row__amount row__amount--' + (fm ? 'flow' : (r.type === 'income' ? 'in' : 'out')) + '">'
      + (fm ? money(r.amount) : signedMoney(r)) + '</div>'
      + '</div>';
  };

  if (!grouped) {
    // 扁平：保持排序后的**全局原序**，不再按日期重排
    $('#billList').innerHTML = shown.map(rowHtml).join('');
    return;
  }

  const map = new Map();
  shown.forEach(r => {
    if (!map.has(r.date)) map.set(r.date, []);
    map.get(r.date).push(r);
  });

  const groups = [...map.entries()];
  if (App.sort === 'date_asc') groups.reverse();

  $('#billList').innerHTML = groups.map(([date, items]) => {
    const dIn = items.filter(r => r.type === 'income').reduce((s, r) => s + r.amount, 0);
    const dOut = items.filter(r => r.type === 'expense').reduce((s, r) => s + r.amount, 0);
    const head = `<div class="daygroup__head">
      <span class="daygroup__day">${dayLabel(date)}</span>
      <span class="daygroup__sum">
        ${dOut ? `<span>${t('支出')} ${money(dOut)}</span>` : ''}
        ${dIn ? `<span>${t('收入')} ${money(dIn)}</span>` : ''}
      </span></div>`;

    const rows = items.map(rowHtml).join('');

    return `<section class="daygroup">${head}${rows}</section>`;
  }).join('');
}

/* =========================================================
   页面 2：记一笔
   ========================================================= */
function renderAdd() {
  const f = App.form;

  $$('#typeSeg .seg__btn').forEach(b => b.classList.toggle('is-active', b.dataset.type === f.type));

  // 金额
  let txt;
  if (f.amountStr === '') txt = '0.00';
  else if (!f.amountStr.includes('.')) txt = f.amountStr + '.00';
  else {
    const [ip, dp] = f.amountStr.split('.');
    txt = ip + '.' + dp.padEnd(2, '0');
  }
  $('#amountText').textContent = txt;
  const isIn = f.type === 'income';
  $('#amountSign').textContent = isIn ? '+' : '−';
  $('#amountSign').style.color = isIn ? 'var(--in)' : 'var(--out)';
  $('#amountText').classList.toggle('amount__text--in', isIn);

  // 日期
  $('#datePick').value = f.date;
  $$('#dateChips .datechip').forEach(c =>
    c.classList.toggle('is-active', ymd(new Date(Date.now() - Number(c.dataset.day) * 86400000)) === f.date));

  // 归属项目
  const p = Store.project(f.projectId) || Store.project('daily');
  $('#ownerIco').textContent = p.icon;
  $('#ownerIco').style.background = p.color + '1a';
  $('#ownerName').textContent = p.name;
  const badge = $('#ownerBadge');
  badge.textContent = p.includeInTotal ? t('计入总账') : t('不入总账');
  badge.classList.toggle('ownercard__badge--off', !p.includeInTotal);

  // 支付账户（钱包）：建过账户才显示这一行。
  // ⚠️ 不选 = 未关联 —— 旧记录本来就没有 accountId，绝不擅自给它们指定账户。
  const accCard = $('#accCard');
  if (accCard) {
    if (Store.accounts.length) {
      accCard.hidden = false;
      const a = f.accountId ? Store.account(f.accountId) : null;
      $('#accIco').textContent = a ? wAccIco(a) : '👛';
      $('#accIco').style.background = a
        ? 'rgb(var(--theme-accent-tint) / .10)'
        : 'rgb(var(--theme-ink-tint) / calc(.06 * var(--theme-ink-k)))';
      $('#accName').textContent = a
        ? a.name + (a.archived ? '（' + t('已停用') + '）' : '')
        : t('未关联账户');
    } else {
      accCard.hidden = true;
    }
  }

  // 单笔排除开关：项目本身不入总账时无意义，隐藏
  const exclRow = $('#exclRow');
  if (!p.includeInTotal) {
    exclRow.hidden = true;
  } else {
    exclRow.hidden = false;
    f.excludeFromTotal = f.excludeFromTotal && p.includeInTotal;
    $('#exclSwitch').classList.toggle('is-on', f.excludeFromTotal);
    $('#exclSwitch').setAttribute('aria-checked', String(f.excludeFromTotal));
    $('#exclHint').textContent = f.excludeFromTotal
      ? `这一笔会记在「${p.name}」，但不进总账户汇总`
      : `会同步进「${p.name}」和总账户`;
  }

  // 分类
  const cats = CATS[f.type];
  if (!cats.some(c => c.id === f.catId)) f.catId = cats[0].id;
  $('#catGrid').innerHTML = cats.map(c => `
    <button class="cat ${c.id === f.catId ? 'is-active' : ''}" data-cat="${c.id}">
      <span class="cat__ico" style="background:${c.color}1a">${c.icon}</span>
      <span class="cat__name">${t(c.name)}</span>
    </button>`).join('');

  $('#btnSave').disabled = !(Number(f.amountStr) > 0);
  $('#btnDelete').hidden = !App.editId;

  const noteEl = $('#noteInput');
  if (document.activeElement !== noteEl && noteEl.value !== f.note) noteEl.value = f.note;

  // Wallet 2.0：扣款 / 入账项目卡（独立于旧 Account 卡）
  if (typeof renderW2OnAddForm === 'function') renderW2OnAddForm();
}

/* 键盘 */
function padInput(key) {
  const f = App.form;
  if (key === 'del') f.amountStr = f.amountStr.slice(0, -1);
  else if (key === '.') {
    if (f.amountStr.includes('.')) return;
    f.amountStr = (f.amountStr === '' ? '0' : f.amountStr) + '.';
  } else {
    const dot = f.amountStr.indexOf('.');
    if (dot >= 0 && f.amountStr.length - dot > 2) return;
    if (dot < 0 && f.amountStr.replace('.', '').length >= 7) return;
    f.amountStr = (f.amountStr === '0') ? key : f.amountStr + key;
  }
  renderAdd();
}

function saveRecord() {
  const f = App.form;
  const amount = Math.round(Number(f.amountStr) * 100) / 100;
  if (!(amount > 0)) { toast(t('请输入金额')); return; }

  const payload = {
    type: f.type, catId: f.catId, amount, date: f.date, note: f.note.trim(),
    projectId: f.projectId, excludeFromTotal: f.excludeFromTotal
  };
  // 钱包：只在真的选了账户时才带 accountId。
  // 不带 = 与改造前的记录逐字节一致（旧流水没有这个字段，不能凭空补 null）。
  if (f.accountId) payload.accountId = f.accountId;
  // Wallet 2.0：只有明确选了钱包才带 walletId；不指定 → 不带字段（与旧记录逐字节一致）。
  if (f.walletId) payload.walletId = f.walletId;
  // ⚠️ Store.update / add 写盘失败会返回 null（内存已回滚）。
  //    旧写法不看返回值，界面照样提示「已记一笔」，刷新后记录凭空消失 —— 假成功。
  if (App.editId) {
    if (!Store.update(App.editId, payload)) { toast(t('保存失败，数据未写入')); return; }
    toast(t('已更新'));
  } else {
    if (!Store.add(payload)) { toast(t('保存失败，数据未写入')); return; }
    // Wallet 2.0：给出明确的钱包联动反馈（不指定时明确告知余额未变）
    if (f.walletId && typeof Store.wallet === 'function') {
      const w = Store.wallet(f.walletId);
      if (w) {
        const sign = f.type === 'income' ? '+' : '−';
        toast(t('已记一笔 · {0} {1}{2}', w.name, sign, money(amount).replace('¥ ', '¥')));
      } else toast(t('已记一笔'));
    } else {
      toast(t('已记一笔 · 钱包余额未变'));
    }
  }

  App.editId = null;
  clearEditSnapshot();                // Phase 3：保存成功后表单恢复干净
  App.homeMonth = monthKey(f.date);
  App.scope = f.projectId;            // 保存后跳到该项目的账本
  renderScopeBar();
  App.form = blankForm(f.projectId);
  go('home');
}

function openEdit(id) {
  const r = Store.get(id);
  if (!r) return;
  // 资金流水（转账 / 还款）不属于「记一笔」表单：改走钱包自己的弹层，
  // 否则 CATS['transfer'] 不存在会把 renderAdd 直接打崩。
  if (r.type === 'transfer') { openWalletTransferSheet(id); return; }
  if (r.type === 'repay') { openWalletRepaySheet(id); return; }
  App.editId = id;
  App.form = {
    type: r.type, catId: r.catId, amountStr: String(r.amount),
    date: r.date, note: r.note || '',
    projectId: r.projectId || 'daily', excludeFromTotal: !!r.excludeFromTotal,
    accountId: r.accountId || null,
    walletId: r.walletId || null
  };
  markEditSnapshot();                   // Phase 3：记录快照用于未保存脏检测
  go('add');
}

/* ---------- 归属项目选择弹层 ---------- */
function openOwnerSheet() {
  const cur = App.form.projectId;
  $('#ownerOptions').innerHTML = Store.projects.map(p => `
    <button class="optrow ${p.id === cur ? 'is-active' : ''}" data-pick="${escHtml(p.id)}">
      <span class="optrow__ico" style="background:${escHtml(p.color)}1a">${escHtml(p.icon)}</span>
      <span class="optrow__name">${escHtml(p.name)}
        <span class="optrow__hint" style="display:block">${p.includeInTotal ? t('计入总账户') : t('不计入总账户')}</span>
      </span>
      ${p.id === cur ? '<span class="optrow__check">✓</span>' : ''}
    </button>`).join('');
  openSheet('sheetOwner');
}

/* =========================================================
   页面 3：统计
   ========================================================= */
function renderStats() {
  const month = App.statMonth;
  const isTotal = App.scope === 'total';
  $('#sMonthLabel').textContent = monthLabel(month);

  const recs = Store.byScope(App.scope, month);
  const exp = recs.filter(r => r.type === 'expense');
  const inc = recs.filter(r => r.type === 'income');
  const expSum = exp.reduce((s, r) => s + r.amount, 0);
  const incSum = inc.reduce((s, r) => s + r.amount, 0);

  $('#statExpense').textContent = money(expSum);
  $('#statExpenseCnt').textContent = t('{0} 笔', exp.length);
  $('#statIncome').textContent = money(incSum);
  $('#statIncomeCnt').textContent = t('{0} 笔', inc.length);

  $$('#statTypeChips .chip').forEach(c => c.classList.toggle('is-active', c.dataset.stype === App.statType));

  // 口径提示
  const hint = $('#statHint');
  if (isTotal) {
    const off = Store.projects.filter(p => !p.includeInTotal);
    hint.textContent = off.length
      ? `已排除 ${off.length} 个未计入总账的项目${off.length ? '：' + off.map(p => p.name).join('、') : ''}`
      : t('当前所有项目都已计入总账户');
    hint.hidden = false;
  } else if (App.scope === 'all') {
    hint.textContent = t('含全部项目，含未计入总账的项目');
    hint.hidden = false;
  } else {
    const p = Store.project(App.scope);
    hint.textContent = p && !p.includeInTotal ? t('该项目不计入总账户，以下为其独立统计') : '';
    hint.hidden = !hint.textContent;
  }

  const src = App.statType === 'expense' ? exp : inc;
  const color0 = App.statType === 'expense' ? '#2f6df6' : '#12a971';

  // 分类聚合
  const agg = new Map();
  src.forEach(r => {
    const c = catInfo(r.type, r.catId);
    if (!agg.has(c.id)) agg.set(c.id, { name: c.name, icon: c.icon, value: 0 });
    agg.get(c.id).value += r.amount;
  });
  const list = [...agg.values()].sort((a, b) => b.value - a.value);
  const total = list.reduce((s, d) => s + d.value, 0);

  $('#donutWrap').innerHTML = donutChart(list.map(d => ({ name: d.name, value: d.value })));
  $('#donutLegend').innerHTML = list.length ? list.map((d, i) => `
    <li>
      <span class="legend__dot" style="background:${PALETTE[i % PALETTE.length]}"></span>
      <span class="legend__name">${d.icon} ${t(d.name)}</span>
      <span class="legend__val">${Math.round(d.value).toLocaleString()}</span>
      <span class="legend__pct">${total ? (d.value / total * 100).toFixed(0) : 0}%</span>
    </li>`).join('') : '';

  // 每日柱状图：当月已过去的日期才渲染
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const now = new Date();
  const isCur = (y === now.getFullYear() && m === now.getMonth() + 1);
  const days = isCur ? now.getDate() : daysInMonth;
  const perDay = Array.from({ length: days }, (_, i) => ({ day: i + 1, value: 0 }));
  src.forEach(r => {
    const d = Number(r.date.slice(8, 10));
    if (perDay[d - 1]) perDay[d - 1].value += r.amount;
  });
  const rangeNote = isCur && days < daysInMonth ? t('　（1–{0} 日）', days) : '';
  $('#barTitle').innerHTML = t('每日金额')
    + `<span style="font-weight:400;color:var(--sub);font-size:12px">${rangeNote}</span>`;
  $('#barWrap').innerHTML = barChart(perDay.map(d => ({ label: String(d.day), value: d.value })), color0);

  // 分类排行
  $('#rankList').innerHTML = list.length ? list.map((d, i) => `
    <li>
      <div class="rank__top">
        <span class="rank__idx">${i + 1}</span>
        <span class="rank__ico">${d.icon}</span>
        <span class="rank__name">${t(d.name)}</span>
        <span class="rank__pct">${total ? (d.value / total * 100).toFixed(1) : 0}%</span>
        <span class="rank__val">¥${d.value.toFixed(2)}</span>
      </div>
      <div class="rank__bar"><i style="width:${total ? (d.value / list[0].value * 100).toFixed(1) : 0}%;background:${PALETTE[i % PALETTE.length]}"></i></div>
    </li>`).join('') : `<li class="bcat__empty">${t('暂无数据')}</li>`;

  renderAnalytics(recs, month);
}

/* =========================================================
   消费分析区块
   ------------------------------------------------------------
   严格约束：**一个数字都不在这里算**。
   全部来自 anReport()，本函数只做「取数 → 排版」。
   口径跟随统计页的 scope（Stat.byScope），所以切项目/总账户都对得上。
   ========================================================= */
function renderAnalytics(recs, month) {
  const boxTop = $('#anaTop'), boxIns = $('#anaInsightCard'), boxAno = $('#anaAnomalyCard');
  if (!boxTop) return;

  // 上期 = 上一个月同口径。scope 沿用当前，月份用 shiftMonth。
  const prevMonth = shiftMonth(month, -1);
  const prevRecs = Store.byScope(App.scope, prevMonth);

  // 区间天数：当月已过几天 / 上月总天数。只用于算日均，不影响金额。
  const [py, pm] = prevMonth.split('-').map(Number);
  const prevDays = new Date(py, pm, 0).getDate();
  const [cy, cm] = month.split('-').map(Number);
  const daysInMonth = new Date(cy, cm, 0).getDate();
  const now = new Date();
  const curDays = (cy === now.getFullYear() && cm === now.getMonth() + 1)
    ? now.getDate() : daysInMonth;

  // 预算：只读，问 Budget 要，不自己算
  const bu = Budget.getUsage('month');
  bu.hasRatio = bu.ratio !== null;
  const budget = bu.hasRatio
    ? { hasRatio: true, budget: bu.budget, spent: bu.spent,
        remaining: Math.max(0, bu.remaining), ratio: bu.ratio }
    : null;

  const rep = anReport({
    cur: recs, prev: prevRecs, curDays, prevDays, budget
  });

  /* ---- 概览三宫格 ---- */
  boxTop.hidden = false;
  const s = rep.summary;

  // ① 本期支出 + 环比
  const momBox = boxTop.children[0];
  $('#anaMomNum').textContent = money(s.expense);
  const rate = rep.momRate;
  momBox.classList.remove('is-up', 'is-down', 'is-flat');
  if (rate === null) {
    // 上期为 0 → 没有可比基线，明确说「无法对比」而不是写 0%
    momBox.classList.add('is-flat');
    $('#anaMomSub').textContent = t('上月无可比数据');
  } else {
    const up = rate > 0;
    const flat = Math.abs(rate) < ANALYTICS_THRESHOLD.CATEGORY_CHANGE;
    momBox.classList.add(flat ? 'is-flat' : (up ? 'is-up' : 'is-down'));
    $('#anaMomSub').textContent = (up ? '↑ ' : '↓ ')
      + Math.abs(rate * 100).toFixed(1) + '% ' + t('较上月');
  }

  // ② 最高分类
  const top = rep.topCategory;
  if (top) {
    $('#anaTopCat').textContent = t(top.name);
    $('#anaTopCatSub').textContent = money(top.amount) + ' · '
      + t('占支出') + ' ' + Math.round(top.share * 100) + '%';
  } else {
    $('#anaTopCat').textContent = '—';
    $('#anaTopCatSub').textContent = t('暂无支出');
  }

  // ③ 最大单笔
  const mx = rep.maxExpense;
  if (mx) {
    const info = catInfo('expense', mx.catId);
    $('#anaMaxNum').textContent = money(mx.amount);
    $('#anaMaxSub').textContent = t(info.name) + (mx.note ? ' · ' + mx.note : '');
  } else {
    $('#anaMaxNum').textContent = '—';
    $('#anaMaxSub').textContent = t('暂无支出');
  }

  /* ---- 洞察 ---- */
  const list = rep.insights;
  boxIns.hidden = false;
  $('#anaInsights').innerHTML = list.map(x => `
    <li class="${x.tone === 'warn' ? 'is-warn' : (x.tone === 'ok' ? 'is-ok' : '')}">
      <span class="insight__ico">${x.ico}</span>
      <span class="insight__body">${escHtml(anaText(x))}</span>
    </li>`).join('');

  /* ---- 异常 ---- */
  const ano = rep.anomalies;
  if (ano.length) {
    boxAno.hidden = false;
    $('#anaAnomalies').innerHTML = ano.map(x => `
      <li class="is-${x.level}">
        <span class="anomaly__ico">${x.ico}</span>
        <span class="anomaly__body">
          <span class="anomaly__title">${escHtml(anaText(x.title))}</span>
          <span class="anomaly__detail">${escHtml(anaText(x.detail))}</span>
        </span>
      </li>`).join('');
  } else {
    boxAno.hidden = true;
  }

  // 趋势卡独立渲染 —— 它的时间口径与本月分析无关
  renderTrend(App.scope);
}

/**
 * 把 analytics 的 {text, l10n} 结构渲染成当前语言的文案。
 *
 * ⚠️ 占位参数里混着**分类名**（数据层存中文原文）。
 * 若把整句一次 t()，英文下参数仍是中文，所以要先单独 t() 参数，
 * 再塞进已翻译的模板 —— 这正是「模板与参数分离」的意义。
 * 踩过的坑：i18n 化预算文案时直接拼已翻译片段，英文下出现
 * "Week暂未设置预算" 这种中英混杂。
 */
function anaText(msg) {
  if (!msg) return '';
  if (!msg.l10n) return msg.text || '';        // 无模板（理论上不该发生）→ 退回成品
  // 参数分两类：
  //   普通字符串   → 分类名等**词典 key**，要翻译；
  //   {raw: '...'} → 用户输入的备注等**用户数据**，绝不翻译。
  // 之前一律 t()，把用户写的「房租」也送去查词典 ——
  // 查不到会退回原文，语义上却不该走这条路径。
  const args = msg.l10n[1].map(a => {
    if (a && typeof a === 'object' && typeof a.raw === 'string') return a.raw;
    return typeof a === 'string' ? t(a) : a;
  });
  return t(msg.l10n[0], ...args);
}

/* =========================================================
   页面 4：项目
   ========================================================= */
function renderProj() {
  const month = curMonth();

  const rows = Store.projects.map(p => {
    const ps = Store.projectMonthSum(p.id, month);
    const bal = ps.income - ps.expense;
    const total = Store.projectCount(p.id);
    return `<div class="projrow" data-proj="${escHtml(p.id)}">
      <div class="projrow__ico" style="background:${escHtml(p.color)}1a">${escHtml(p.icon)}</div>
      <div class="projrow__body">
        <div class="projrow__name">${escHtml(p.name)}
          <span class="projrow__tag ${p.includeInTotal ? '' : 'projrow__tag--off'}">${p.includeInTotal ? t('计入总账') : t('不入总账')}</span>
        </div>
        <div class="projrow__meta">${monthLabel(month)} ${t('支出')} ${money(ps.expense)} · ${t('收入')} ${money(ps.income)}${(() => {
          const linked = (Savings.plans || []).filter(sp => sp.projectId === p.id);
          return linked.length ? ` · ${t('{0} 个存钱计划', linked.length)}` : '';
        })()}</div>
      </div>
      <div class="projrow__nums">
        <div class="projrow__bal" style="color:${bal >= 0 ? 'var(--in)' : 'var(--text)'}">${money(bal)}</div>
        <div class="projrow__cnt">${t('{0} 笔', total)}</div>
      </div>
    </div>`;
  }).join('');
  /* Phase 10 / P3-2：只有真的存在重复 ID 时才出现入口。
   * 正常数据下这里完全不渲染，不会影响既有布局与视觉基线。 */
  const dupGroups = Store.dupProjectGroups();
  const dupBanner = dupGroups.length
    ? `<button class="setbtn" id="dupFixBtn" style="width:100%;margin:0 0 10px">${
        escHtml(t('发现 {0} 组重复项目，点此处理', dupGroups.length))}</button>`
    : '';
  $('#projList').innerHTML = dupBanner + rows;
  const dupBtn = $('#dupFixBtn');
  if (dupBtn) dupBtn.onclick = openDupFix;

  // 预算入口副标题：顺带把当前周预算状态带出来，省得再进一次页面
  const bu = Budget.getUsage('week');
  const name = t({ normal: '正常', near: '接近', over: '已超', unset: '未设置' }[bu.status]);
  $('#entryBudgetHint').textContent = bu.hasRatio
    ? t('本周 {0} / {1}（{2}）', money(bu.spent), money(bu.budget), name)
    : t('本周消费 {0}，还没设预算', money(bu.spent));
}

/* =========================================================
   重复项目 ID 修复（Phase 10 / P3-2）
   ---------------------------------------------------------
   记录与存钱计划只按 projectId 关联，没有任何字段能区分
   「这条记录属于哪一个同 id 副本」。所以唯一安全的修复是：
   让用户选择保留哪一个**项目对象**（名称/图标/颜色/创建时间），
   其余同 id 副本移除；id 不变 ⇒ 流水与计划一条都不动。

   明确不做：自动合并、自动选默认、迁移记录、重写 id。
   ========================================================= */
function openDupFix() {
  renderDupFixBody();
  openSheet('sheetDupFix');
}

function renderDupFixBody() {
  const box = $('#dupFixBody');
  if (!box) return;
  const groups = Store.dupProjectGroups();
  if (!groups.length) {
    box.innerHTML = `<div class="hint">${escHtml(t('没有发现重复项目'))}</div>`;
    box.onclick = null;
    return;
  }
  box.innerHTML = groups.map(g => {
    const opts = g.items.map((it, k) => `
      <li>
        <label>
          <input type="radio" name="dup-${escHtml(g.id)}" value="${k}" ${k === 0 ? 'checked' : ''}>
          <b>${escHtml(it.name || t('未命名项目'))}</b>
          <span class="hint">${escHtml(t('创建于 {0}', fmtDateTime(it.createdAt)))} · ${
            escHtml(t('{0} 笔', g.recordCount))} · ${
            escHtml(t('{0} 个存钱计划', g.planCount))}</span>
        </label>
      </li>`).join('');
    return `<div class="dupgroup" data-dupid="${escHtml(g.id)}">
      <div class="hint">${escHtml(t('重复 ID：{0}（{1} 个项目）', g.id, g.items.length))}</div>
      <ul class="rulelist">${opts}</ul>
      <button class="setbtn" data-dupkeep="${escHtml(g.id)}">${escHtml(t('保留所选'))}</button>
    </div>`;
  }).join('');

  box.onclick = e => {
    const btn = e.target.closest('[data-dupkeep]');
    if (!btn) return;
    const id = btn.getAttribute('data-dupkeep');
    const wrap = btn.closest('.dupgroup');
    const sel = wrap && wrap.querySelector('input[type="radio"]:checked');
    if (!sel) return;
    const keepIdx = parseInt(sel.value, 10);
    const g = Store.dupProjectGroups().find(x => x.id === id);
    if (!g) return;
    const keep = g.items[keepIdx];
    if (!keep) return;
    const keepName = keep.name || t('未命名项目');
    /* 二次确认：写清「只影响项目条目，不动流水与计划」 */
    if (!confirm(t('保留「{0}」？其余 {1} 个同 ID 项目将被移除。流水与存钱计划的关联不会改变。',
      keepName, g.items.length - 1))) return;

    const r = Store.resolveDuplicateProject(id, keepIdx);
    if (!r.ok) {
      toast(r.error === 'write-failed' ? t('保存失败，数据未写入') : t('处理失败，请重试'));
      return;
    }
    renderProj();
    renderDupFixBody();
    if (!Store.dupProjectGroups().length) {
      closeSheet('sheetDupFix');
      toast(t('重复项目已处理'));
    } else {
      toast(t('已保留「{0}」', keepName));
    }
  };
}

/* =========================================================
   预算建议计算（纯函数层）
   ------------------------------------------------------------
   严格约束：**输入只有 Budget.getUsage() 的返回值 + 一个参考日期**，
   不碰 Store、不碰 localStorage、不做任何记账计算。
   预算页与首页预算卡**共用这一个函数**，绝不复制两套算法。

   为什么放在 app.js 而不是 budget.js：
   「今日建议」和「消费速度」是展示层概念（Budget 只管「花了多少/超没超」），
   加进核心层会污染它的职责边界。

   ⚠️ 阈值全部集中在这里，不散落到调用点。
   ========================================================= */

/** 消费速度：高于预算速度的这个倍数 → 偏快 */
const BUDGET_RATE_FAST = 1.15;
/** 高于预算速度的这个倍数（但未到偏快） → 注意 */
const BUDGET_RATE_WATCH = 0.85;

/** 'YYYY-MM-DD' → 当天 0 点的时间戳（按本地时区，避免 UTC偏移） */
function bDateNoonSafe(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

/** 两个日期字符串之间相差的天数（按本地日历天，不受时分秒影响） */
function bDaysBetween(fromYmd, toYmd) {
  return Math.round((bDateNoonSafe(toYmd) - bDateNoonSafe(fromYmd)) / 86400000);
}

/**
 * 今日建议 + 消费速度。**唯一的建议计算入口。**
 *
 * @param {object} usage  Budget.getUsage() 的返回值
 * @param {Date}   [now] 参考日期，默认今天
 * @returns {{
 *   totalDays:number, elapsedDays:number, remainingDays:number,
 *   remaining:number|null, daily:number|null,
 *   rate:'fast'|'watch'|'ok'|null, rateRatio:number|null
 * }}
 *   daily 为 null 表示「不该给建议」（未设预算 / 已超预算）；
 *   rate 为 null 表示「不该评价速度」（未设预算 / 无法比较）。
 */
function budgetAdvice(usage, now) {
  const d = now instanceof Date ? now : new Date();
  const today = ymd(d);

  // 周期总天数 = 结束 - 开始 + 1
  const totalDays = usage && usage.start && usage.end
    ? bDaysBetween(usage.start, usage.end) + 1
    : 0;
  // 已经过了几天（含今天）。周期还没开始时钳到 0。
  let elapsedDays = usage && usage.start ? bDaysBetween(usage.start, today) + 1 : 0;
  if (elapsedDays < 0) elapsedDays = 0;
  if (totalDays && elapsedDays > totalDays) elapsedDays = totalDays;
  // ⚠️ remainingDays 按「结束 - 今天 + 1」算，**含今天**。
  //    不能写成 totalDays - elapsedDays —— 那会让周期最后一天算出 0，
  //    而「最后一天还剩 1 天、当天花完正好」才是对的。
  //    同理「周期第一天 = 7」而不是 6。
  let remainingDays = usage && usage.end ? bDaysBetween(today, usage.end) + 1 : 0;
  if (remainingDays < 0) remainingDays = 0;

  const hasBudget = !!(usage && typeof usage.budget === 'number' && usage.budget > 0);
  const remaining = hasBudget ? usage.remaining : null;

  /* ---- 消费速度：spent/elapsedDays vs budget/totalDays ---- */
  let rate = null, rateRatio = null;
  if (hasBudget && totalDays > 0 && elapsedDays > 0) {
    const consumptionRate = usage.spent / elapsedDays;
    const budgetRate = usage.budget / totalDays;
    if (budgetRate > 0) {
      rateRatio = Math.round((consumptionRate / budgetRate) * 100) / 100;
      rate = consumptionRate > budgetRate * BUDGET_RATE_FAST ? 'fast'
           : consumptionRate > budgetRate * BUDGET_RATE_WATCH ? 'watch'
           : 'ok';
    }
  }

  /* ---- 今日建议 = 剩余 / 剩余天数 ----
     已超支 → daily = null（**绝不给负数建议**）
     未设预算 → daily = null
     周期已结束 → daily = null（没有「今天」可建议了）      */
  let daily = null;
  if (hasBudget && remainingDays > 0 && remaining > 0) {
    daily = Math.round((remaining / remainingDays) * 100) / 100;
  }

  return { totalDays, elapsedDays, remainingDays, remaining, daily, rate, rateRatio };
}

/** 消费速度 → 徽标文案（颜色由 CSS 类承担） */
const BUDGET_RATE_META = {
  fast:  { ico: '!', cls: 'is-over', txt: '当前消费速度偏快' },
  watch: { ico: '!', cls: 'is-near', txt: '注意控制消费' },
  ok:    { ico: '✓', cls: 'is-normal', txt: '消费节奏正常' }
};

/* =========================================================
   页面 6：预算
   ------------------------------------------------------------
   严格约束：**所有金额与状态都来自 Budget**，本模块不做任何预算计算。
   app.js 只负责「取数 → 排版 → 绑定事件」。
   ========================================================= */

/** 周期 → 展示名 */
/* 周期 → 展示名。存中文原文（i18n 以中文为 key），
   任何要显示的地方都必须走 budgetPeriodName() 而不是直接用这个表。 */
const BUDGET_PERIOD_NAME = { week: '周', month: '月', year: '年' };
// 用 function 声明而不是 const 箭头函数：openReviewSheet 在文件更靠前的
// 位置就会调用它，const 存在暂时性死区会抛 "not a function"。
function budgetPeriodName(type) { return t(BUDGET_PERIOD_NAME[type] || '周'); }

/** 状态 → { ico, txt }。状态一律「颜色 + 图标 + 文字」三重编码 */
const BUDGET_STATUS_META = {
  normal: { ico: '✓', txt: '消费正常' },
  near:   { ico: '!', txt: '接近预算' },
  over:   { ico: '!', txt: '已超预算' },
  unset:  { ico: '—', txt: '未设置预算' }
};

/** 分类排序：超支→ 接近 → 正常 → 未设预算 */
function sortBudgetCats(list) {
  const rank = s => (s === 'over' ? 0 : s === 'near' ? 1 : s === 'normal' ? 2 : 3);
  return list.slice().sort((a, b) => {
    const d = rank(a.status) - rank(b.status);
    if (d) return d;
    // 同档内按「超得最多」或「用得最多」排，都为 0 时按花费降序
    const ao = a.hasBudget ? (a.over || a.ratio || 0) : 0;
    const bo = b.hasBudget ? (b.over || b.ratio || 0) : 0;
    if (bo !== ao) return bo - ao;
    return b.spent - a.spent;
  });
}

/** 渲染周期进度条宽度（超支时封顶 100%，不抖动） */
function budgetBarPct(u) {
  if (!u || !u.hasRatio) return 0;
  return Math.max(0, Math.min(100, Math.round(u.ratio * 100)));
}

function renderBudget() {
  const type = App.budgetType;
  const name = budgetPeriodName(type);

  /* ---- 周期切换高亮（页面 + Modal 两处都要同步） ---- */
  $$('#budgetSeg .seg__btn').forEach(b =>
    b.classList.toggle('is-active', b.dataset.bp === type));
  $$('#bsSeg .seg__btn').forEach(b =>
    b.classList.toggle('is-active', b.dataset.bp === type));

  /* ---- 全部数据来自 Budget，本地不做任何加减 ---- */
  const period = Budget.getPeriod(type);
  const u      = Budget.getUsage(type);
  const cats   = Budget.getCategoryUsage(type);
  u.hasRatio   = u.ratio !== null;

  /* ---- 核心卡 ---- */
  // ⚠️ 所有面向用户的文案都走 t()：中文原文即 i18n key，
  // 繁体走字符映射，英文走整句字典。不包裹的字符串在英文下会残留中文。
  // 周期名走 budgetPeriodName()（已 t()），再拼「预算」也要单独 t(),
  // 不能合成一个 key —— "Week预算" 在词典里不存在。
  $('#bPeriodLabel').textContent = name + t('预算');
  $('#bPeriodRange').textContent  = period.start === period.end
    ? period.id : period.start + ' ~ ' + period.end;
  $('#bSpent').textContent        = money(u.spent);
  $('#bBudget').textContent       = u.hasRatio ? money(u.budget) : t('未设置');

  // 进度条
  const fill = $('#bBarFill');
  fill.style.width = budgetBarPct(u) + '%';
  fill.classList.toggle('is-near', u.status === 'near');
  fill.classList.toggle('is-over', u.status === 'over');

  // 底部：剩余 / 超出 + 状态徽标
  // ⚠️ HTML 与文案必须分离：词典里不能出现 `<b class=...>` 这种标记，
  // 否则英文词条会带着标签一起被翻译。
  const left = $('#bRemain');
  if (!u.hasRatio) {
    left.textContent = t('本' + (BUDGET_PERIOD_NAME[type] || '周') + '消费 ')
      + money(u.spent) + t('（未设预算）');
  } else if (u.status === 'over') {
    left.innerHTML = t('超出') + ' <b class="is-over">' + money(Math.abs(u.remaining)) + '</b>';
  } else {
    left.innerHTML = t('剩余') + ' <b class="' + (u.status === 'near' ? 'is-near' : '') + '">'
      + money(u.remaining) + '</b>';
  }
  const meta = BUDGET_STATUS_META[u.status] || BUDGET_STATUS_META.unset;
  const st = $('#bStatus');
  st.className = 'bstat is-' + u.status;
  st.innerHTML = '<span class="bstat__ico">' + meta.ico + '</span>'
               + '<span class="bstat__txt">' + t(meta.txt)
               + (u.status === 'over' && u.hasRatio ? ' ' + money(Math.abs(u.remaining)) : '')
               + '</span>';

  /* ---- 今日建议 + 消费速度（复用 budgetAdvice，首页同一函数） ---- */
  const adv = budgetAdvice(u);
  const dailyEl   = $('#bDaily');
  const dailyKey  = $('#bDailyKey');
  const dailyNote = $('#bDailyNote');
  const rateEl    = $('#bRate');

  if (!u.hasRatio) {
    // 未设总预算：不计算每日建议
    dailyKey.textContent  = t('今日建议');
    dailyEl.textContent   = '—';
    dailyEl.className     = 'badvice__val';
    // 中文原文是「本周暂未设置预算」这种「周期 + 说明」的整句，
    // 所以要用**未翻译的周期 key**拼出整句再 t()，
    // 直接拼已翻译的 name 会中英混杂（"Week暂未设置预算"）。
    dailyNote.textContent = t('本' + (BUDGET_PERIOD_NAME[type] || '周') + '暂未设置预算');
  } else if (u.status === 'over') {
    // 已超支：明确说明，绝不给负数建议
    dailyKey.textContent  = t('今日建议');
    dailyEl.textContent   = '—';
    dailyEl.className     = 'badvice__val is-over';
    dailyNote.textContent = t('本周期已超预算');
  } else if (adv.daily === null) {
    dailyKey.textContent  = t('今日建议');
    dailyEl.textContent   = '—';
    dailyEl.className     = 'badvice__val';
    dailyNote.textContent = t('本周期已结束');
  } else {
    dailyKey.textContent  = t('今日建议 ≤');
    dailyEl.textContent   = money(adv.daily);
    dailyEl.className     = 'badvice__val';
    dailyNote.textContent = t('还可消费 ') + money(adv.remaining)
      + t('，还剩 ') + adv.remainingDays + t(' 天');
  }

  if (adv.rate) {
    const rm = BUDGET_RATE_META[adv.rate];
    rateEl.hidden = false;
    rateEl.className = 'badvice__rate ' + rm.cls;
    $('#bRateIco').textContent = rm.ico;
    $('#bRateTxt').textContent = t(rm.txt);
  } else {
    rateEl.hidden = true;
  }

  /* ---- 分类预算 ---- */
  const sorted = sortBudgetCats(cats);
  $('#bCatList').innerHTML = sorted.length ? sorted.map(c => {
    const info = catInfo('expense', c.catId);
    const m = BUDGET_STATUS_META[c.status] || BUDGET_STATUS_META.unset;

    // 未设预算：只显示实际支出 +「未设置预算」，**不显示 ¥80 / ¥0**
    if (!c.hasBudget) {
      return `<li class="bcat__row is-unset">
        <div class="bcat__top">
          <span class="bcat__ico">${info.icon}</span>
          <span class="bcat__name">${t(info.name)}</span>
          <span class="bcat__nums">
            <span class="bcat__spent">${money(c.spent)}</span>
            <span class="bcat__none">${t('未设置预算')}</span>
          </span>
        </div>
      </li>`;
    }

    const pct = Math.min(100, Math.round(c.ratio * 100));
    const over = c.status === 'over';
    return `<li class="bcat__row">
      <div class="bcat__top">
        <span class="bcat__ico">${info.icon}</span>
        <span class="bcat__name">${t(info.name)}</span>
        <span class="bcat__nums">
          <span class="bcat__spent">${money(c.spent)}</span>
          <span class="bcat__of">/ ${money(c.budget)}</span>
        </span>
      </div>
      <div class="bbar bcat__bar">
        <i class="bbar__fill ${over ? 'is-over' : (c.status === 'near' ? 'is-near' : '')}"
           style="width:${pct}%"></i>
      </div>
      <div class="bcat__foot">
        <span class="bcat__left">${
          over
            ? t('超出') + ' <b class="is-over">' + money(c.over) + '</b>'
            : t('剩余') + ' <b class="' + (c.status === 'near' ? 'is-near' : '') + '">'
              + money(c.budget - c.spent) + '</b>'
        }</span>
        <span class="bstat is-${c.status}">
          <span class="bstat__ico">${m.ico}</span><span class="bstat__txt">${t(m.txt)}</span>
        </span>
      </div>
    </li>`;
  }).join('') : `<li class="bcat__empty">${t('本周期还没有支出记录')}</li>`;

  /* ---- 复盘入口（上一周期超预算时出现） ---- */
  const rem = Budget.getReminder(type);
  const card = $('#bReviewCard');
  if (rem) {
    $('#bReviewBody').innerHTML = `
      <div class="breview__row">
        <span class="breview__key">${t('上期预算')} (${rem.period})</span>
        <span class="breview__val" style="color:var(--sub)">${money(rem.budget)}</span>
      </div>
      <div class="breview__row">
        <span class="breview__key">${t('实际消费')}</span>
        <span class="breview__val" style="color:var(--sub)">${money(rem.spent)}</span>
      </div>
      <div class="breview__row">
        <span class="breview__key">${t('超出')}</span>
        <span class="breview__val">${money(rem.over)}</span>
      </div>
      ${rem.topCat ? `<div class="breview__top">${t('超支最多的分类：')}
        ${catInfo('expense', rem.topCat.catId).icon}
        ${t(catInfo('expense', rem.topCat.catId).name)}
        ${money(rem.topCat.spent)} / ${money(rem.topCat.budget)}
        ${t('（超出 ')} ${money(rem.topCat.over)})</div>` : ''}`;
    card.hidden = false;
  } else {
    card.hidden = true;
  }
}

/* =========================================================
   页面 5：总账
   —— 总账户是「所有计入总账项目的聚合视图」，
      这里回答三个问题：这个月总账有多少、谁在往里算、各项目贡献多少
   ========================================================= */
function renderTotal() {
  const month = App.homeMonth;
  $('#tMonthLabel').textContent = monthLabel(month);

  const recs = Store.byScope('total', month);
  // 局部sum 是「本期合计」。不要叫 t —— 全局 t() 是 i18n 翻译函数，
  // 同名会把它遮蔽，模板里想用 t(d.name) 就会抛 "t is not a function"。
  const sum = Store.sum(recs);
  const bal = sum.income - sum.expense;

  $('#tBalance').textContent = moneySigned(ledgerMonthBalance(month).balance);
  $('#tMonthNet').textContent = moneySigned(bal);
  $('#tOut').textContent = money(sum.expense);
  $('#tIn').textContent = money(sum.income);
  /* 总账页「本期笔数」与旁边的支出 / 收入 / 结余并列，业务口径是
   * **普通收支笔数**。用 bizCount 而不是 count —— count 含账户互转和
   * 偿还负债，那会让「笔数涨了但收支金额没动」，用户完全无法理解。 */
  $('#tCnt').textContent = sum.bizCount;

  // 口径说明
  const onProjects = Store.projects.filter(p => p.includeInTotal);
  const offProjects = Store.projects.filter(p => !p.includeInTotal);
  const excludedCnt = Store.records.filter(r =>
    r.excludeFromTotal && monthKey(r.date) === month &&
    (Store.project(r.projectId) || {}).includeInTotal).length;

  let note = t('汇总 {0} 个项目', onProjects.length);
  if (offProjects.length) note += t('，{0} 未计入', offProjects.map(p => p.name).join('、'));
  if (excludedCnt) note += t('；另有 {0} 笔单独排除', excludedCnt);
  $('#tNote').textContent = note + t('。');

  /* ---- 日均支出 / 结余率 ---- */
  const [ty, tm] = month.split('-').map(Number);
  const now = new Date();
  const isCur = (ty === now.getFullYear() && tm === now.getMonth() + 1);
  const elapsed = isCur ? now.getDate() : new Date(ty, tm, 0).getDate();

  $('#tAvg').textContent = money(elapsed ? sum.expense / elapsed : 0);
  $('#tAvgSub').textContent = isCur ? t('本月已过 {0} 天', elapsed) : t('全月 {0} 天', elapsed);

  const rate = sum.income ? bal / sum.income * 100 : 0;
  $('#tRate').textContent = `${rate.toFixed(0)}%`;
  $('#tRate').style.color = rate >= 0 ? 'var(--in)' : 'var(--out)';
  $('#tRateSub').textContent = sum.income
    ? t('收入 {0} 的净收支占比', Math.round(sum.income).toLocaleString())
    : t('本月暂无收入');

  /* ---- 谁在往总账里算：逐项目列出计入金额与被排除笔数 ---- */
  const feed = onProjects.map(p => {
    const prs = recs.filter(r => r.projectId === p.id);
    const s = Store.sum(prs);
    const excluded = Store.records.filter(r =>
      r.projectId === p.id && r.excludeFromTotal && monthKey(r.date) === month).length;
    return { p, sum: s, count: prs.length, excluded, on: true };
  }).concat(offProjects.map(p => {
    // 未计入项目：展示其独立账本的规模，明确标注「不进总账」
    const s = Store.projectMonthSum(p.id, month);
    return { p, sum: s, count: s.count, excluded: 0, on: false };
  })).sort((a, b) => (b.sum.income - b.sum.expense) - (a.sum.income - a.sum.expense));

  $('#feedinList').innerHTML = feed.map(f => `
    <li class="${f.on ? '' : 'feedin--off'}" data-goscope="${f.p.id}">
      <span class="feedin__ico" style="background:${escHtml(f.p.color)}1a">${escHtml(f.p.icon)}</span>
      <span class="feedin__body">
        <span class="feedin__name">${escHtml(f.p.name)}</span>
        <span class="feedin__cnt">${t('{0} 笔', f.count)}${f.on && f.excluded ? ` · ${t('{0} 笔未入总账', f.excluded)}` : ''}${f.on ? '' : ' · ' + t('不进总账')}</span>
      </span>
      <span class="feedin__val">${f.on ? money(f.sum.income - f.sum.expense) : '—'}</span>
    </li>`).join('');

  /* ---- 各项目对总账的贡献：只算真正进总账的部分 ---- */
  const contrib = onProjects.map(p => {
    const s = Store.sum(recs.filter(r => r.projectId === p.id));
    return { name: p.name, icon: p.icon, color: p.color, value: s.expense, income: s.income };
  }).filter(d => d.value > 0).sort((a, b) => b.value - a.value);

  const maxV = contrib.length ? contrib[0].value : 0;
  const cTotal = contrib.reduce((s, d) => s + d.value, 0);

  $('#contribList').innerHTML = contrib.length ? contrib.map((d, i) => `
    <li>
      <div class="rank__top">
        <span class="rank__idx">${i + 1}</span>
        <span class="rank__ico">${d.icon}</span>
        <span class="rank__name">${t(d.name)}</span>
        <span class="rank__pct">${cTotal ? (d.value / cTotal * 100).toFixed(1) : 0}%</span>
        <span class="rank__val">¥${d.value.toFixed(2)}</span>
      </div>
      <div class="rank__bar"><i style="width:${maxV ? (d.value / maxV * 100).toFixed(1) : 0}%;background:${d.color}"></i></div>
    </li>`).join('') : `<li class="bcat__empty">${t('本月暂无支出')}</li>`;

  /* ---- 每日支出柱状图 ---- */
  const daysInMonth = new Date(ty, tm, 0).getDate();
  const days = isCur ? elapsed : daysInMonth;
  const perDay = Array.from({ length: days }, (_, i) => ({ day: i + 1, value: 0 }));
  recs.filter(r => r.type === 'expense').forEach(r => {
    const d = Number(r.date.slice(8, 10));
    if (perDay[d - 1]) perDay[d - 1].value += r.amount;
  });
  const rangeNote = isCur && days < daysInMonth ? t('　（1–{0} 日）', days) : '';
  $('#tBarTitle').innerHTML = t('每日支出')
    + `<span style="font-weight:400;color:var(--sub);font-size:12px">${rangeNote}</span>`;
  $('#tBarWrap').innerHTML = barChart(perDay.map(d => ({ label: String(d.day), value: d.value })), '#e8503a');

  /* ---- 月净收支趋势：只画有记账的月份，避免空柱 ---- */
  const raw = [];
  for (let i = 5; i >= 0; i--) {
    const m = shiftMonth(month, -i);
    const recsM = Store.byScope('total', m);
    const s = Store.sum(recsM);
    raw.push({ m, label: String(Number(m.slice(5))), value: s.income - s.expense, count: s.count });
  }
  const firstHas = raw.findIndex(d => d.count > 0);        // 最近一个有账的月份
  const plot = (firstHas > 0 ? raw.slice(firstHas) : raw).map(d => ({ label: d.label, value: d.value }));
  const pos = plot.some(d => d.value >= 0);
  const spanTxt = plot.length >= 6 ? t('近 6 个月')
    : (plot.length >= 3 ? t('近 {0} 个月', plot.length) : t('本月'));
  $('#tTrendTitle').innerHTML = `${spanTxt}${t('月净收支趋势')}<span style="font-weight:400;color:var(--sub);font-size:12px">${t('　横轴为月份')}</span>`;
  $('#tTrendWrap').innerHTML = barChart(plot, pos ? '#12a971' : '#e8503a');
}

/* ---------- 新建 / 编辑项目弹层 ---------- */
const ICON_CHOICES = ['📁','📖','🎸','🏋️','🎬','✈️','🏠','💼','🎨','🔬','💻','🌱','🎯','🍳','⚽','📷','🧪','🚗'];
let editingProjId = null;
let projDraft = null;
/* Phase 11：项目详情（跨月余额 + 关联计划）的浏览状态，不落盘 */
let projDetailId = null;
let projDetailMonth = null;

function openProjSheet(id) {
  editingProjId = id || null;
  const p = id ? Store.project(id) : null;
  projDraft = {
    name: p ? p.name : '',
    desc: p && typeof p.desc === 'string' ? p.desc : '',
    icon: p ? p.icon : ICON_CHOICES[0],
    color: p ? p.color : PROJECT_COLORS[Store.projects.length % PROJECT_COLORS.length],
    includeInTotal: p ? p.includeInTotal : true,
    /* Phase 12：新项目默认 0 + 创建日；旧项目保持未确认（空输入） */
    initialBalance: p ? p.initialBalance : 0,
    initialBalanceDate: p ? p.initialBalanceDate : ymd(new Date())
  };

  $('#projSheetTitle').textContent = p ? t('编辑项目') : t('新建项目');
  $('#pName').value = projDraft.name;
  $('#pDesc').value = projDraft.desc;
  /* Phase 12：未确认项目的输入框留空，绝不预填 0 */
  $('#pInitialBalance').value = projDraft.initialBalance === undefined || projDraft.initialBalance === null
    ? '' : String(projDraft.initialBalance);
  $('#pInitialDate').value = projDraft.initialBalanceDate || '';
  $('#pOpeningHint').textContent = (p && Store.projectOpeningState(p) === 'unconfirmed')
    ? t('该项目初始余额未确认，当前按 0 起算；填写后才会写入') : t('生效日期当天的流水计入余额，之前的流水保留但不计入');
  $('#pSave').textContent = p ? t('保存修改') : t('创建项目');
  $('#pDelete').hidden = !p || p.id === 'daily';
  /* Phase 11：详情入口只在已有项目显示，新建时隐藏（不影响任何视觉基线） */
  $('#pDetail').hidden = !p;

  $('#pIcons').innerHTML = ICON_CHOICES.map(e =>
    `<button class="emoji ${e === projDraft.icon ? 'is-active' : ''}" data-emoji="${e}">${e}</button>`).join('');
  $('#pColors').innerHTML = PROJECT_COLORS.map(c =>
    `<button class="colorsw ${c === projDraft.color ? 'is-active' : ''}" data-color="${c}" style="background:${c}"></button>`).join('');

  const sw = $('#pIncTotal');
  sw.classList.toggle('is-on', projDraft.includeInTotal);
  sw.setAttribute('aria-checked', String(projDraft.includeInTotal));

  openSheet('sheetProj');
}

/* =========================================================
   项目详情：跨月连续余额 + 关联存钱计划（Phase 11）
   ---------------------------------------------------------
   余额完全由真实流水累计得出（期初 0 + 累计净收支），
   不新增字段、不复制流水、不影响现有账目。
   ========================================================= */
const moneySigned = v => (Number(v) < 0 ? '-' : '') + money(v);

function openProjDetail(id) {
  if (!Store.project(id)) return;
  projDetailId = id;
  projDetailMonth = curMonth();
  renderProjDetail();
  openSheet('sheetProjDetail');
}

function renderProjDetail() {
  const p = Store.project(projDetailId);
  if (!p) { closeSheet('sheetProjDetail'); return; }
  const m = projDetailMonth || curMonth();
  const bal = Store.projectMonthBalance(p.id, m);
  const plans = (Savings.plans || []).filter(x => x && x.projectId === p.id);
  const planHtml = plans.length
    ? plans.map(x => {
        const tgt = svTargetOf(x), dep = svDepositedOf(x);
        const pct = tgt > 0 ? Math.min(dep / tgt * 100, 100) : 0;
        const status = (tgt > 0 && dep >= tgt) ? t('已完成') : (dep > 0 ? t('进行中') : t('未开始'));
        return `<div class="svhist">
          <button type="button" class="linkbtn" data-svopen="${escHtml(x.id)}">${
            escHtml(x.name || t('未命名计划'))}</button>
          <span class="svhist__date">${t('目标')} ${svMoney(tgt)} · ${t('已存')} ${svMoney(dep)} · ${
            t('剩余')} ${svMoney(Math.max(tgt - dep, 0))}</span>
          <span class="svhist__amt">${pct.toFixed(1)}% · ${status}</span>
        </div>`;
      }).join('')
    : `<div class="hint">${t('该项目暂未关联存钱计划')}</div>`;

  $('#pdTitle').textContent = p.name + ' · ' + t('项目详情');
  $('#pdBody').innerHTML = `
    <div class="hint">${p.includeInTotal ? t('计入总账户') : t('不计入总账户')
      } · ${t('余额按真实流水累计，跨月自动承接')}</div>
    <div class="hint">${bal.state === 'confirmed'
      ? t('初始余额 {0} · 生效日 {1}（当天流水计入）', moneySigned(bal.initialBalance), bal.initialBalanceDate)
      : t('初始余额未确认（当前按 0 + 全部流水起算）')}</div>
    <ul class="rulelist">
      <li>${escHtml(monthLabel(m))} · ${t('期初余额')}：<b>${moneySigned(bal.opening)}</b></li>
      <li>${t('当月收入')}：<b>${moneySigned(bal.income)}</b></li>
      <li>${t('当月支出')}：<b>${moneySigned(bal.expense)}</b></li>
      <li>${t('月末余额')}：<b>${moneySigned(bal.closing)}</b></li>
    </ul>
    <div class="rvbtns">
      <button class="setbtn" data-pdmove="-1">${t('上月')}</button>
      <button class="setbtn" data-pdmove="1">${t('下月')}</button>
    </div>
    <button class="linkbtn" data-pdedit>${t('设置初始余额与生效日期')}</button>
    <div class="svperiods__title">${t('关联存钱计划')}</div>
    ${planHtml}
    <div class="hint">${t('存钱计划的累计金额不加入项目余额，避免同一笔资金重复统计')}</div>`;
}

/* =========================================================
   预算设置 Modal
   ------------------------------------------------------------
   唯一写入口是 Budget.set()，**不碰 localStorage**。
   金额校验在保存前做一遍：空→取消该项，非数字/负数/Infinity → 拒绝并提示。
   ========================================================= */

/** 校验单个金额输入框 → { ok, value }。空输入返回 ok:true + value:null（=取消该项） */
function checkBudgetAmount(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (s === '') return { ok: true, value: null };          // 留空 = 不设
  if (!/^\d+(\.\d{1,2})?$/.test(s)) {                        // 只允许正数，最多两位小数
    return { ok: false, value: null, msg: t('金额只能填数字，最多两位小数') };
  }
  const n = Number(s);
  if (!isFinite(n) || n < 0 || n > 99999999.99) {
    return { ok: false, value: null, msg: t('金额超出允许范围') };
  }
  return { ok: true, value: Math.round(n * 100) / 100 };
}

/** 打开预算设置：按当前周期回填 */
function openBudgetSheet() {
  const type = App.budgetType;
  const cfg = Budget.getType(type);

  $$('#bsSeg .seg__btn').forEach(b => b.classList.toggle('is-active', b.dataset.bp === type));
  $('#bInTotal').value = (typeof cfg.total === 'number' && cfg.total > 0) ? cfg.total : '';

  // 分类输入按真实 CATS 顺序渲染，与 app 其它页面的分类表完全一致
  $('#bCatSet').innerHTML = CATS.expense.map(c => `
    <div class="bcatset__row">
      <span class="bcatset__ico">${c.icon}</span>
      <span class="bcatset__name">${t(c.name)}</span>
      <input type="text" class="bcatset__in" data-cat="${c.id}"
             inputmode="decimal" autocomplete="off" placeholder="—"
             value="${(typeof cfg.cats[c.id] === 'number' && cfg.cats[c.id] > 0) ? cfg.cats[c.id] : ''}"
             aria-label="${t(c.name)} ${t('预算')}">
    </div>`).join('');

  openSheet('sheetBudget');
}

/* =========================================================
   设置面板（右上角齿轮 → 右侧抽屉）
   ------------------------------------------------------------
   只做两件事：语言切换 + 背景自定义（含主题预设与四项微调）。
   所有写入都走 Theme.patch / Theme.setImage / I18N.set，
   本模块不保存任何副本状态，配置真值始终在 localStorage。
   ========================================================= */

/** 背景图层：仅当 html[data-theme-img="1"] 时才在 .phone 里存在一个 .bgimg */
function syncBgLayer() {
  const phone = $('.phone');
  if (!phone) return;
  const want = document.documentElement.getAttribute('data-theme-img') === '1';
  const cur = phone.querySelector('.bgimg');
  if (want && !cur) {
    const el = document.createElement('div');
    el.className = 'bgimg';
    phone.insertBefore(el, phone.firstChild);
  } else if (!want && cur) {
    cur.remove();
  }
}

/** 把当前 Theme 配置回填到面板控件上 */
function renderSettings() {
  const cfg = Theme.get();

  /* 外观模式三选（浅色 / 深色 / 跟随系统） */
  const mseg = $('#modeSeg');
  if (mseg) {
    // 高亮的是**用户设定的档位**，不是当前实际渲染的明暗。
    // auto 档下系统是深色，界面仍应显示「跟随系统」被选中。
    $$('#modeSeg [data-tmode]').forEach(b => {
      const on = b.dataset.tmode === cfg.mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  /* 预设卡片 */
  const grid = $('#presetGrid');
  if (grid) {
    /* 防御性取值：t() 对 undefined 返回空串、bg.layers 可能缺层 ——
       任一缺失都必须退回可用值，绝不让卡片退化成「无色板、无名称」的空壳。 */
    const safeName = (p) => t(p && p.name) || (p && p.id) || '';
    const safeSwatch = (P) => {
      const layers = P && P.bg && Array.isArray(P.bg.layers) ? P.bg.layers : [];
      return (layers.length && layers[layers.length - 1]) || (P && P.bg && P.bg.base) || '';
    };
    grid.innerHTML = Theme.presetList().map(p => {
      const on = cfg.preset === p.id;
      const P = Theme.preset(p.id);

      /* custom 是功能卡，横跨整行：缩略图在左 + 名称/说明在右 */
      if (p.isCustom) {
        const hasImg = !!cfg.img;
        // ⚠️ 有图时必须用 `background-image` 长写，**不能**用 `background` 简写：
        // 简写里带 var() 时，后面再跟 background-size 会让浏览器把
        // background-image 解析成空值（实测 background-image: ;）。
        const swatch = hasImg
          ? 'background-image:var(--theme-background-image);' +
            'background-size:cover;background-position:center;'
          : '';
        const hint = hasImg
          ? cfg.img.w + '×' + cfg.img.h + ' · ' + fmtBytes(cfg.img.bytes || 0)
          : t('上传一张自己的图片');
        return `
          <button class="presetcard presetcard--custom ${on ? 'is-active' : ''}"
                  data-preset="custom" aria-pressed="${on}">
            <span class="presetcard__tick">✓</span>
            <span class="presetcard__swatch ${hasImg ? '' : 'is-empty'}"
                  style="${swatch}">${hasImg ? '' : '🖼'}</span>
            <span class="presetcard__body">
              <span class="presetcard__name">${safeName(p)}</span>
              <span class="presetcard__hint">${hint}</span>
            </span>
          </button>`;
      }

      // 其余卡用预设自己的最后一层 linear-gradient，最贴近真实观感。
      return `
        <button class="presetcard ${on ? 'is-active' : ''}" data-preset="${p.id}"
                aria-pressed="${on}" title="${safeName(p)}">
          <span class="presetcard__tick">✓</span>
          <span class="presetcard__swatch" style="background:${safeSwatch(P)}"></span>
          <span class="presetcard__name">${safeName(p)}</span>
        </button>`;
    }).join('');
  }

  /* 背景缩略图 */
  const thumb = $('#bgThumb');
  const meta  = $('#bgMeta');
  const pick  = $('#btnPickBg');
  const clr   = $('#btnClearBg');
  if (thumb) {
    const has = !!cfg.img;
    thumb.classList.toggle('has-img', has);
    // 直接复用 --theme-background-image，避免再读一遍 localStorage
    thumb.style.backgroundImage = has
      ? 'var(--theme-background-image)' : 'none';
    thumb.textContent = has ? '' : '🖼';
  }
  if (pick) pick.textContent = cfg.img ? t('更换图片') : t('上传背景');
  if (clr)  clr.disabled = !cfg.img;
  if (meta) {
    // 有图时顺带报出压缩后的真实体积（用 fmtBytes，超过 1MB 才显示一位小数）
    meta.textContent = cfg.img
      ? `${cfg.img.w}×${cfg.img.h} · ${fmtBytes(cfg.img.bytes || 0)}`
      : t('支持 PNG / JPG / JPEG / WEBP，自动压缩到最长边 1920px');
  }

  /* 四项微调 */
  const R = Theme.range();
  /* 把「当前值 → 百分比」写进 --p，供 CSS 画轨道的已选填充段（深色下轨道此前不可见） */
  const syncFill = (el) => {
    const min = Number(el.min) || 0;
    const max = Number(el.max) || 100;
    const pct = max > min ? ((Number(el.value) - min) / (max - min)) * 100 : 0;
    el.style.setProperty('--p', (pct < 0 ? 0 : pct > 100 ? 100 : pct).toFixed(2) + '%');
  };
  const slider = (id, key, val) => {
    const el = $('#' + id);
    if (!el) return;
    el.min = R[key].min; el.max = R[key].max; el.step = R[key].step;
    el.value = val;
    syncFill(el);
  };
  slider('rngBlur',    'blur',           cfg.blur);
  slider('rngOverlay', 'overlay',        Theme.effectiveOverlay());
  slider('rngGlassO',  'glassOpacity',   Theme.effectiveGlassOpacity());
  slider('rngGlassS',  'glassStrength',  cfg.glassStrength);

  $('#valBlur').textContent    = cfg.blur;
  $('#valGlassO').textContent  = Theme.effectiveGlassOpacity();
  $('#valGlassS').textContent  = t(Theme.strengthLabel(cfg.glassStrength));
  // 遮罩走智能适配时不显示具体数值，只显示「智能适配」
  $('#valOverlay').hidden = cfg.autoOverlay;
  $('#ovAuto').hidden    = !cfg.autoOverlay;
  if (!cfg.autoOverlay) $('#valOverlay').textContent = Theme.effectiveOverlay();

  /* 语言三选 */
  const seg = $('#langSeg');
  if (seg) {
    const cur = (typeof I18N !== 'undefined') ? I18N.get() : 'zh';
    seg.innerHTML = I18N.list().map(l => `
      <button data-lang="${l.id}" class="${l.id === cur ? 'is-active' : ''}"
              aria-pressed="${l.id === cur}">${l.label}</button>`).join('');
  }

  /* AI 授权状态（阶段 1.5）：未同意一律显示「未启用」；
     只有 granted 才露出「关闭 AI / 撤回同意」，避免误撤回。 */
  const aiSt = $('#aiStatus');
  if (aiSt) aiSt.textContent = t(aiConsentStatusKey());
  const aiRev = $('#btnAiRevoke');
  if (aiRev) aiRev.hidden = (aiConsentState(aiConsentGet()) !== 'granted');
}

/** 打开设置面板：先同步面板内容，再滑入 */
function openSettings() {
  // 2026-10-16：设置由侧滑抽屉（#sheetSettings）迁入 .page 体系（#pageSettings）。
  // 记录来源页供返回键使用；控件重建由 go('settings') 分派 renderSettings 完成。
  App.setFrom = App.page === 'settings' ? (App.setFrom || 'home') : App.page;
  go('settings');
}

/* ---------- 危险操作：一键清除所有数据 ----------
   安全码是**随机生成后写死**的，作用只有一个：防误触 ——
   必须原样输入才能启用「确认清除」。它不是安全边界（代码在本地、
   也不联网校验），所以不需要保密，忘记时改这一行重新生成即可。 */
const CLEAR_ALL_CODE = 'PJNH4F';

/** 本应用的全部本地数据都带这个前缀（账务 / 预算 / 主题 / 语言 / 存钱） */
const LS_PREFIX = 'ledger_v2_';

/** 打开清除确认层：每次都从空白输入开始，避免残留上一次的输入 */
function openWipe() {
  $('#wipeCode').value = '';
  $('#wipeCodeErr').hidden = true;
  $('#btnWipeConfirm').disabled = true;
  // 把安全码直接摆在弹层里：用户不必去别处找，仍然要自己敲一遍才算确认
  $('#wipeCodeShown').textContent = CLEAR_ALL_CODE;
  openSheet('sheetWipe');
}

/** 关闭并复位（✕ / 遮罩 / 取消 都走这里） */
function closeWipe() {
  $('#wipeCode').value = '';
  $('#wipeCodeErr').hidden = true;
  $('#btnWipeConfirm').disabled = true;
  closeSheet('sheetWipe');
}

/** 输入即校验：只有完全匹配（忽略大小写与首尾空格）才启用确认按钮 */
function syncWipeGate() {
  const ok = $('#wipeCode').value.trim().toUpperCase() === CLEAR_ALL_CODE;
  $('#btnWipeConfirm').disabled = !ok;
  // 一开始编辑就收起上次的错误提示，不要让它一直杵在那儿
  $('#wipeCodeErr').hidden = true;
}

/** 真正执行：点按钮与回车键都走这里，保证两条入口的校验完全一致 */
function confirmWipe() {
  // 双保险：按钮虽然被禁用住，这里再校验一次，避免仅靠 UI 状态
  if ($('#wipeCode').value.trim().toUpperCase() !== CLEAR_ALL_CODE) {
    $('#wipeCodeErr').hidden = false;
    $('#btnWipeConfirm').disabled = true;
    return;
  }
  // ⚠️ wipeAllData() 透传 Store.clearAll() 的三态返回。
  //    'inconsistent'（回滚也失败）绝不能被当成成功 —— 旧写法 `if (!wipeAllData())`
  //    对 truthy 的 'inconsistent' 会放行并 reload，用户以为清干净了。
  const wiped = wipeAllData();
  if (wiped !== true) {
    toast(wiped === 'inconsistent'
      ? t('数据一致性错误') + '：' + t('数据不一致：部分数据可能残留在旧状态，请立即导出备份，切勿继续记账。')
      : t('保存失败，数据未写入'));
    return;
  }
  $('#btnWipeConfirm').disabled = true;    // 重载前先锁住，避免连点重复执行
  toast(t('已清除全部数据，正在重新载入'));
  // 清完必须整页重载：Store / Theme / Savings 的内存状态都要回到初始值，
  // 只删 localStorage 不重载，界面会继续显示旧数据（假象）。
  setTimeout(() => location.reload(), 500);
}

/** 清空本应用的全部本地数据，返回是否成功。
    分两步，缺一不可：
      ① 按前缀删掉所有 key（账务 / 预算 / 主题 / 语言 / 存钱，将来新增也自动覆盖）
      ② 再让 Store 写回**空账本 + 默认项目**
         —— 只删 key 的话，下次启动 init() 会把示例数据重新灌回来
            （800+ 条），用户会以为清空没生效。
    非本应用的 key（前缀不同）一律不碰。 */
function wipeAllData() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.indexOf(LS_PREFIX) === 0) keys.push(k);
  }
  keys.forEach(k => localStorage.removeItem(k));
  return Store.clearAll();          // 写盘失败返回 false，内存已回滚
}

/* ---------- 事件绑定（设置面板） ---------- */
function bindSettingsEvents() {
  // 顶栏 ⋮ 按钮改绑「更多菜单」（见 bindSavingsEvents），
  // 设置入口挪进菜单里，由菜单行调 openSettings()。

  // 主题预设
  $('#presetGrid').addEventListener('click', e => {
    const b = e.target.closest('[data-preset]');
    if (!b) return;
    // 写盘失败会返回 null（内部已回滚），必须让用户看见，不能只换界面却刷新回退。
    if (!Theme.applyPreset(b.dataset.preset)) toast(t('保存失败，数据未写入'));
  });

  // 外观模式：浅色 / 深色 / 跟随系统
  // 只调 Theme.patch，不在本文件复刻任何明暗推导逻辑。
  // patch 内部会 apply() → emit → renderSettings()，高亮自动跟上。
  $('#modeSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-tmode]');
    if (!b) return;
    // Theme.patch 写盘失败返回 null（内部已回滚 cfg），界面不该显示已切换
    if (!Theme.patch({ mode: b.dataset.tmode })) { toast(t('保存失败，数据未写入')); return; }
  });

  // 背景图：选择 / 移除
  const file = $('#fileBg');
  $('#btnPickBg').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    file.value = '';                       // 允许重复选同一个文件
    if (!f) return;
    const meta = $('#bgMeta');
    const old = meta.textContent;
    meta.textContent = t('图片处理中…');
    const r = await ThemeImage.fromFile(f);
    if (r.error) {
      meta.textContent = old;
      // 失败原因要分清，否则用户只会以为 App 坏了：
      //   bad-type     → 格式不支持（能说清具体支持哪些）
      //   no-file      → 没选到文件
      //   read/decode  → 文件损坏或浏览器解不开
      if (r.error === 'bad-type')      toast(t('图片格式不支持'));
      else if (r.error === 'no-file')  toast(t('没有选择图片'));
      else if (r.error === 'decode-fail') toast(t('图片已损坏，无法读取'));
      else                             toast(t('图片读取失败'));
      return;
    }
    const set = Theme.setImage(r.dataUrl, { id: 'bg', mime: r.mime, w: r.w, h: r.h });
    if (!set.ok) {
      meta.textContent = old;
      // setImage 只会因 localStorage 配额失败。这里能给出确切数字：
      // 压缩后的实际大小 + 当前已占用，所以提示不带猜测的 MB 上限。
      if (set.error === 'quota') {
        toast(t('图片过大，请换一张小一点的'));
        // meta 行用「{压缩后} · {已占用}」两个数字自解释，
        // 避免拼整句导致 i18n 匹配不到（中文原文即 key 的机制要求整句可查）。
        meta.textContent = fmtBytes(r.bytes) + ' · ' + fmtBytes(Theme.usage().total);
      } else {
        toast(t('保存失败，请重试'));
      }
      return;
    }
    // ⚠️ Theme.patch 写盘失败返回 null（内部已回滚 cfg）
    if (!Theme.setAnalysis(r.analysis)) { toast(t('保存失败，数据未写入')); return; }
    toast(t('背景已更新'));
  });
  $('#btnClearBg').addEventListener('click', () => {
    if (!Theme.clearBackground()) { toast(t('保存失败，数据未写入')); return; }
    toast(t('背景已移除'));
  });

  // 四项微调：拖动即写，实时生效
  const live = (id, key) => {
    const el = $('#' + id);
    let raf = 0;
    el.addEventListener('input', () => {
      const v = Number(el.value);
      syncFill(el);                 // 先是视觉：填充段立刻跟随手指
      // 拖动过程用 rAF 合并，避免每像素都写一次 localStorage
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => { raf = 0; if (!Theme.setManual(key, v)) toast(t('保存失败，数据未写入')); });
    });
  };
  live('rngBlur',    'blur');
  live('rngOverlay', 'overlay');
  live('rngGlassO',  'glassOpacity');
  live('rngGlassS',  'glassStrength');

  // 语言
  $('#langSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-lang]');
    if (!b) return;
    switchLang(b.dataset.lang);
  });

  // 恢复默认外观（Theme.reset() 只重置外观 / 主题，绝不动账本、AI、桌宠与语言）
  $('#btnThemeReset').addEventListener('click', () => {
    if (!Theme.reset()) { toast(t('保存失败，数据未写入')); return; }
    toast(t('已恢复默认外观'));
  });

  // 危险区：一键清除所有数据（独立入口 → 红警告 → 安全码 → 才允许确认）
  $('#btnWipeAll').addEventListener('click', openWipe);

  // AI 与隐私（阶段 1.5）：查看说明 / 同意启用 / 撤回 —— 纯本地，不涉及真实网络
  // 阶段 V1 新增：设置内通往「AI 助手页 · 模型与连接」的入口。
  // ⚠️ 只做导航 —— 不在设置里复制第二份地址 / 模型 / 密钥状态，
  //    也不发起任何请求（与 ai-pet.js 的连接行动条同一套做法）。
  $('#btnAiConnGo').addEventListener('click', () => {
    go('ai');
    setTimeout(() => {
      const card = document.getElementById('aiConnCard');
      if (card && card.scrollIntoView) card.scrollIntoView({ block: 'start' });
    }, 350);
  });
  $('#btnAiNotice').addEventListener('click', openPrivacy);
  $('#btnAiRevoke').addEventListener('click', aiRevoke);
  $('#btnAiGrant').addEventListener('click', aiGrant);
  $('#aiAgreeChk').addEventListener('change', syncAiGrantGate);
  $('#btnAiRevokeOk').addEventListener('click', aiRevokeOk);
  $('#btnWipeCancel').addEventListener('click', closeWipe);
  $('#wipeCode').addEventListener('input', syncWipeGate);
  // 点 ✕ / 遮罩（带 data-close）时同样复位输入，别让下次打开还留着旧值
  $('#sheetWipe').addEventListener('click', e => {
    if (e.target.hasAttribute('data-close')) closeWipe();
  });
  $('#btnWipeConfirm').addEventListener('click', confirmWipe);
  // 键盘回车（含输入法「完成」键）等价于点确认 —— 只在已启用时生效
  $('#wipeCode').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !$('#btnWipeConfirm').disabled) {
      e.preventDefault();
      confirmWipe();
    }
  });

  // 主题任何变化都同步面板控件与背景图层
  Theme.onChange(() => {
    syncBgLayer();
    if (App.page === 'settings') renderSettings();
  });

  bindBackupEvents();
  bindSearchEvents();
  bindTrendEvents();
}

/* =========================================================
   AI 与隐私 · 授权 UI 行为（阶段 1.5 落地）
   ----------------------------------------------------------
   只读取 / 写入 ledger_v2_ai_consent，不发起任何网络请求。
   启用 ≠ 真发请求（阶段 0 仍是 mock / disabled）；这里只管理「用户同意态」。
   ========================================================= */

/** 打开隐私说明面板，并按当前授权态切换可见控件：
 *  - 未同意：显示勾选区 + 「同意并启用」（勾选前禁用），隐藏撤回相关
 *  - 已同意：显示撤回提示 + 「撤回同意」，隐藏勾选与启用
 *  说明版本升级（P9）时额外提示「请重新阅读并确认」。 */
function openPrivacy() {
  const granted = aiConsentState(aiConsentGet()) === 'granted';
  const agreeRow = $('#aiAgreeRow');
  const agreeChk = $('#aiAgreeChk');
  const grantBtn = $('#btnAiGrant');
  const revokeOk = $('#btnAiRevokeOk');
  const revokeHint = $('#aiRevokeHint');
  const reconfirm = $('#aiReconfirmHint');

  if (granted) {
    if (agreeRow) agreeRow.hidden = true;
    if (grantBtn) grantBtn.hidden = true;
    if (revokeHint) revokeHint.hidden = false;
    if (revokeOk) revokeOk.hidden = false;
  } else {
    if (agreeRow) agreeRow.hidden = false;
    if (grantBtn) { grantBtn.hidden = false; grantBtn.disabled = true; }
    if (revokeHint) revokeHint.hidden = true;
    if (revokeOk) revokeOk.hidden = true;
    if (agreeChk) agreeChk.checked = false;
  }
  if (reconfirm) reconfirm.hidden = !aiConsentNeedsReconfirm();

  openSheet('sheetPrivacy');
}

/** 勾选状态 ↔ 「同意并启用」可用性（默认不勾选，不得预勾选） */
function syncAiGrantGate() {
  const chk = $('#aiAgreeChk');
  const btn = $('#btnAiGrant');
  if (chk && btn) btn.disabled = !chk.checked;
}

/** 同意并启用：必须勾选（双保险），写入 granted 后刷新设置并关闭面板 */
function aiGrant() {
  const chk = $('#aiAgreeChk');
  if (!chk || !chk.checked) return;
  const r = aiConsentGrant();
  if (!r) { toast(t('保存失败，数据未写入')); return; }
  toast(t('已启用 AI（本地汇总可发送）'));
  renderSettings();
  if (window.AiPet) AiPet.onConsentChange();
  if (App.page === 'ai') renderAi();          // 授权后 AI 助手页立即切换为可用
  closeSheet('sheetPrivacy');
}

/** 设置分组里的「关闭 AI / 撤回同意」：两连击确认，防误触 */
let aiRevokeArmed = false;
let aiRevokeTimer = 0;
function aiRevoke() {
  const btn = $('#btnAiRevoke');
  if (!aiRevokeArmed) {
    aiRevokeArmed = true;
    btn.dataset._lbl = btn.textContent;
    btn.textContent = t('确认撤回？');
    btn.classList.add('is-armed');
    clearTimeout(aiRevokeTimer);
    aiRevokeTimer = setTimeout(() => {
      if (aiRevokeArmed) {
        aiRevokeArmed = false;
        btn.textContent = btn.dataset._lbl || t('关闭 AI / 撤回同意');
        btn.classList.remove('is-armed');
      }
    }, 3000);
    return;
  }
  aiRevokeArmed = false;
  btn.classList.remove('is-armed');
  btn.textContent = btn.dataset._lbl || t('关闭 AI / 撤回同意');
  executeRevoke();
}

/** 隐私面板内的「撤回同意」：已进入明确的授权上下文，单击执行 */
function aiRevokeOk() {
  executeRevoke();
  closeSheet('sheetPrivacy');
}

function executeRevoke() {
  const r = aiConsentRevoke();
  if (!r) { toast(t('保存失败，数据未写入')); return; }
  toast(t('已撤回 AI 授权，不再发送数据'));
  renderSettings();
  if (window.AiPet) AiPet.onConsentChange();
  if (App.page === 'ai') renderAi();          // 撤回后 AI 助手页立即回到锁定态
}

/** 校验错误码 → 用户能懂的一句话。
 *  用函数而不是 const 对象：函数声明会提升，bindBackupEvents() 在
 *  文件更靠前的位置调用它，const 会撞暂时性死区（TDZ）。 */
function BK_ERR_TEXT() {
  return {
  'empty': '文件是空的',
  'bad-json': '不是有效的 JSON 文件',
  'not-object': '文件结构不对',
  'bad-format': '不是本应用的备份文件',
  'bad-version': '备份版本无法识别',
  'future-version': '备份来自更新的版本，请先升级应用',
  'bad-records': '流水数据损坏',
  'bad-projects': '项目数据损坏',
  'bad-record': '有流水记录格式不对',
  'bad-project': '有项目格式不对',
  'dangling-project': '流水指向了不存在的项目',
  'too-many-records': '记录条数超出上限',
  'bad-budgets': '预算数据损坏',
  'bad-budget-period': '预算周期无法识别',
  'bad-budget-slot': '预算配置损坏',
  'bad-budget-total': '预算金额格式不对',
  'bad-budget-meta': '预算时间戳损坏',
  'bad-theme': '主题数据损坏',
  'bad-theme-preset': '主题预设无法识别',
  'bad-theme-mode': '主题模式无法识别',
  'bad-theme-num': '主题参数格式不对',
  'bad-theme-image': '背景图数据损坏',
  'quota': '浏览器存储空间不足',
  'bad-shape': '文件结构不完整',
  'rollback-failed': '恢复失败，数据可能已被部分修改，请重新导入'
};
}

/* =========================================================
   数据导入 / 导出（UI 层：只做「触发 → 读文件 → 确认 → 调 API」）
   真正的序列化 / 校验 / 提交全在 backup.js 里。
   ========================================================= */

/** 待确认的备份（解析并校验通过后才填进来，确认前绝不写任何数据） */
let pendingBackup = null;

function bindBackupEvents() {
  const meta = $('#bkMeta');

  /* ---- 导出 ---- */
  $('#btnExport').addEventListener('click', async () => {
    let doc;
    try { doc = bkExport(); }
    catch (e) { toast(t('导出失败，请重试')); return; }

    const text = JSON.stringify(doc, null, 2);
    // UTF-8 + BOM：Excel 打开 JSON 时不带 BOM 会乱码
    const json = '﻿' + text;
    const fileName = bkFileName();
    const s = doc.meta.counts;

    /* APK / 原生容器：走自有 BackupSave 插件（系统 ACTION_CREATE_DOCUMENT）。
       WebView 的 <a download> + blob: 在没有 setDownloadListener 的
       Android 上会被静默丢弃 —— UI 显示成功但磁盘上没有文件，
       用户会误以为有备份。所以这里只在拿到插件确认「已写入并关闭」
       之后才显示成功提示；取消和失败分别给明确反馈。 */
    const BS = window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.BackupSave;
    if (BS) {
      let r;
      try { r = await BS.save({ json: json, fileName: fileName }); }
      catch (e) { toast(t('导出失败，请重试')); return; }

      if (r && r.status === 'saved') {
        meta.textContent = t('已导出 {0} 条流水 · {1} 个项目',
                             s.records, s.projects);
        meta.hidden = false;
        toast(t('备份已导出'));
      } else if (r && r.status === 'cancelled') {
        toast(t('已取消导出'));
      } else {
        toast(t('导出失败，请重试'));
      }
      return;
    }

    /* 桌面浏览器回退：原有 <a download> 路径 */
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 立刻回收会让部分浏览器来不及取数据，延后一拍
    setTimeout(() => URL.revokeObjectURL(url), 2000);

    meta.textContent = t('已导出 {0} 条流水 · {1} 个项目',
                         s.records, s.projects);
    meta.hidden = false;
    toast(t('备份已导出'));
  });

  /* ---- 导入：选文件 → 解析 → 校验 → 弹确认 ---- */
  const file = $('#fileBackup');
  $('#btnImport').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    file.value = '';                        // 允许重复选同一个文件
    if (!f) return;
    meta.hidden = true;

    let text;
    try { text = await f.text(); }
    catch (e) { meta.textContent = t('文件读取失败'); meta.hidden = false; return; }

    // ⚠️ 校验失败就**什么都不做** —— 不改任何现有数据。
    const v = bkValidate(text);
    if (!v.ok) {
      meta.textContent = t((BK_ERR_TEXT())[v.error] || '备份文件无法识别');
      meta.hidden = false;
      toast(t('备份文件无法识别'));
      return;
    }

    // ⚠️ 预览只从**备份文件本身**取数（bkPreview 是纯函数），
    //    绝不读当前 localStorage —— 否则用户看到的是「现在有什么」
    //    而不是「文件里有什么」，预览就成了误导。
    //    此时仍然只是暂存，一个字节都还没写。
    pendingBackup = v.doc;
    const pv = bkPreview(v.doc);

    $('#bkSumVersion').textContent  = pv.version > 0 ? 'v' + pv.version : '—';
    $('#bkSumTime2').textContent   = fmtDateTime(pv.exportedAt);
    $('#bkSumRecords').textContent  = pv.records;
    $('#bkSumProjects').textContent = pv.projects;
    $('#bkSumBudgets').textContent  = pv.budgets;
    /* Phase 9 / F4：必须区分「文件里是空数组」和「文件里没有这个字段」——
     * 前者恢复后会把现有计划清空，后者会保留。显示 0 会让两者看起来一样。 */
    $('#bkSumSavings').textContent  = pv.hasSavings ? pv.savings : '—';
    // 明确显示「有 / 无」，而不是无背景时干脆不显示这一行 ——
    // 少一行会让用户以为「备份不支持背景图」。
    $('#bkSumImg').textContent = pv.hasThemeImage
      ? t('有')
      : (pv.themeImageCleared ? t('无（将清除）') : t('无（保留现有）'));

    /* 恢复确认提示（Phase 9 / F4）：
     * 旧文案「恢复后当前数据将被覆盖」与真实分支不符 ——
     * 备份里缺失的可选字段（savings / accounts / wallets / themeImage）
     * 是「保留现有」，不是「被覆盖」。这里按文件实际字段逐项说明。 */
    const keepNotes = [];
    if (!pv.hasSavings)  keepNotes.push(t('本备份不含存钱计划，恢复后保留本设备现有计划'));
    if (!pv.hasAccounts) keepNotes.push(t('本备份不含账户，恢复后保留本设备现有账户'));
    if (!pv.hasWallets)  keepNotes.push(t('本备份不含钱包，恢复后保留本设备现有钱包'));
    if (!pv.hasThemeImage && !pv.themeImageCleared) {
      keepNotes.push(t('本备份不含自定义背景，恢复后保留本设备现有背景'));
    }
    /* Phase 10 / P3-1：名称超长的计划恢复后会被截到 24 字。
     * 历史备份必须能导入（不能拒绝），但**不能一声不响地改名** ——
     * 在用户点「确认恢复」之前把这件事说清楚。 */
    if (pv.planNameCut > 0) {
      keepNotes.push(t('本备份有 {0} 个计划名称超过 24 字，恢复后将按 24 字截断', pv.planNameCut));
    }
    const baseNote = t('恢复后，流水 / 项目 / 预算 / 主题将按备份覆盖');
    $('#bkHint').textContent = keepNotes.length
      ? baseNote + '；' + keepNotes.join('；') + '。'
      : baseNote + '。';
    openSheet('sheetBackup');
  });

  /* ---- 确认恢复 ---- */
  $('#bkConfirm').addEventListener('click', () => {
    if (!pendingBackup) { closeSheet('sheetBackup'); return; }
    const r = bkRestore(pendingBackup);
    pendingBackup = null;
    closeSheet('sheetBackup');
    /* ⚠️ 2026-10-23 验收审计抓到（P1）：bkRestore 的失败有两种，
     *   旧写法一律提示「数据未改动」—— 但 rollback-failed 意味着
     *   **回滚本身也失败**，磁盘可能停在半新半旧，说「未改动」是
     *   事实性错误陈述，会让用户以为没事而继续记账。
     *   BK_ERR_TEXT() 里本有专门文案，这里按 error 分级使用。 */
    if (!r.ok) {
      if (r.error === 'rollback-failed') {
        toast(t('恢复失败，数据可能已被部分修改，请重新导入'));
        meta.textContent = t('恢复失败，数据可能已被部分修改，请重新导入');
        meta.hidden = false;
      } else {
        toast(t('恢复失败，数据未改动'));
      }
      return;
    }

    // 数据换了 → 整页重绘（账务 / 主题 / 背景层都要跟着变）
    go(App.page);
    renderScopeBar();
    syncBgLayer();
    if (App.page === 'settings') renderSettings();
    meta.textContent = t('已恢复 {0} 条流水',
                         (r.summary && r.summary.records) || 0);
    meta.hidden = false;
    toast(t('备份已恢复'));
  });

  // 取消恢复：丢掉暂存，并明确告诉用户「什么都没变」。
  // ⚠️ 静默关掉 sheet 会让人担心「刚才那一下是不是已经改了数据」。
  const cancelRestore = () => {
    pendingBackup = null;
    closeSheet('sheetBackup');
    meta.textContent = t('已取消恢复，数据未发生任何变化');
    meta.hidden = false;
    toast(t('数据未发生任何变化'));
  };
  $('#bkCancel').addEventListener('click', cancelRestore);

  // 关闭确认 sheet 时丢掉暂存，绝不留着下次误用
  $('#sheetBackup').addEventListener('click', e => {
    if (e.target.hasAttribute('data-close')) pendingBackup = null;
  });
}

/** 切换语言：写 localStorage → 刷新静态文案 → 重渲染当前页面 */
function switchLang(id) {
  if (typeof I18N === 'undefined') return;
  // ⚠️ I18N.set 写盘失败返回 null（内存已回滚），此时不能再重绘 ——
  //    否则界面显示英文、磁盘还是中文，刷新就回退。
  if (!I18N.set(id)) { toast(t('保存失败，数据未写入')); return; }
  I18N.apply(document);
  renderSettings();
  renderScopeBar();
  go(App.page);
  // go() 会重绘顶栏与页面，但不会动设置面板自身，这里补一次
  if (App.page === 'settings') renderSettings();
}

/* =========================================================
   事件绑定
   ========================================================= */
function bindEvents() {
  // 底部导航
  $$('.tab').forEach(t => t.addEventListener('click', () => {
    const g = t.dataset.go;
    if (!g) return;                       // 「更多」等纯控制按钮：不跳转
    if (g === 'add') { App.editId = null; App.form = blankForm(pickDefaultProject()); }
    closeNavStack();                      // 从堆叠区进入页面后自动收起
    go(g);
  }));

  // AI 助手（前端集成）：右上角 ⋮ 菜单全局可用；页面内交互在静态 HTML 上绑定一次
  $('#btnRight').addEventListener('click', openSvMenu);
  $('#menuAi').addEventListener('click', () => { closeSheet('sheetSvMenu'); go('ai'); });
  $('#aiSeg').addEventListener('click', e => {
    const b = e.target.closest('.seg__btn'); if (!b) return;
    aiSwitchPanel(b.dataset.ai);
  });
  $('#btnAiAnalyze').addEventListener('click', aiAnalyze);
  $('#btnAiSend').addEventListener('click', aiSendChat);
  $('#aiChatInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); aiSendChat(); }
  });
  $('#btnAiBookkeep').addEventListener('click', aiBookkeep);
  $('#btnAiGoAuth').addEventListener('click', openSettings);
  // 统一管理中心：预算测试 / 调试日志 / 隐私与权限（元素可能不存在时优雅跳过）
  const btnBudget = $('#btnAiBudget'); if (btnBudget) btnBudget.addEventListener('click', aiBudgetTest);
  const btnLogR = $('#btnAiLogRefresh'); if (btnLogR) btnLogR.addEventListener('click', aiRenderLog);
  const btnLogC = $('#btnAiLogClear'); if (btnLogC) btnLogC.addEventListener('click', () => {
    if (typeof aiDebugClear === 'function') aiDebugClear();
    aiRenderLog();
  });
  const btnPriv2 = $('#btnAiPrivacy2'); if (btnPriv2) btnPriv2.addEventListener('click', openPrivacy);
  const btnGoSet = $('#btnAiGoSettings'); if (btnGoSet) btnGoSet.addEventListener('click', openSettings);
  // 模型与连接（真实模型接口）：保存配置 / 测试连接 / 清除密钥
  const btnConnS = $('#btnAiConnSave');  if (btnConnS) btnConnS.addEventListener('click', aiConnSave);
  const btnConnT = $('#btnAiConnTest');  if (btnConnT) btnConnT.addEventListener('click', aiConnTest);
  const btnConnC = $('#btnAiConnClear'); if (btnConnC) btnConnC.addEventListener('click', aiConnClearKey);
  const keyInput = $('#aiConnKeyInput'); if (keyInput) keyInput.addEventListener('input', aiConnUpdateTestBtn);

  // 顶栏：与系统返回键共用统一入口（Phase 3）
  $('#btnMenu').addEventListener('click', () => { handleBack('ui'); });

  // 作用域切换
  $('#scopeChips').addEventListener('click', e => {
    const b = e.target.closest('.scopechip'); if (!b) return;
    App.scope = b.dataset.scope;
    renderScopeBar();
    if (App.page === 'stats') renderStats(); else renderHome();
  });

  /* ---------- 预算 ---------- */

  // 项目页入口 → 预算页
  const entry = $('#entryBudget');
  entry.addEventListener('click', () => go('budget'));
  entry.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go('budget'); }
  });

  // 页面周期切换（周/月/年）
  $('#budgetSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-bp]'); if (!b) return;
    App.budgetType = b.dataset.bp;
    renderBudget();
  });

  // Modal 周期切换：切换后要重新回填另一周期的预算值
  $('#bsSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-bp]'); if (!b) return;
    App.budgetType = b.dataset.bp;
    openBudgetSheet();
    renderBudget();
  });

  $('#btnBudgetSet').addEventListener('click', openBudgetSheet);

  // 首页预算卡：只读，点击进预算页
  $('#hBudgetCard').addEventListener('click', () => go('budget'));

  // 复盘弹窗
  $('#rvAck').addEventListener('click', ackReview);
  $('#rvGoBill').addEventListener('click', gotoPrevBills);
  $('#bCancel').addEventListener('click', () => closeSheet('sheetBudget'));

  $('#bSave').addEventListener('click', () => {
    const type = App.budgetType;
    const patch = { total: null, cats: {} };

    // 总预算
    const r0 = checkBudgetAmount($('#bInTotal').value);
    if (!r0.ok) { toast(r0.msg); $('#bInTotal').focus(); return; }
    patch.total = r0.value;

    // 分类预算：逐项校验，任何一项非法就整体拒绝，避免写进半份配置
    const inputs = $$('#bCatSet .bcatset__in');
    for (const el of inputs) {
      const r = checkBudgetAmount(el.value);
      if (!r.ok) { toast(r.msg); el.focus(); return; }
      // ⚠️ 真实缺陷修复（2026-10-26 Phase 4.5B / Bug A-1）：
      //    原先只有「>0」才把 key 写进 patch.cats，留空或填 0 的 key 直接缺席，
      //    数据层 budget.js 那句 `raw === null → delete` 永远走不到
      //    ⇒ 用户「清空输入框」想取消分类预算，结果一分钱都没取消掉、
      //      重开弹层还回填原值。现在一律显式传 null，把取消通路接上。
      //    （r.value === null = 留空；0 或负一律按取消处理。）
      patch.cats[el.dataset.cat] = (r.value !== null && r.value > 0) ? r.value : null;
    }

    // ⚠️ Budget.set 写盘失败返回 null（内部已回滚 cfg）
    if (!Budget.set(type, patch)) { toast(t('保存失败，数据未写入')); return; }
    closeSheet('sheetBudget');
    renderBudget();
    if (App.page === 'proj') renderProj();   // 入口副标题同步
    toast(t('预算已保存'));
  });

  // 首页
  $('#filterChips').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    App.filter = b.dataset.filter;
    $$('#filterChips .chip').forEach(c => c.classList.toggle('is-active', c === b));
    renderHome();
  });
  $('#monthPrev').addEventListener('click', () => { App.homeMonth = shiftMonth(App.homeMonth, -1); renderHome(); });
  $('#monthNext').addEventListener('click', () => { App.homeMonth = shiftMonth(App.homeMonth, 1); renderHome(); });
  $('#billList').addEventListener('click', e => {
    const row = e.target.closest('.row'); if (!row) return;
    openEdit(row.dataset.id);
  });

  // 记一笔
  $('#typeSeg').addEventListener('click', e => {
    const b = e.target.closest('.seg__btn'); if (!b) return;
    App.form.type = b.dataset.type;
    App.form.catId = CATS[App.form.type][0].id;
    renderAdd();
  });
  $('#catGrid').addEventListener('click', e => {
    const b = e.target.closest('.cat'); if (!b) return;
    App.form.catId = b.dataset.cat;
    renderAdd();
  });
  $('#dateChips').addEventListener('click', e => {
    const b = e.target.closest('.datechip'); if (!b) return;
    App.form.date = ymd(new Date(Date.now() - Number(b.dataset.day) * 86400000));
    renderAdd();
  });

  const dp = $('#datePick');
  $('#btnCal').addEventListener('click', () => {
    if (dp.showPicker) { try { dp.showPicker(); return; } catch (err) {} }
    dp.style.display = 'block'; dp.click(); dp.style.display = 'none';
  });
  dp.addEventListener('change', () => { if (dp.value) { App.form.date = dp.value; renderAdd(); } });

  $('#noteInput').addEventListener('input', e => { App.form.note = e.target.value; });
  $('.pad__grid').addEventListener('click', e => {
    const b = e.target.closest('.pad__key'); if (!b) return;
    padInput(b.dataset.key);
  });
  $('#btnSave').addEventListener('click', saveRecord);

  // 归属项目
  $('#ownerCard').addEventListener('click', openOwnerSheet);
  $('#ownerOptions').addEventListener('click', e => {
    const b = e.target.closest('[data-pick]'); if (!b) return;
    const pid = b.dataset.pick;
    App.form.projectId = pid;
    App.form.excludeFromTotal = false;   // 换项目后重置单笔排除
    closeSheet('sheetOwner');
    renderAdd();
  });

  // 单笔排除总账
  $('#exclSwitch').addEventListener('click', e => {
    e.stopPropagation();
    App.form.excludeFromTotal = !App.form.excludeFromTotal;
    renderAdd();
  });

  $('#btnDelete').addEventListener('click', () => {
    if (!App.editId || !confirm(t('删除这条记录？'))) return;
    if (!Store.remove(App.editId)) { toast(t('保存失败，数据未写入')); return; }
    App.editId = null;
    App.form = blankForm(pickDefaultProject());
    go('home');
    toast(t('已删除'));
  });

  // 统计
  $('#statTypeChips').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    App.statType = b.dataset.stype;
    renderStats();
  });
  $('#sPrev').addEventListener('click', () => { App.statMonth = shiftMonth(App.statMonth, -1); renderStats(); });
  $('#sNext').addEventListener('click', () => { App.statMonth = shiftMonth(App.statMonth, 1); renderStats(); });

  // 项目页
  $('#btnNewProject').addEventListener('click', () => openProjSheet(null));
  $('#projList').addEventListener('click', e => {
    const row = e.target.closest('.projrow'); if (!row) return;
    openProjSheet(row.dataset.proj);
  });

  // 总账页
  $('#tPrev').addEventListener('click', () => { App.homeMonth = shiftMonth(App.homeMonth, -1); renderTotal(); });
  $('#tNext').addEventListener('click', () => { App.homeMonth = shiftMonth(App.homeMonth, 1); renderTotal(); });
  $('#feedinList').addEventListener('click', e => {
    const li = e.target.closest('[data-goscope]'); if (!li) return;
    App.scope = li.dataset.goscope;
    renderScopeBar();
    go('home');
  });
  $('#btnReset').addEventListener('click', () => {
    if (!confirm(t('重置为模拟数据？当前所有记录将被覆盖。'))) return;
    // ⚠️ Store.reset() 是三态返回：true / false / 'inconsistent'。
    //    'inconsistent' 是**回滚也失败**的严重状态（磁盘可能半新半旧），
    //    旧写法 `if (!Store.reset())` 会把它当成功 —— 绝不允许。
    const rst = Store.reset();
    if (rst !== true) {
      toast(rst === 'inconsistent'
        ? t('数据一致性错误') + '：' + t('数据不一致：部分数据可能残留在旧状态，请立即导出备份，切勿继续记账。')
        : t('保存失败，数据未写入'));
      return;
    }
    App.scope = 'total';
    renderScopeBar();
    go(App.page);
    toast(t('已重置'));
  });

  // 项目表单
  $('#pName').addEventListener('input', e => { projDraft.name = e.target.value; });
  $('#pDesc').addEventListener('input', e => { projDraft.desc = e.target.value; });
  $('#pIcons').addEventListener('click', e => {
    const b = e.target.closest('[data-emoji]'); if (!b) return;
    projDraft.icon = b.dataset.emoji;
    $$('#pIcons .emoji').forEach(x => x.classList.toggle('is-active', x === b));
  });
  $('#pColors').addEventListener('click', e => {
    const b = e.target.closest('[data-color]'); if (!b) return;
    projDraft.color = b.dataset.color;
    $$('#pColors .colorsw').forEach(x => x.classList.toggle('is-active', x === b));
  });
  $('#pIncTotal').addEventListener('click', e => {
    projDraft.includeInTotal = !projDraft.includeInTotal;
    e.currentTarget.classList.toggle('is-on', projDraft.includeInTotal);
    e.currentTarget.setAttribute('aria-checked', String(projDraft.includeInTotal));
  });
  /* Phase 11：项目详情（跨月余额 + 关联计划） */
  $('#pDetail').addEventListener('click', () => {
    if (editingProjId) openProjDetail(editingProjId);
  });
  $('#pdBody').addEventListener('click', e => {
    const mv = e.target.closest('[data-pdmove]');
    if (mv) {
      projDetailMonth = shiftMonth(projDetailMonth || curMonth(), parseInt(mv.dataset.pdmove, 10));
      renderProjDetail();
      return;
    }
    const op = e.target.closest('[data-svopen]');
    if (op) { svOpenPlan(op.dataset.svopen); return; }
    if (e.target.closest('[data-pdedit]')) {
      const id = projDetailId;
      closeSheet('sheetProjDetail');
      if (id) openProjSheet(id);
      return;
    }
  });
  $('#pSave').addEventListener('click', () => {
    const name = (projDraft.name || '').trim();
    if (!name) { toast(t('给项目起个名字')); return; }
    const balRaw = ($('#pInitialBalance').value || '').trim();
    const dateRaw = ($('#pInitialDate').value || '').trim();
    const hasB = balRaw !== '', hasD = dateRaw !== '';
    if (hasB !== hasD) { toast(t('初始余额与生效日期需同时填写或同时留空')); return; }

    let opening = null;
    if (hasB) {
      opening = { initialBalance: Number(balRaw), initialBalanceDate: dateRaw };
      const verr = Store.validateOpeningPatch(opening);
      if (verr) {
        toast(verr === 'bad-date' ? t('生效日期必须是有效的 YYYY-MM-DD') : t('初始余额必须是数字'));
        return;
      }
    }

    const base = {
      name, desc: (projDraft.desc || '').trim(), icon: projDraft.icon,
      color: projDraft.color, includeInTotal: projDraft.includeInTotal
    };
    if (editingProjId) {
      const cur = Store.project(editingProjId);
      const wasConfirmed = Store.projectOpeningState(cur) === 'confirmed';
      /* 未确认项目保持留空 → 不写任何初始余额字段 */
      const patch = Object.assign({}, base,
        opening ? opening : ((hasB || hasD) ? {} : (wasConfirmed
          ? { initialBalance: null, initialBalanceDate: null } : {})));
      if (opening) {
        const impact = Store.openingImpact(editingProjId, opening);
        if (!impact || impact.error) { toast(t('初始余额设置无效')); return; }
        if (!confirm(t('修改后会影响 {0} 个月的历史余额，生效日前 {1} 笔流水将不计入余额。确认保存？',
          impact.months, impact.excluded))) return;
      } else if (wasConfirmed && !confirm(t('将清除初始余额确认状态，历史余额恢复按 0 + 全部流水计算。确认？'))) {
        return;
      }
      if (!Store.updateProject(editingProjId, patch)) { toast(t('保存失败，数据未写入')); return; }
      toast(t('已保存'));
    } else {
      const np = Store.createProject(opening ? Object.assign({}, base, opening) : base);
      if (!np) { toast(t('保存失败，数据未写入')); return; }
      App.scope = np.id;
      toast(t('项目已创建'));
    }
    closeSheet('sheetProj');
    renderScopeBar();
    renderProj();
  });
  $('#pDelete').addEventListener('click', () => {
    if (!editingProjId) return;
    const p = Store.project(editingProjId);
    if (!p) return;
    const n = Store.projectCount(editingProjId);
    if (!confirm(t('删除项目「{0}」？其中 {1} 笔记录会移回「日常」账本。', p.name, n))) return;
    if (Store.removeProject(editingProjId) === null) {
      if (Store.removeError === 'rollback-failed') {
        document.body.inert = true;
        alert(t('项目删除未能恢复，请重新打开应用后重试。'));
        location.reload();
        return;
      }
      /* 重复项目 id 属于数据异常：说清楚「为什么不让删」，
       * 否则用户只会看到通用的「保存失败」而反复点（Phase 9-B / A2）。 */
      toast(Store.removeError === 'dup-project-id'
        ? t('存在重复的项目 ID，已拒绝删除（数据未改变）')
        : t('保存失败，数据未写入'));
      return;
    }
    if (App.scope === editingProjId) App.scope = 'total';
    closeSheet('sheetProj');
    renderScopeBar();
    renderProj();
    toast(t('项目已删除'));
  });
}

/** 进入记一笔页时的默认归属：当前作用域若是项目就归它，否则日常 */
function pickDefaultProject() {
  return Store.project(App.scope) ? App.scope : 'daily';
}

/* =========================================================
   我的钱包（多账户资产）
   ------------------------------------------------------------
   · 数据真值：Store.accounts（key: ledger_v2_accounts）+ Store.records。
     余额与汇总**一律调 js/wallet.js 的纯函数**（Wallet.totals / Wallet.balanceOf），
     本模块绝不自带第二套余额算法。
   · 写操作统一检查 Store 返回值，三态分别处理：
       true / 对象   → 成功：关弹层 + 刷新 + 成功提示
       false / null  → 校验不过或写盘失败：明确 toast，弹层不关，不假装成功
       'inconsistent'→ 数据一致性错误：专属严重提示，立即停止后续操作
   · 停用账户仍计入汇总（钱不会因停用消失），但不再出现在任何新流水选择器里。
   ========================================================= */

/** 渠道 → 图标。内置渠道是持久契约，只增不改。 */
const W_PROVIDER_ICO = { alipay: '💙', wechat: '💬', bank: '🏦', jd: '🧾', custom: '👛' };
/** 渠道 → 展示名（中文原文即 i18n key） */
const W_PROVIDER_NAME = { alipay: '支付宝', wechat: '微信', bank: '银行卡', jd: '京东白条', custom: '自定义账户' };

function wAccIco(a) { return (a && W_PROVIDER_ICO[a.provider]) || '👛'; }
function wAccKindTag(a) { return a && a.kind === 'debt' ? t('负债') : t('资产'); }
/** 账户被多少条流水引用（accountId / fromAccountId / toAccountId 任一命中） */
function wAccFlowCount(id) {
  return Store.records.filter(r => r &&
    (r.accountId === id || r.fromAccountId === id || r.toAccountId === id)).length;
}
/** 未停用的资产 / 负债账户 —— 一切「新流水可选账户」的唯一来源 */
function wLiveAssets() { return Store.accounts.filter(a => a && !a.archived && a.kind !== 'debt'); }
function wLiveDebts()  { return Store.accounts.filter(a => a && !a.archived && a.kind === 'debt'); }

/**
 * 流水列表里 transfer / repay 的展示元信息。
 * 返回 null 表示普通收支（走原分类表）。**绝不让资金流水套用普通分类** ——
 * 否则「转账」会显示成「其他 📌」，用户根本认不出自己转了一笔钱。
 */
function wFlowMeta(r) {
  if (!r) return null;
  if (r.type === 'transfer') return { icon: '⇄', name: t('转账'), color: 'rgb(var(--theme-accent-tint) / .12)' };
  if (r.type === 'repay')    return { icon: '↩', name: t('还款'), color: 'rgb(var(--theme-expense-tint) / .12)' };
  return null;
}

/** 「转出 → 转入」账户名。账户名是用户数据，必须转义。 */
function wFlowAccText(r) {
  const f = Store.account(r.fromAccountId);
  const to = Store.account(r.toAccountId);
  const fn = f ? f.name : t('未关联账户');
  const tn = to ? to.name : t('未关联账户');
  return escHtml(fn) + ' → ' + escHtml(tn);
}

/** 钱包页：三数汇总 + 账户列表 + 操作入口可用性 */
function renderWallet() {
  if (!walletIsUnlocked()) return;   // PIN 未解锁：绝不渲染账户金额

  // 汇总：全部由 wallet.js 现算（含停用账户），UI 不做任何加减
  const tt = (window.Wallet && typeof Wallet.totals === 'function')
    ? Wallet.totals(Store.accounts, Store.records)
    : { asset: 0, debt: 0, net: 0 };
  $('#wNet').textContent   = money(tt.net);
  $('#wAsset').textContent = money(tt.asset);
  $('#wDebt').textContent  = money(tt.debt);

  const list = $('#wAccList');
  const empty = $('#wEmpty');
  if (!Store.accounts.length) {
    list.innerHTML = '';
    empty.hidden = false;
  } else {
    empty.hidden = true;
    // 资产在前、负债在后；同组内保持创建顺序（列表稳定，不跳动）
    const sorted = Store.accounts.slice().sort((x, y) =>
      (x.kind === 'debt' ? 1 : 0) - (y.kind === 'debt' ? 1 : 0));
    list.innerHTML = sorted.map(a => {
      const bal = (window.Wallet && typeof Wallet.balanceOf === 'function')
        ? Wallet.balanceOf(a, Store.records) : 0;
      const isDebt = a.kind === 'debt';
      const tags = '<span class="wrow__tag' + (isDebt ? ' wrow__tag--debt' : '') + '">' + wAccKindTag(a) + '</span>'
        + (a.archived ? '<span class="wrow__tag wrow__tag--off">' + t('已停用') + '</span>' : '');
      return '<div class="wrow" data-acc="' + escHtml(a.id) + '">'
        + '<div class="wrow__ico" style="background:rgb(var(--theme-accent-tint) / .10)">' + wAccIco(a) + '</div>'
        + '<div class="wrow__body">'
        + '<div class="wrow__name">' + escHtml(a.name) + tags + '</div>'
        + '<div class="wrow__meta">' + t(W_PROVIDER_NAME[a.provider] || '自定义账户')
        + ' · ' + t('{0} 笔关联', wAccFlowCount(a.id)) + '</div>'
        + '</div>'
        + '<div class="wrow__nums"><div class="wrow__bal' + (isDebt ? ' wrow__bal--debt' : '') + '">'
        + money(bal) + '</div></div>'
        + '</div>';
    }).join('');
  }

  // 互转需要 ≥2 个可用资产账户；还款需要 ≥1 资产 + ≥1 负债。
  // 不够就禁用入口 —— 不制造「打开却选不出东西」的空表单。
  const tf = $('.wact[data-wact="transfer"]');
  const rp = $('.wact[data-wact="repay"]');
  if (tf) tf.disabled = wLiveAssets().length < 2;
  if (rp) rp.disabled = wLiveAssets().length < 1 || wLiveDebts().length < 1;
}

/* ---------- 账户弹层（新建 / 编辑） ---------- */
let editingAccId = null;
let accDraft = null;

function openWalletAccSheet(id) {
  if (!walletIsUnlocked()) { requireWalletUnlock(() => openWalletAccSheet(id)); return; }

  editingAccId = id || null;
  const a = id ? Store.account(id) : null;
  accDraft = {
    name: a ? a.name : '',
    kind: a ? a.kind : 'asset',
    provider: a ? a.provider : 'custom',
    openingBalance: a ? String(a.openingBalance) : '0'
  };

  $('#wAccTitle').textContent = a ? t('编辑账户') : t('新建账户');
  $('#wAccName').value = accDraft.name;
  $('#wAccProvider').value = accDraft.provider;
  $('#wAccOb').value = accDraft.openingBalance;
  // kind 建仓后不可改（Store.updateAccount 也禁止）——编辑态直接禁掉，不给假希望
  $$('#wAccKind .seg__btn').forEach(b => {
    const on = b.dataset.akind === accDraft.kind;
    b.classList.toggle('is-active', on);
    b.disabled = !!a;
  });
  $('#wAccKindHint').hidden = !!a;
  $('#wAccSave').textContent = a ? t('保存修改') : t('创建账户');
  const arch = $('#wAccArchive');
  arch.hidden = !a;
  if (a) arch.textContent = a.archived ? t('恢复启用') : t('停用账户');
  $('#wAccDelete').hidden = !a;
  openSheet('sheetWalletAcc');
}

function saveWalletAcc() {
  const name = (accDraft.name || '').trim();
  if (!name) { toast(t('给账户起个名字')); return; }
  // 初始余额：非负、最多两位小数（与 Store._normAmt 同口径；这里先拦是为了给准信）
  const obRaw = String(accDraft.openingBalance === undefined ? '' : accDraft.openingBalance).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(obRaw)) { toast(t('初始余额只能填数字，最多两位小数')); return; }
  const ob = Math.round(Number(obRaw) * 100) / 100;

  if (editingAccId) {
    // updateAccount 失败 = 写盘失败（内存已回滚），绝不能提示已保存
    if (!Store.updateAccount(editingAccId, {
      name: name, provider: accDraft.provider, openingBalance: ob
    })) { toast(t('保存失败，数据未写入')); return; }
    toast(t('账户已保存'));
  } else {
    if (!Store.createAccount({
      name: name, kind: accDraft.kind, provider: accDraft.provider, openingBalance: ob
    })) { toast(t('保存失败，数据未写入')); return; }
    toast(t('账户已创建'));
  }
  closeSheet('sheetWalletAcc');
  renderWallet();
}

function archiveWalletAcc() {
  if (!editingAccId) return;
  const a = Store.account(editingAccId);
  if (!a) return;
  if (a.archived) {
    if (!Store.updateAccount(editingAccId, { archived: false })) { toast(t('保存失败，数据未写入')); return; }
    toast(t('已恢复启用'));
  } else {
    if (!confirm(t('确认停用该账户？') + '\n' + t('停用后不再接受新流水，历史流水仍计入汇总。'))) {
      toast(t('操作取消')); return;
    }
    if (!Store.archiveAccount(editingAccId)) { toast(t('保存失败，数据未写入')); return; }
    toast(t('已停用该账户'));
  }
  closeSheet('sheetWalletAcc');
  renderWallet();
}

function deleteWalletAcc() {
  if (!editingAccId) return;
  const a = Store.account(editingAccId);
  if (!a) return;
  // 有流水 → 明确拒绝（Store.removeAccount 也会拒，但这里先拦能给出准确原因）
  if (wAccFlowCount(editingAccId) > 0) { toast(t('账户存在流水不能删除')); return; }
  if (!confirm(t('确认删除该账户？其中的历史流水会保留，但账户将不再显示。'))) {
    toast(t('操作取消')); return;
  }
  if (!Store.removeAccount(editingAccId)) { toast(t('保存失败，数据未写入')); return; }
  closeSheet('sheetWalletAcc');
  renderWallet();
  toast(t('账户已删除'));
}

/* ---------- 账户互转（资产 → 资产） ---------- */
let editingTfId = null;
/* 提交中守卫：转账/还款是同步写入，成功后才关弹层。快速连点（或同一 tick 重复调用）
   会重复写入流水造成重复扣款。写入是同步的，故用"打开弹层时解锁、提交后置锁"的语义：
   一次打开只允许成功提交一次，下一次合法操作必须先重新打开弹层。 */
let tfSaving = false, rpSaving = false;

function openWalletTransferSheet(id) {
  if (!walletIsUnlocked()) { requireWalletUnlock(() => openWalletTransferSheet(id)); return; }

  tfSaving = false;
  editingTfId = id || null;
  const r = id ? Store.get(id) : null;
  const assets = wLiveAssets();
  const opts = assets.map(a =>
    '<option value="' + escHtml(a.id) + '">' + escHtml(a.name) + '</option>').join('');
  $('#wTfFrom').innerHTML = opts;
  $('#wTfTo').innerHTML = opts;
  $('#wTfFrom').value = r ? (r.fromAccountId || '')
    : (assets[0] ? assets[0].id : '');
  $('#wTfTo').value = r ? (r.toAccountId || '')
    : (assets[1] ? assets[1].id : (assets[0] ? assets[0].id : ''));
  $('#wTfAmt').value = r ? String(r.amount) : '';
  $('#wTfNote').value = r ? (r.note || '') : '';
  $('#wTfDelete').hidden = !r;
  openSheet('sheetWalletTransfer');
}

/** 金额输入校验：格式 → { ok, value }。非法 / 非正数分别给不同 toast */
function wCheckAmount(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return { ok: false, bad: 'format' };
  const n = Math.round(Number(s) * 100) / 100;
  if (!(n > 0)) return { ok: false, bad: 'zero' };
  return { ok: true, value: n };
}

function saveWalletTransfer() {
  const from = $('#wTfFrom').value, to = $('#wTfTo').value;
  const note = $('#wTfNote').value.trim();
  if (!from || !to) { toast(t('账户不能为空')); return; }
  if (from === to) { toast(t('账户不能相同')); return; }
  const amt = wCheckAmount($('#wTfAmt').value);
  if (!amt.ok) { toast(amt.bad === 'format' ? t('金额无效') : t('金额必须大于零')); return; }
  if (tfSaving) return;                  // 本次打开已提交过：忽略重复点击，杜绝重复扣款
  if (editingTfId) {
    if (!Store.update(editingTfId, {
      type: 'transfer', fromAccountId: from, toAccountId: to, amount: amt.value, note: note
    })) { toast(t('保存失败，数据未写入')); return; }
    tfSaving = true;
    toast(t('修改已保存'));
  } else {
    if (!Store.addTransfer({ fromAccountId: from, toAccountId: to, amount: amt.value, note: note })) {
      toast(t('保存失败，数据未写入')); return;
    }
    tfSaving = true;
    toast(t('互转成功'));
  }
  closeSheet('sheetWalletTransfer');
  refreshWalletViews();
}

function deleteWalletTransfer() {
  if (!editingTfId) return;
  if (!confirm(t('删除这笔互转？'))) { toast(t('操作取消')); return; }
  if (!Store.remove(editingTfId)) { toast(t('保存失败，数据未写入')); return; }
  closeSheet('sheetWalletTransfer');
  refreshWalletViews();
  toast(t('已删除'));
}

/* ---------- 白条还款（资产 → 负债） ---------- */
let editingRpId = null;

function openWalletRepaySheet(id) {
  if (!walletIsUnlocked()) { requireWalletUnlock(() => openWalletRepaySheet(id)); return; }

  rpSaving = false;
  editingRpId = id || null;
  const r = id ? Store.get(id) : null;
  const assets = wLiveAssets(), debts = wLiveDebts();
  $('#wRpFrom').innerHTML = assets.map(a =>
    '<option value="' + escHtml(a.id) + '">' + escHtml(a.name) + '</option>').join('');
  $('#wRpTo').innerHTML = debts.map(a =>
    '<option value="' + escHtml(a.id) + '">' + escHtml(a.name) + '</option>').join('');
  $('#wRpFrom').value = r ? (r.fromAccountId || '') : (assets[0] ? assets[0].id : '');
  $('#wRpTo').value = r ? (r.toAccountId || '') : (debts[0] ? debts[0].id : '');
  $('#wRpAmt').value = r ? String(r.amount) : '';
  $('#wRpNote').value = r ? (r.note || '') : '';
  $('#wRpDelete').hidden = !r;
  openSheet('sheetWalletRepay');
}

function saveWalletRepay() {
  const from = $('#wRpFrom').value, to = $('#wRpTo').value;
  const note = $('#wRpNote').value.trim();
  if (!from || !to) { toast(t('账户不能为空')); return; }
  if (from === to) { toast(t('账户不能相同')); return; }
  const amt = wCheckAmount($('#wRpAmt').value);
  if (!amt.ok) { toast(amt.bad === 'format' ? t('金额无效') : t('金额必须大于零')); return; }
  if (rpSaving) return;                  // 本次打开已提交过：忽略重复点击，杜绝重复还款
  if (editingRpId) {
    if (!Store.update(editingRpId, {
      type: 'repay', fromAccountId: from, toAccountId: to, amount: amt.value, note: note
    })) { toast(t('保存失败，数据未写入')); return; }
    rpSaving = true;
    toast(t('修改已保存'));
  } else {
    if (!Store.addRepay({ fromAccountId: from, toAccountId: to, amount: amt.value, note: note })) {
      toast(t('保存失败，数据未写入')); return;
    }
    rpSaving = true;
    toast(t('还款成功'));
  }
  closeSheet('sheetWalletRepay');
  refreshWalletViews();
}

function deleteWalletRepay() {
  if (!editingRpId) return;
  if (!confirm(t('删除这笔还款？'))) { toast(t('操作取消')); return; }
  if (!Store.remove(editingRpId)) { toast(t('保存失败，数据未写入')); return; }
  closeSheet('sheetWalletRepay');
  refreshWalletViews();
  toast(t('已删除'));
}

/** 资金流水写成功后的统一刷新：钱包 + 当前页（余额是算出来的，重画即最新） */
function refreshWalletViews() {
  renderWallet();
  if (App.page === 'home') renderHome();
  if (App.page === 'stats') renderStats();
  if (App.page === 'total') renderTotal();
  if (App.page === 'proj') renderProj();
  if (App.page === 'budget') renderBudget();
}

/** 钱包页四个操作入口 */
function wAct(key) {
  if (key === 'income' || key === 'expense') {
    App.editId = null;
    App.form = blankForm(pickDefaultProject());
    App.form.type = key;
    App.form.catId = CATS[key][0].id;
    go('add');
    return;
  }
  if (key === 'transfer') { openWalletTransferSheet(null); return; }
  if (key === 'repay') { openWalletRepaySheet(null); return; }
}

/** 记一笔页的账户选择器：只列「未停用」+「编辑中正在用的那个」 */
function openWalletPickSheet() {
  const cur = App.form.accountId || '';
  const noneBtn = '<button class="optrow ' + (cur === '' ? 'is-active' : '') + '" data-acc="">'
    + '<span class="optrow__ico" style="background:rgb(var(--theme-ink-tint) / calc(.06 * var(--theme-ink-k)))">🚫</span>'
    + '<span class="optrow__name">' + t('未关联账户')
    + '<span class="optrow__hint" style="display:block">' + t('不记入任何账户余额') + '</span></span>'
    + (cur === '' ? '<span class="optrow__check">✓</span>' : '')
    + '</button>';
  const rows = Store.accounts
    .filter(a => !a.archived || a.id === cur)
    .map(a => '<button class="optrow ' + (a.id === cur ? 'is-active' : '') + '" data-acc="' + escHtml(a.id) + '">'
      + '<span class="optrow__ico" style="background:rgb(var(--theme-accent-tint) / .10)">' + wAccIco(a) + '</span>'
      + '<span class="optrow__name">' + escHtml(a.name)
      + '<span class="optrow__hint" style="display:block">' + wAccKindTag(a)
      + (a.archived ? ' · ' + t('已停用') : '') + '</span></span>'
      + (a.id === cur ? '<span class="optrow__check">✓</span>' : '')
      + '</button>').join('');
  $('#wPickList').innerHTML = noneBtn + rows;
  openSheet('sheetWalletPick');
}

/* ---------- 事件绑定（钱包） ---------- */
function bindWalletEvents() {
  $('#btnWalletAdd').addEventListener('click', () => openWalletAccSheet(null));
  $('#wAccList').addEventListener('click', e => {
    const row = e.target.closest('.wrow'); if (!row) return;
    openWalletAccSheet(row.dataset.acc);
  });
  $('#wActs').addEventListener('click', e => {
    const b = e.target.closest('.wact'); if (!b || b.disabled) return;
    wAct(b.dataset.wact);
  });

  // 账户表单
  $('#wAccName').addEventListener('input', e => { accDraft.name = e.target.value; });
  $('#wAccProvider').addEventListener('change', e => { accDraft.provider = e.target.value; });
  $('#wAccOb').addEventListener('input', e => { accDraft.openingBalance = e.target.value; });
  $('#wAccKind').addEventListener('click', e => {
    const b = e.target.closest('[data-akind]'); if (!b || b.disabled) return;
    accDraft.kind = b.dataset.akind;
    $$('#wAccKind .seg__btn').forEach(x => x.classList.toggle('is-active', x === b));
  });
  $('#wAccSave').addEventListener('click', saveWalletAcc);
  $('#wAccArchive').addEventListener('click', archiveWalletAcc);
  $('#wAccDelete').addEventListener('click', deleteWalletAcc);

  // 互转 / 还款
  $('#wTfSave').addEventListener('click', saveWalletTransfer);
  $('#wTfDelete').addEventListener('click', deleteWalletTransfer);
  $('#wRpSave').addEventListener('click', saveWalletRepay);
  $('#wRpDelete').addEventListener('click', deleteWalletRepay);

  // 记一笔 → 选账户
  $('#accCard').addEventListener('click', openWalletPickSheet);
  $('#wPickList').addEventListener('click', e => {
    const b = e.target.closest('[data-acc]'); if (!b || b.disabled) return;
    App.form.accountId = b.dataset.acc || null;
    closeSheet('sheetWalletPick');
    renderAdd();
  });
}

/* =========================================================
   存钱计划（数据层 js/savings.js，本段只做 UI）
   ------------------------------------------------------------
   · 列表页（pageSavings）：计划卡 + 添加计划入口
   · ⋮ 菜单（sheetSvMenu）：存钱计划 / 设置
   · 选存钱法（sheetSvAdd）→ 参数表单（sheetSvForm）
   · 计划详情（sheetSvPlan）：存入 / 排期 / 历史 / 删除
   所有写操作都检查 Savings 返回值，失败 toast 且不刷新。
   ========================================================= */
const SV_DESC = {
  flex:  '设定存钱目标金额，每次存钱金额不固定，使用灵活。',
  d365:  '以365天为周期，每天从1~365中挑一个数字存入（不重复），顺序随你安排，累计66,795元。',
  w52:   '第一周存起步金额，之后每周递增；1元起步累计1,378元，10元起步累计13,780元。',
  w52r:  '第一周存最大额，每周递减，倒吃甘蔗；先苦后甜，累计金额不变。',
  fixed: '每个周期固定存入一笔金额，持续存入N次。',
  d12:   '每月存一笔一年期定期，一年攒出12张存单，次年按月到期滚动。',
  d36:   '每月存一笔三年期定期，攒出36张存单，适合长期不动的闲钱。'
};

let svOpenId = null;      // 详情弹层当前计划
let svFormMethod = null;  // 新建表单当前存钱法
let svPickSeq = null;     // 详情里被点选的待存期（null = 默认存「下一期」）

/** 金额显示（显式 zh-CN，不跟随浏览器语言） */
function svMoney(n) {
  return '¥ ' + Number(n || 0).toLocaleString('zh-CN',
    { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
/** 用户输入的计划名进 HTML 前转义 */
/* 存钱模块原先自带的 svEsc() 已合并为文件顶部的 escHtml()（同一个实现，
   只是搬到了公共工具区，供账单/项目/洞察等所有渲染点共用）。 */

/* ---------- ⋮ 菜单 ---------- */
/* =========================================================
   页面 8：AI 助手（前端集成；Mock 模式验证）
   ------------------------------------------------------------
   安全约定：① 每次 aiRequest 都传 mode: aiConsentMode() —— 未授权
   一律 'disabled' → ai-disabled；② 模型只产出草稿，确认后才 Store.add；
   ③ AI 层绝不触碰 Store / 账本 / localStorage。
   注意：此阶段仅前端门禁；真实网络阶段需在 aiRequest 内部自检 consent
   + 服务端校验，前端检查不作为唯一安全边界。
   ========================================================= */
let aiBusy = false, aiBusyChat = false, aiBusyBk = false;

function catLabelOf(catId, type) {
  const list = CATS[type] || CATS.expense;
  const c = list.find(x => x.id === catId);
  return c ? c.name : catId;
}

/** 错误码 → 用户能懂的一句话（复用 AI_ERR_TEXT 中文键，过 t() 取英文） */
function aiErrText(code) {
  /* ⚠️ 历史 bug：原来写成 `AI_ERR_TEXT(code)`。AI_ERR_TEXT() 不接受参数、恒返回整张字典，
     于是 `code && 字典` 永远为真，`t(字典)` 把对象当 key → 界面显示「[object Object]」。
     正确做法：先取字典，再用 code 查表。 */
  const m = (typeof AI_ERR_TEXT === 'function') ? AI_ERR_TEXT() : {};
  if (code && m[code]) return t(m[code]);
  return t('AI 服务出错');
}

function renderAi() {
  const granted = aiConsentState(aiConsentGet()) === 'granted';
  const wrap = $('#aiWrap');
  const locked = $('#aiLocked');
  if (wrap) wrap.hidden = !granted;
  if (locked) locked.hidden = granted;
  aiRenderCenter(true);             // 总览 / 模型与连接 / 隐私与权限 / 高级设置（始终刷新；同时回填表单）
  if (!granted) return;
  aiSwitchPanel('analyze');
  aiRenderLog();
}

function aiSwitchPanel(name) {
  $$('#aiSeg .seg__btn').forEach(b => b.classList.toggle('is-active', b.dataset.ai === name));
  $('#aiPanelAnalyze').hidden  = name !== 'analyze';
  $('#aiPanelChat').hidden     = name !== 'chat';
  $('#aiPanelBookkeep').hidden = name !== 'bookkeep';
  const bp = $('#aiPanelBudget'); if (bp) bp.hidden = name !== 'budget';
}

/* =========================================================
   AI 助手 · 统一管理中心
   总览 / 模型与连接 / 功能测试 / 调试日志 / 隐私与权限 / 高级设置
   · 只展示数据层的真实状态；真实模型未接入时一律显示「未接入 / 未配置」
   · 绝不把 Mock 的“成功”写成“已连接真实模型”
   ========================================================= */
/* 运行模式：只有「已配置 + 已授权 + 探测成功」才显示实时模型，
   否则一律 Mock —— 绝不把模拟写成真实模型已连接。 */
function aiModeLabel() {
  if (aiConsentMode() !== 'mock') return t('已停用');
  const L = window.AiLive;
  if (L && L.aiLiveActive()) return L.aiLiveIsCloud() ? t('实时模型（云端）') : t('实时模型（本地）');
  return t('Mock 模拟');
}
function setTxt(sel, v) { const el = $(sel); if (el) el.textContent = v; }

/* ai-live 的错误码 → 本地化一句话（中文原文是 EN_DICT 的 key） */
function aiLiveErrText(code) {
  /* 云端地址门禁：单独给出可执行的下一步。
     ⚠️ 不能让它落到「请先填写服务地址与模型名称」——用户明明填了地址，
     那样会被误读成「地址写错了」，而真正原因是没勾选允许云端。 */
  if (code === 'cloud-not-allowed') {
    return t('当前未允许连接云端地址，请勾选「允许连接云端地址」后重试。');
  }
  if (typeof AI_LIVE_ERR_TEXT === 'function') {
    const m = AI_LIVE_ERR_TEXT();
    if (code && m[code]) return t(m[code]);
  }
  return t('AI 服务出错');
}
function aiLiveDefaultTimeout() {
  return (window.AiLive && AiLive.AI_LIVE_DEFAULT_TIMEOUT) || 15000;
}
/* 两个错误表合并查：先 AI_ERR_TEXT（Mock 侧既有），再 ai-live 的传输层错误码 */
function aiAnyErrText(code) {
  const known = (typeof AI_ERR_TEXT === 'function') ? AI_ERR_TEXT() : {};
  if (code && known[code]) return aiErrText(code);
  if (typeof AI_LIVE_ERR_TEXT === 'function') {
    const m = AI_LIVE_ERR_TEXT();
    if (code && m[code]) return t(m[code]);
  }
  return t('AI 服务出错');
}

/* 服务连接一句话：未配置 / 未测试 / 已连接 / 连接失败 */
function aiConnStateText(cfg, probe) {
  if (!cfg || !cfg.baseUrl || !cfg.model) return t('未配置');
  if (probe && probe.ok) return t('已连接') + ' · ' + (Number(probe.ms) || 0) + 'ms';
  if (probe && !probe.ok) return t('连接失败') + ' · ' + String(probe.status || '-');
  return t('未测试（对话仍走 Mock）');
}

function aiRenderCenter(fillForm) {
  const L = window.AiLive;
  const granted = aiConsentState(aiConsentGet()) === 'granted';
  const consentZh = t(aiConsentStatusKey());
  const cfg = L ? L.aiLiveGetConfig() : null;
  const probe = L ? L.aiLiveLastProbe() : null;
  const active = !!(L && L.aiLiveActive());
  const modeZh = aiModeLabel();

  setTxt('#aiOvMode', modeZh);
  setTxt('#aiOvConsent', consentZh);
  setTxt('#aiOvAvail', !granted ? t('需授权') : (active ? t('可用（真实模型）') : t('可用（模拟）')));

  setTxt('#aiConnMode', modeZh);
  setTxt('#aiConnState', aiConnStateText(cfg, probe));
  setTxt('#aiConnModel', (cfg && cfg.model) ? cfg.model : t('未配置'));
  setTxt('#aiConnBase', (cfg && cfg.baseUrl) ? cfg.baseUrl : t('未配置'));
  const st = $('#aiConnState'); if (st) st.classList.toggle('aiov__warn', !(probe && probe.ok));

  setTxt('#aiPrivConsent', consentZh);

  setTxt('#aiAdvMode', modeZh);
  setTxt('#aiAdvTimeout', ((cfg && cfg.timeoutMs) || aiLiveDefaultTimeout()) + ' ms');
  setTxt('#aiAdvRetry', t('未配置'));
  setTxt('#aiAdvBase', (cfg && cfg.baseUrl) ? cfg.baseUrl : t('未配置'));

  aiConnRenderKeyState();   // 明确显示密钥状态（已载入 / 配置在但缺失 / 未配置）
  aiConnRenderFileWarn();   // file:// 打开时给出替代地址提示
  aiConnUpdateTestBtn();    // 按钮可用性随「已配置 + 有密钥(或输入框有内容)」联动

  if (fillForm) aiConnFill(cfg);
}

/* ---------- 模型与连接：表单 ---------- */
const AI_CONN_KEY = 'ledger_v2_ai_conn';   // 仅存非敏感连接配置；密钥默认只在内存，绝不落盘
const AI_KEY_STORE = 'ledger_v2_ai_key';   // 仅当用户勾选「记住密钥」时才写入；结构 {v:1,key}。不进备份（备份显式组装）；按 ledger_v2_ 前缀随「清除所有数据」一并删除

/** 读取「记住密钥」落盘的密钥内容（无记录 / 损坏 → 空串）。 */
function aiKeyStoreGet() {
  try {
    const raw = localStorage.getItem(AI_KEY_STORE);
    if (!raw) return '';
    const obj = JSON.parse(raw);
    return (obj && typeof obj.key === 'string') ? obj.key : '';
  } catch (e) { return ''; }
}

/** 启动时从 localStorage 恢复连接配置（不含密钥）与「记住密钥」落盘的密钥。非法值会被 aiLiveSetConfig 直接忽略。 */
function aiConnLoad() {
  const L = window.AiLive;
  if (!L || typeof L.aiLiveSetConfig !== 'function') return;
  let saved = null;
  try {
    const raw = localStorage.getItem(AI_CONN_KEY);
    if (raw) saved = JSON.parse(raw);
  } catch (e) { saved = null; }
  if (!saved || typeof saved !== 'object') saved = {};
  const patch = {};
  ['baseUrl', 'model', 'timeoutMs', 'allowCloud'].forEach(function (k) {
    if (Object.prototype.hasOwnProperty.call(saved, k)) patch[k] = saved[k];
  });
  if (Object.keys(patch).length) L.aiLiveSetConfig(patch);

  /* 「记住密钥」恢复：仅当用户上次勾选过，才把本机存储里的密钥载入内存。
     未勾选 = 维持原行为（密钥仅本次会话，重启后需重输）。 */
  const storedKey = aiKeyStoreGet();
  if (storedKey) L.aiLiveSetKey(storedKey);

  /* 密钥恢复成功后静默探测一次：配置 + 密钥 + 授权都在时，重启后 AI 直接就是实时模式，
     不必每次手动点「测试连接」。探测失败不打扰启动（维持 mock，用户手动测试时自会看到原因）。 */
  if (storedKey && L.aiLiveConfigured() && typeof L.aiLiveProbe === 'function') {
    _aiAutoProbeWithRetry(L);
  }
}

/* 启动自动探测 + 网络失败退避重试。
   真机实证（2026-10-13）：force-stop 后立刻重开，网络栈可能还没就绪——
   探测 88ms 就 network-error/unreachable，若不重试，用户看到「AI 又是模拟模式」，
   正是「连上过一会又没了」的体感来源。
   只对 network-error 重试（密钥错 / 地址错重试无意义，交给用户看到的状态与提示）。 */
function _aiAutoProbeWithRetry(L) {
  var tries = 0;
  var done = function () {
    if (typeof aiConnRenderKeyState === 'function') aiConnRenderKeyState();
    if (typeof aiRenderCenter === 'function') aiRenderCenter();
    if (typeof aiRenderLog === 'function') aiRenderLog();
  };
  var attempt = function () {
    Promise.resolve(L.aiLiveProbe()).then(function () {
      if (L.aiLiveActive()) { done(); return; }
      var lp = L.aiLiveLastProbe();
      var netFail = !!(lp && String(lp.status || '').indexOf('network-error') === 0);
      tries++;
      if (netFail && tries < 4) setTimeout(attempt, tries === 1 ? 3000 : 8000);   // ≈3s / 11s / 19s
      else done();
    }).catch(function () { done(); });
  };
  attempt();
}

function aiConnFill(cfg) {
  const c = cfg || {};
  const b = $('#aiConnBaseInput');  if (b) b.value = c.baseUrl || '';
  const m = $('#aiConnModelInput'); if (m) m.value = c.model || 'mimo-v2.6-flash';  // 首次测试候选（MiMo 官方模型），用户可改
  const ms = $('#aiConnTimeoutInput'); if (ms) ms.value = String(c.timeoutMs || aiLiveDefaultTimeout());
  const cl = $('#aiConnAllowCloud'); if (cl) cl.checked = !!c.allowCloud;
  /* 密钥永不回填（我们也没有它的可读副本）；只用 placeholder 提示「已存」 */
  const k = $('#aiConnKeyInput');
  if (k) {
    k.value = '';
    let onDevice = false;
    try { onDevice = !!localStorage.getItem(AI_KEY_STORE); } catch (e) { /* 忽略 */ }
    k.placeholder = onDevice ? t('已保存在本机') : (c.hasKey ? t('已保存（仅本次会话）') : t('本地模型可留空'));
  }
  /* 「记住密钥」勾选框 = 本机是否已存密钥记录（与存储事实保持一致，不靠内存猜） */
  const rk = $('#aiConnRememberKey');
  if (rk) { try { rk.checked = !!localStorage.getItem(AI_KEY_STORE); } catch (e) { /* 存储不可用即不勾选 */ } }
}

  function aiConnOutMsg(text, isErr) {
    const out = $('#aiConnOut');
    if (!out) return;
    /* 支持多行：换行拆成多个 <p>（仍逐行 escHtml，不放开 HTML 注入） */
    const body = String(text).split('\n').map(function (line) {
      return '<p>' + escHtml(line) + '</p>';
    }).join('');
    out.innerHTML = '<div class="card aistate' + (isErr ? ' aistate--err' : '') + '">' + body + '</div>';
    out.hidden = false;
  }

  /* 密钥状态显示：明确告知当前会话是否已载入密钥，或「配置在但密钥缺失」。
     绝不显示密钥的任何字符 / 长度 / 可逆信息。 */
  /* 页面是否以本地文件（file://）方式打开。
     file:// 是 opaque origin，Chromium 会直接拒绝跨源 fetch，
     此时任何「地址不可达」的判断都会误导——必须先说明来源问题。 */
  function aiConnIsFileOrigin() {
    try { return String((location && location.protocol) || '').toLowerCase() === 'file:'; }
    catch (e) { return false; }
  }

  /* 顶部常驻提示：file:// 打开时明确告知改用本地服务地址 */
  function aiConnRenderFileWarn() {
    const el = $('#aiConnFileWarn');
    if (!el) return;
    el.hidden = !aiConnIsFileOrigin();
  }

  function aiConnRenderKeyState() {
    const L = window.AiLive;
    const el = $('#aiConnKeyState');
    if (!el || !L) return;
    const cfg = L.aiLiveGetConfig();
    let onDevice = false;
    try { onDevice = !!localStorage.getItem(AI_KEY_STORE); } catch (e) { /* 忽略 */ }
    let txt, warn = false, banner;
    if (L.aiLiveHasKey()) {
      txt = onDevice ? t('密钥已从本机恢复（重启后仍有效）') : t('密钥已载入（仅当前会话有效）');
      banner = onDevice ? t('密钥已从本机恢复，重启后仍有效。') : t('密钥已载入，仅当前会话有效。');
    } else if (cfg && cfg.baseUrl && cfg.model) {
      txt = t('尚未输入 API 密钥，请重新输入后测试');
      banner = t('配置已保存，但当前会话没有密钥；刷新或重新打开页面后需要重新输入 API Key。');
      warn = true;
    } else {
      txt = t('未配置');
      banner = t('尚未配置：请先填写连接配置。');
      warn = true;
    }
    el.textContent = txt;
    el.classList.toggle('aiov__warn', warn);
    /* 顶部横幅：同一份判断，但用完整的句子说清「下一步要做什么」 */
    const bn = $('#aiConnKeyBanner');
    if (bn) {
      bn.textContent = banner;
      bn.hidden = false;
      bn.classList.toggle('aiov__warn', warn);
    }
  }

  /* 测试按钮可用性：依赖「已配置 +（已载入密钥 或 密钥输入框有内容）」。
     ⚠️ 不能只依赖输入框是否为空——密钥保存后输入框会被清空，但会话仍有密钥，
     此时按钮必须保持可用；反过来，刷新后密钥清零、输入框也空，按钮必须禁用。 */
  function aiConnUpdateTestBtn() {
    const L = window.AiLive;
    const btn = $('#btnAiConnTest');
    if (!btn || !L) return;
    const keyEl = $('#aiConnKeyInput');
    const keyTyped = !!(keyEl && keyEl.value && keyEl.value.trim());
    const enabled = L.aiLiveConfigured() && (L.aiLiveHasKey() || keyTyped);
    btn.disabled = !enabled;
  }

/** 保存配置（含密钥，密钥只进内存）。返回是否保存成功。 */
function aiConnSave() {
  const L = window.AiLive;
  if (!L) return false;
  const baseEl = $('#aiConnBaseInput'), modelEl = $('#aiConnModelInput');
  const toEl = $('#aiConnTimeoutInput'), cloudEl = $('#aiConnAllowCloud'), keyEl = $('#aiConnKeyInput');
  const patch = {
    baseUrl: baseEl ? baseEl.value : '',
    model: modelEl ? modelEl.value : '',
    allowCloud: !!(cloudEl && cloudEl.checked)
  };
  const n = toEl ? parseInt(toEl.value, 10) : NaN;
  if (isFinite(n) && n > 0) patch.timeoutMs = n;

  const r = L.aiLiveSetConfig(patch);
  if (!r.ok) { aiConnOutMsg(aiLiveErrText(r.error && r.error.code), true); return false; }

  const keyRaw = keyEl ? String(keyEl.value || '').trim() : '';
  if (keyRaw) L.aiLiveSetKey(keyRaw);      // 非空才覆盖；留空 = 不改动已存的

  // 持久化非敏感连接配置
  try {
    const c = L.aiLiveGetConfig();
    localStorage.setItem(AI_CONN_KEY, JSON.stringify({
      baseUrl: c.baseUrl, model: c.model, timeoutMs: c.timeoutMs, allowCloud: c.allowCloud
    }));
  } catch (e) { /* 存储不可用时仅本次会话有效 */ }

  /* 「记住密钥」opt-in（用户显式勾选才落盘，默认维持「密钥只在内存」的既定设计）：
     - 勾选 + 本次输入了密钥        → 落盘 {v:1,key}，重启自动恢复 + 自动探测
     - 勾选 + 未输入密钥但有旧记录   → 保留旧记录（用户可能只改了地址/模型）
     - 勾选 + 未输入密钥且无记录     → 无法落盘（会话密钥内容不可回读），结局明确告知
     - 未勾选                       → 删除本机记录，维持「仅本次会话」
     备份格式显式组装，该键天然不进备份；「清除所有数据」按 ledger_v2_ 前缀连它一起清。 */
  const rkEl = $('#aiConnRememberKey');
  const remember = !!(rkEl && rkEl.checked);
  let keyNote = '';
  try {
    const hadStored = !!localStorage.getItem(AI_KEY_STORE);
    if (remember) {
      if (keyRaw) {
        localStorage.setItem(AI_KEY_STORE, JSON.stringify({ v: 1, key: keyRaw }));
      } else if (!hadStored) {
        keyNote = t('注意：勾选了「记住密钥」但本次未输入密钥，重启后仍需重新输入');
      }
    } else if (hadStored) {
      localStorage.removeItem(AI_KEY_STORE);
    }
  } catch (e) { /* 存储不可用：仅本次会话 */ }

  aiConnFill(L.aiLiveGetConfig());
  aiRenderCenter();
  /* 区分「配置已保存」「密钥仅本次会话」「密钥已存本机」三种结局，避免误认为密钥一定已持久化。 */
  let onDevice = false;
  try { onDevice = !!localStorage.getItem(AI_KEY_STORE); } catch (e) { /* 忽略 */ }
  const keyPart = !L.aiLiveHasKey()
    ? t('未设置密钥')
    : (onDevice
        ? t('密钥已保存到本机（重启后自动恢复）')
        : t('密钥已载入当前会话（仅内存，刷新或关闭页面后需重新输入，不会保存到本地存储）'));
  aiConnOutMsg(
    t('配置已保存') + ' · ' + keyPart + ' · ' + t('请点「测试连接」以生效') +
    (keyNote ? '\n' + keyNote : ''), !!keyNote);
  return true;
}

async function aiConnTest() {
  const L = window.AiLive;
  if (!L) return;
  const btn = $('#btnAiConnTest');
  if (btn && btn.disabled) return;                       // 防重入
  if (!aiConnSave()) return;                             // 先落配置（含拦截非本地地址）
  if (!L.aiLiveConfigured()) { aiConnOutMsg(t('请先填写服务地址与模型名称'), true); return; }
  /* 空密钥拦截：不发任何请求、不清空其它配置，明确提示并聚焦密钥输入框。
     按钮状态由 aiConnUpdateTestBtn 驱动（基于 aiLiveHasKey / 输入框内容），
     这里再兜一层函数级保险——即使按钮被绕过，也绝不会在没有密钥时打真实 API。 */
  if (!L.aiLiveHasKey()) {
    aiConnOutMsg(t('尚未输入 API 密钥，请重新输入后测试'), true);
    const k = $('#aiConnKeyInput'); if (k) k.focus();
    aiConnUpdateTestBtn();
    return;
  }
  if (btn) btn.disabled = true;
  const ld = $('#aiLoading'); if (ld) ld.hidden = false;
  const r = await L.aiLiveProbe();
  if (btn) btn.disabled = false;
  if (ld) ld.hidden = true;
  aiRenderCenter();
  aiRenderLog();
  if (r && r.ok) {
    const d = r.data || {};
    aiConnOutMsg(t('连接成功') + ' · ' + (Number(d.ms) || 0) + 'ms · ' + String(d.endpoint || '-') +
      (d.modelFound === false ? ' · ' + t('服务返回的模型列表里没有该名称') : ''), false);
  } else {
    const err = (r && r.error) || {};
    const detail = (typeof err.detail === 'string') ? err.detail : '';
    /* 带上服务端原话（如「model not found: xxx」），否则用户只能看到笼统的「AI 服务出错」 */
    let msg = aiLiveErrText(err.code);
    if (detail) msg += ' · ' + t('服务端返回：') + detail;
    /* 网络层失败：把「真实尝试的地址」和「CORS 还是不可达」摊开写，别让用户瞎猜 */
    if (err.code === 'network-error') {
      if (aiConnIsFileOrigin()) {
        /* file:// 下任何跨源请求都会被浏览器直接拒绝（连 no-cors 探针也发不出去），
           此时说「地址不可达」是误导——地址可能是好的，被拦的是页面来源。 */
        msg += '\n' + t('本页面是通过本地文件（file://）打开的，浏览器会拦截跨域请求；请用 http://127.0.0.1:8080/ 打开后重试');
      } else {
        if (err.target) msg += '\n' + t('实际尝试的地址：') + err.target;
        msg += '\n' + (err.netKind === 'cors'
          ? t('诊断：地址可达，但被浏览器跨域(CORS)拦截 —— 服务端未允许本页面的来源')
          : t('诊断：地址不可达 —— 域名解析失败、TLS 证书失败、网络被阻断，或地址写错'));
        msg += '\n' + t('请核对服务地址；或换无痕窗口重试（排除浏览器扩展与安全 DNS 干扰）');
      }
    }
    aiConnOutMsg(msg, true);
  }
}

function aiConnClearKey() {
  const L = window.AiLive;
  if (!L) return;
  L.aiLiveClearKey();
  /* 连本机存储的记录一并删除（取消「记住密钥」的落盘），否则下次启动又会恢复出来 */
  try { localStorage.removeItem(AI_KEY_STORE); } catch (e) { /* 忽略 */ }
  aiConnFill(L.aiLiveGetConfig());
  aiRenderCenter();
  aiConnOutMsg(t('密钥已清除（配置保留）'), false);
}

function aiRenderLog() {
  const box = $('#aiLogList');
  if (!box) return;
  const list = (typeof aiDebugList === 'function') ? aiDebugList() : [];
  if (!list.length) {
    box.innerHTML = '<div class="ailog__empty">' + escHtml(t('暂无记录')) + '</div>';
    return;
  }
  const cls = {
    auth: t('授权拒绝'), request: t('参数错误'), timeout: t('超时'),
    service: t('服务不可用'), parse: t('解析失败'), duplicate: t('重复提交'), other: t('其他')
  };
  box.innerHTML = list.slice(-20).reverse().map(function (e) {
    let res = t('成功');
    if (e.ok !== true) {
      const kind = (typeof aiDebugErrorClass === 'function') ? aiDebugErrorClass(e.code) : 'other';
      res = escHtml(cls[kind] || t('其他')) + ' · ' + escHtml(String(e.code || '-'));
    }
    return '<div class="ailog__row ' + (e.ok === true ? 'is-ok' : 'is-err') + '">' +
      '<span class="ailog__t">' + escHtml(new Date(e.at).toLocaleTimeString()) + '</span>' +
      '<span class="ailog__task">' + escHtml(String(e.task || '-')) + '</span>' +
      '<span class="ailog__ms">' + (Number(e.ms) || 0) + 'ms</span>' +
      '<span class="ailog__res">' + res + '</span>' +
    '</div>';
  }).join('');
}

/* 预算查看仅渲染预算模块在本地计算的结果。 */
function aiBudgetTest() {
  const out = $('#aiBudgetOut'); if (!out) return;
  const u = Budget.getUsage(App.budgetType);
  const has = u.budget !== null && u.budget > 0;
  const pct = has ? Math.round((u.ratio || 0) * 100) : null;
  const statusZh = has
    ? ({ normal: t('正常'), near: t('接近上限'), over: t('超出预算') }[u.status] || t('正常'))
    : t('未设置');
  const row = (k, v) => '<div class="airesult__row"><span>' + escHtml(k) + '</span><b>' + v + '</b></div>';
  out.innerHTML = '<div class="card airesult">' +
    row(t('本期预算'), has ? money(u.budget) : escHtml(t('未设置'))) +
    row(t('已花费'), money(u.spent)) +
    (has ? row(t('剩余'), money(Math.abs(u.remaining || 0))) : '') +
    (has ? row(t('使用比例'), pct + '%') : '') +
    row(t('预算状态'), escHtml(statusZh)) +
  '</div>';
  out.hidden = false;
}

function aiSetBusy(btn, on) {
  if (btn) btn.disabled = on;
  const ld = $('#aiLoading');
  if (ld) ld.hidden = !on;
  if (!on && App.page === 'ai') aiRenderLog();     // 请求结束：刷新调试日志
}

/* ---------- 消费分析 ---------- */
async function aiAnalyze() {
  if (aiBusy) return;
  const btn = $('#btnAiAnalyze');
  const out = $('#aiAnalyzeOut');
  aiBusy = true; aiSetBusy(btn, true);
  out.hidden = true;
  try {
    const month = curMonth();
    const records = Store.byScope(App.scope, month);
    /* 已配置真实模型且探测成功 → 走真实模型；否则回退现有 Mock（同一门禁、同一调试日志） */
    const useLive = !!(window.AiLive && AiLive.aiLiveActive());
    const r = useLive
      ? await AiLive.aiLiveAnalyze({ month: month, records: records, budget: null })
      : await aiRequest({ task: 'analyze', month, records, budget: null, mode: aiConsentMode() });
    if (!r.ok) { aiShowError(out, r.error && r.error.code); return; }
    const s = r.data.summary || {};
    const advice = (r.data.advice || []).map(a => '<li>' + escHtml(a) + '</li>').join('');
    out.innerHTML =
      '<div class="card airesult">' +
        '<div class="airesult__row"><span>' + t('支出') + '</span><b>' + money(s.expense || 0) + '</b></div>' +
        '<div class="airesult__row"><span>' + t('收入') + '</span><b>' + money(s.income || 0) + '</b></div>' +
        '<div class="airesult__row"><span>' + t('分类') + '</span><b>' + escHtml(s.topCategory || '-') + '</b></div>' +
        (advice ? '<ul class="aiadvice">' + advice + '</ul>' : '') +
      '</div>';
    out.hidden = false;
  } catch (e) {
    /* 传输层/Mock 未按契约返回而是抛错：不让异常逃逸，给用户明确反馈 */
    aiShowError(out, null, t('请求失败，请稍后再试'));
  } finally {
    aiBusy = false; aiSetBusy(btn, false);
  }
}

/* ---------- AI 对话 ---------- */
function aiAppendChat(role, text) {
  const log = $('#aiChatLog');
  const div = document.createElement('div');
  div.className = 'aibubble aibubble--' + role;
  div.textContent = text;                 // textContent：杜绝 XSS
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

async function aiSendChat() {
  if (aiBusyChat) return;
  const input = $('#aiChatInput');
  const msg = (input.value || '').trim();
  if (!msg) return;
  aiAppendChat('user', msg);
  input.value = '';
  const btn = $('#btnAiSend');
  aiBusyChat = true; btn.disabled = true;
  try {
    const month = curMonth();
    const records = Store.byScope(App.scope, month);
    /* 已配置真实模型且探测成功 → 走真实模型；否则回退现有 Mock 流程（同一门禁、同一调试日志） */
    const useLive = !!(window.AiLive && AiLive.aiLiveActive());
    const r = useLive
      ? await AiLive.aiLiveChat({ message: msg, month: month, records: records })
      : await aiRequest({ task: 'chat', message: msg, month, records, budget: null, mode: aiConsentMode() });
    if (!r.ok) { aiAppendChat('ai', aiAnyErrText(r.error && r.error.code)); return; }
    /* 真实模型的回复明确标注来源，绝不与 Mock 混淆 */
    aiAppendChat('ai', (useLive ? t('实时模型') + '：' : '') + r.data.reply);
  } catch (e) {
    /* 异常不让气泡流中断：给用户一条明确失败提示 */
    aiAppendChat('ai', t('请求失败，请稍后再试'));
  } finally {
    aiBusyChat = false; btn.disabled = false;
    if (App.page === 'ai') aiRenderLog();          // 请求结束：刷新调试日志
  }
}

/* ---------- 智能记账（只出草稿，确认才写入） ---------- */
async function aiBookkeep() {
  if (aiBusyBk) return;
  const input = $('#aiBkInput');
  const out = $('#aiBkOut');
  const msg = (input.value || '').trim();
  if (!msg) return;
  const btn = $('#btnAiBookkeep');
  aiBusyBk = true; aiSetBusy(btn, true);
  out.hidden = true;
  try {
    const month = curMonth();
    const records = Store.byScope(App.scope, month);
    /* 已配置真实模型且探测成功 → 走真实模型（带用户自然语言描述）；否则回退 Mock（Mock 忽略 message、出固定草稿） */
    const useLive = !!(window.AiLive && AiLive.aiLiveActive());
    const r = useLive
      ? await AiLive.aiLiveBookkeep({ message: msg, month: month, records: records })
      : await aiRequest({ task: 'bookkeep', month, records, budget: null, mode: aiConsentMode() });
    if (!r.ok) { aiShowError(out, r.error && r.error.code); return; }
    const drafts = r.data.drafts || [];
    if (!drafts.length) { aiShowError(out, 'empty-response'); return; }
    aiRenderDrafts(drafts, out);
  } catch (e) {
    /* 异常不让草稿流中断：给用户明确反馈，绝不写入账本 */
    aiShowError(out, null, t('请求失败，请稍后再试'));
  } finally {
    aiBusyBk = false; aiSetBusy(btn, false);
  }
}

function aiRenderDrafts(drafts, out) {
  const rows = drafts.map(d => {
    const typeZh = d.type === 'income' ? t('收入') : t('支出');
    return '<div class="aidraft__row">' +
      '<span class="aidraft__type">' + escHtml(typeZh) + '</span>' +
      '<span class="aidraft__cat">' + escHtml(catLabelOf(d.catId, d.type)) + '</span>' +
      '<span class="aidraft__amt">' + money(d.amount) + '</span>' +
      '<span class="aidraft__date">' + escHtml(d.date) + '</span>' +
      (d.note ? '<span class="aidraft__note">' + escHtml(d.note) + '</span>' : '') +
    '</div>';
  }).join('');
  out.innerHTML = '<div class="card aidraft">' +
    '<p class="aidraft__title">' + t('确认以下草稿？') + '</p>' +
    rows +
    '<div class="aidraft__acts">' +
      '<button class="setbtn" id="btnAiCancelBk">' + t('取消') + '</button>' +
      '<button class="setbtn setbtn--primary" id="btnAiConfirmBk">' + t('确认记入') + '</button>' +
    '</div>' +
  '</div>';
  out.hidden = false;
  $('#btnAiCancelBk').addEventListener('click', () => {   // 取消：不写任何记录
    out.hidden = true; out.innerHTML = '';
    toast(t('已取消草稿'));
  });
  $('#btnAiConfirmBk').addEventListener('click', () => aiConfirmDrafts(drafts, out));
}

/** 用户明确确认后才写账本（模型/AI 层不碰 Store）
 *  · 防重入：进入即禁用确认按钮，杜绝连点重复写入
 *  · 校验：每条草稿过**现有** aiValidateDraft（字段/金额/日期/分类/项目白名单），
 *    不合格的直接拒写并给出原因，绝不把未知分类或非法金额写进账本 */
function aiConfirmDrafts(drafts, out) {
  const btn = $('#btnAiConfirmBk');
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;

  const projectIds = (Store.projects || []).map(p => p.id);
  const added = [];
  const rejected = [];
  for (const d of drafts) {
    const cats = ((typeof CATS !== 'undefined' && (CATS[d.type] || CATS.expense)) || []).map(c => c.id);
    const v = aiValidateDraft(d, { catIds: cats, projectIds: projectIds, defaultProjectId: 'daily' });
    if (!v.ok) { rejected.push(v.error && v.error.code); continue; }
    const rec = Store.add({
      type: v.data.type, catId: v.data.catId, amount: v.data.amount,
      date: v.data.date, note: v.data.note || '', projectId: v.data.projectId || 'daily'
    });
    if (rec) added.push(rec.id); else rejected.push('save-failed');
  }

  if (!added.length) {
    const why = rejected.length ? aiErrText(rejected[0]) : t('保存失败，数据未写入');
    aiShowError(out, null, t('草稿内容不合法，未写入') + '：' + why);
    toast(t('保存失败，数据未写入'));
    return;
  }

  toast(t('草稿已记入'));
  out.innerHTML = '<div class="card aidraft">' +
    '<p>' + t('草稿已记入') + '（' + added.length + '）' +
      (rejected.length ? '　<span class="aipet-err">' + t('部分草稿未写入') + '</span>' : '') +
    '</p>' +
    '<div class="aidraft__acts"><button class="setbtn" id="btnAiUndoBk">' + t('撤销') + '</button></div>' +
  '</div>';
  out.hidden = false;
  const undoBtn = $('#btnAiUndoBk');
  undoBtn.addEventListener('click', () => {
    if (undoBtn.disabled) return;
    undoBtn.disabled = true;
    let okAll = true;
    for (const id of added) { if (!Store.remove(id)) okAll = false; }   // 只撤销本次新增
    toast(okAll ? t('已撤销记入') : t('保存失败，数据未写入'));
    if (okAll) out.hidden = true; else undoBtn.disabled = false;
  });
}

function aiShowError(out, code, rawMsg) {
  const msg = rawMsg || aiAnyErrText(code);   // 合并 Mock 与 live 两套错误码，统一本地化
  out.innerHTML = '<div class="card aistate aistate--err"><p>' + escHtml(msg) + '</p></div>';
  out.hidden = false;
}

function openSvMenu() { openSheet('sheetSvMenu'); }

/* ---------- 列表页 ---------- */
function renderSavings() {
  const box = $('#svList');
  const plans = Savings.plans;
  if (!plans.length) {
    box.innerHTML = `<div class="card"><div class="svempty">` +
      `<span class="svempty__ico">💰</span>` +
      `${t('暂无存钱计划')}<br>${t('点下方按钮，开始第一个存钱计划')}` +
      `</div></div>`;
    return;
  }
  box.innerHTML = plans.map(p => {
    const tgt = svTargetOf(p), dep = svDepositedOf(p);
    const pct = tgt > 0 ? Math.min(dep / tgt * 100, 100) : 0;
    const end = svEndDateOf(p);
    const range = end ? `${p.startDate} ~ ${end}` : `${p.startDate} ~ ${t('长期有效')}`;
    const left = Math.max(tgt - dep, 0);
    return `
    <section class="card svcard" data-svid="${p.id}">
      <div class="svcard__head">
        <span class="svcard__ico" style="background:${p.color}">${p.icon}</span>
        <div class="svcard__meta">
          <div class="svcard__name">${escHtml(p.name)}</div>
          <div class="svcard__range">${range}</div>
        </div>
        <span class="svcard__pct">${pct.toFixed(1)}%</span>
      </div>
      <div class="svcard__nums">
        <span>${t('剩余')} <b>${svMoney(left)}</b></span>
        <span>${t('已存')} ${p.deposits.length} ${t('笔')}</span>
      </div>
      <div class="bbar"><i class="bbar__fill" style="width:${pct}%"></i></div>
      <div class="svcard__foot">
        <span class="svcard__saved">${svMoney(dep)}</span>
        <span class="svcard__total">${t('总共')} <b>${svMoney(tgt)}</b></span>
      </div>
      ${p.projectId ? (() => {
        const pj = Store.project(p.projectId);
        return pj ? `<button class="svcard__projlink" data-goproj="${escHtml(pj.id)}">` +
          `${t('关联项目')}：${escHtml(pj.name)} →</button>` : '';
      })() : ''}
    </section>`;
  }).join('');
}

/* ---------- 添加计划：选存钱法 ---------- */
function openSvAdd() {
  $('#svMethodList').innerHTML = Object.keys(SV_METHODS).map(k => {
    const m = SV_METHODS[k];
    return `
    <button class="svmethod" data-svm="${k}">
      <span class="svmethod__ico" style="background:${m.color}">${m.icon}</span>
      <span class="svmethod__body">
        <span class="svmethod__name">${t(m.name)}</span>
        <span class="svmethod__desc">${t(SV_DESC[k])}</span>
      </span>
    </button>`;
  }).join('');
  openSheet('sheetSvAdd');
}

/* ---------- 新建计划参数表单 ---------- */
function svOpenForm(method) {
  svFormMethod = method;
  const m = SV_METHODS[method];
  if (!m) return;
  $('#svFormTitle').textContent = t(m.name);
  const today = ymd(new Date());
  let html = `<div class="field"><label class="field__label">${t('开始日期')}</label>` +
    `<input type="date" class="noteinput" id="svStartDate" value="${today}"></div>`;
  // 关联项目（Phase 项目分账）：不关联 / 已有项目。只建立引用，不产生交易、不改金额。
  const svProjOpts = (Store.projects || []).map(pj =>
    `<option value="${escHtml(pj.id)}">${escHtml(pj.name)}</option>`).join('');
  html += `<div class="field"><label class="field__label">${t('关联项目')}</label>` +
    `<select class="noteinput" id="svProject">` +
    `<option value="">${t('不关联项目')}</option>${svProjOpts}</select>` +
    `<p class="field__hint">${t('关联只用于查看与跳转，不产生交易、不改变项目余额')}</p></div>`;

  if (method === 'flex') {
    html += `<div class="field"><label class="field__label">${t('目标金额')}</label>` +
      `<input type="number" class="noteinput" id="svTarget" inputmode="decimal" min="0" step="0.01" placeholder="0.00"></div>`;
  } else if (method === 'd365') {
    // 365法：方向可选（递增 = 先易后难；递减 = 先难后易）；总额都是 66,795
    html += `<div class="field"><label class="field__label">${t('方向')}</label>` +
      `<div class="seg" id="svDirSeg" data-val="asc">` +
      `<button type="button" class="seg__btn is-active" data-svdir="asc">${t('递增')}</button>` +
      `<button type="button" class="seg__btn" data-svdir="desc">${t('递减')}</button></div>` +
      `<p class="field__hint">${t('两种方向总额都是 66,795 元；存入顺序随时可打乱')}</p></div>`;
  } else if (method === 'w52' || method === 'w52r') {
    // 52周法：起步金额与每周递增可自定义（1/1 = 迷你版 1,378；10/10 = 标准版 13,780）
    html += `<div class="field field--row"><div>` +
      `<label class="field__label">${t('起步金额')}</label>` +
      `<input type="number" class="noteinput" id="svBase" inputmode="decimal" min="0" step="0.01" value="1"></div>` +
      `<div><label class="field__label">${t('每周递增')}</label>` +
      `<input type="number" class="noteinput" id="svStep" inputmode="decimal" min="0" step="0.01" value="1"></div>` +
      `</div>` +
      `<p class="field__hint">${t('1 元起步累计 1,378 元；10 元起步累计 13,780 元')}</p>`;
  } else if (method === 'fixed' || method === 'd12' || method === 'd36') {
    html += `<div class="field"><label class="field__label">${t('每期金额')}</label>` +
      `<input type="number" class="noteinput" id="svPerAmount" inputmode="decimal" min="0" step="0.01" placeholder="0.00"></div>`;
    if (method === 'fixed') {
      html += `<div class="field"><label class="field__label">${t('期数')}</label>` +
        `<input type="number" class="noteinput" id="svTimes" inputmode="numeric" min="1" step="1" value="10"></div>`;
      html += `<div class="field"><label class="field__label">${t('周期')}</label>` +
        `<div class="seg" id="svPeriodSeg" data-val="month">` +
        `<button type="button" class="seg__btn is-active" data-svper="month">${t('每月')}</button>` +
        `<button type="button" class="seg__btn" data-svper="week">${t('每周')}</button></div></div>`;
    }
  }
  html += `<button class="pad__save" id="svCreateBtn">${t('创建计划')}</button>`;
  $('#svFormBody').innerHTML = html;
  closeSheet('sheetSvAdd');
  openSheet('sheetSvForm');
}

function svCreate() {
  const method = svFormMethod;
  if (!method) return;
  const input = { method, startDate: $('#svStartDate').value };
  const svProjectSel = $('#svProject');
  input.projectId = svProjectSel && svProjectSel.value ? svProjectSel.value : null;
  if (method === 'flex') {
    input.target = parseFloat($('#svTarget').value);
  } else if (method === 'd365') {
    input.dir = ($('#svDirSeg') && $('#svDirSeg').dataset.val) || 'asc';
  } else if (method === 'w52' || method === 'w52r') {
    input.base = parseFloat($('#svBase').value);
    input.step = parseFloat($('#svStep').value);   // 非法值由数据层回落默认 1
  } else if (method === 'fixed' || method === 'd12' || method === 'd36') {
    input.perAmount = parseFloat($('#svPerAmount').value);
    if (method === 'fixed') {
      input.times = parseInt($('#svTimes').value, 10);
      input.period = $('#svPeriodSeg').dataset.val || 'month';
    }
  }
  const p = Savings.addPlan(input);
  if (!p) { toast(t('请检查金额与日期')); return; }
  closeSheet('sheetSvForm');
  renderSavings();
  toast(t('已创建'));
}

/* ---------- 计划详情 ---------- */
function svOpenPlan(id) {
  if (!Savings.plans.find(x => x.id === id)) return;
  svOpenId = id;
  svPickSeq = null;          // 换一个计划，选中态作废
  renderSvPlan();
  openSheet('sheetSvPlan');
}

/* 编辑计划名称 / 关联项目（Phase 11 / 4.1） */
let svEditId = null;
function openSvEdit() {
  const p = Savings.plans.find(x => x.id === svOpenId);
  if (!p) return;
  svEditId = p.id;
  $('#svEditName').value = p.name || '';
  $('#svEditProject').innerHTML =
    `<option value="">${escHtml(t('不关联项目'))}</option>` +
    Store.projects.map(pr => `<option value="${escHtml(pr.id)}"${
      pr.id === p.projectId ? ' selected' : ''}>${escHtml(pr.name)}</option>`).join('');
  openSheet('sheetSvEdit');
}

function saveSvEdit() {
  if (!svEditId) return;
  const name = ($('#svEditName').value || '').trim();
  const pid = $('#svEditProject').value || null;
  if (!Savings.updatePlan(svEditId, { name, projectId: pid })) {
    toast(Savings.lastError === 'name-too-long'
      ? t('计划名称最多 {0} 字', Savings.NAME_MAX)
      : t('保存失败，数据未写入'));
    return;
  }
  closeSheet('sheetSvEdit');
  renderSvPlan();
  renderSavings();
  if (projDetailId && !$('#sheetProjDetail').hidden) renderProjDetail();
  toast(t('已保存'));
}

function renderSvPlan() {
  const p = Savings.plans.find(x => x.id === svOpenId);
  if (!p) { closeSheet('sheetSvPlan'); return; }
  const box = $('#svPlanBody');
  const tgt = svTargetOf(p), dep = svDepositedOf(p);
  const pct = tgt > 0 ? Math.min(dep / tgt * 100, 100) : 0;
  const end = svEndDateOf(p);
  const range = end ? `${p.startDate} ~ ${end}` : `${p.startDate} ~ ${t('长期有效')}`;
  const left = Math.max(tgt - dep, 0);

  /* 排期索引（排期法才有） */
  const sched = p.method !== 'flex' ? (svScheduleOf(p) || []) : null;
  const depBySeq = {};
  if (sched) p.deposits.forEach(d => { if (d.seq !== null && d.seq !== undefined) depBySeq[d.seq] = d; });

  /* 存入区 */
  const next = svNextOf(p);
  let depHtml = '';
  if (sched && !next) {
    depHtml = `<div class="svnext">${t('已全部存完 🎉')}</div>`;
  } else {
    // 默认存「下一期」；点过排期行则存选中的那期 —— 365法/52周法的真实玩法
    // 就是「顺序随你打乱，存一期划一格」，发工资先存大额完全合法。
    const pick = (sched && svPickSeq)
      ? sched.find(x => x.seq === svPickSeq && !depBySeq[x.seq])
      : null;
    const target = pick || next;
    const sug = target ? target.amount : null;
    const hint = !sched
      ? t('灵活存钱：每次金额随你定')
      : pick
        ? t('已选：第{0}期（{1}），应存 {2}', pick.seq, svSeqDate(p, pick.seq), svMoney(pick.amount))
        : t('下一期：第{0}期（{1}），应存 {2}', next.seq, svSeqDate(p, next.seq), svMoney(next.amount));
    depHtml = `
      <div class="svnext">${hint}</div>
      <div class="field"><label class="field__label">${t('金额')}</label>
        <input type="number" class="noteinput" id="svDepAmt" inputmode="decimal" min="0" step="0.01"
          ${sug !== null ? `value="${sug}"` : 'placeholder="0.00"'}></div>
      <div class="field"><label class="field__label">${t('日期')}</label>
        <input type="date" class="noteinput" id="svDepDate" value="${ymd(new Date())}"></div>
      <button class="pad__save" id="svDepositBtn">${t('存入')}</button>`;
  }

  /* 排期区（排期法才有，含每期应存日期） */
  let periodHtml = '';
  if (sched) {
    periodHtml = `<div class="svperiods"><div class="svperiods__title">${t('排期列表')}</div><div class="svplist">` +
      sched.map(x => {
        const d = depBySeq[x.seq];
        const due = svSeqDate(p, x.seq);
        if (d) {
          return `<button type="button" class="svprow is-done" disabled>
            <span class="svprow__seq">${t('第{0}期', x.seq)}<span class="svdepdate"> ${due}</span></span>
            <span class="svprow__amt">${svMoney(x.amount)}</span>
            <span class="svprow__st">✓ ${t('已存')}<span class="svdepdate"> ${d.date}</span></span>
          </button>`;
        }
        return `<button type="button" class="svprow${svPickSeq === x.seq ? ' is-pick' : ''}" data-svseq="${x.seq}" data-svamt="${x.amount}">
          <span class="svprow__seq">${t('第{0}期', x.seq)}<span class="svdepdate"> ${due}</span></span>
          <span class="svprow__amt">${svMoney(x.amount)}</span>
          <span class="svprow__st">${t('待存')}</span>
        </button>`;
      }).join('') + `</div></div>`;
  }

  /* 存入历史 */
  const hist = p.deposits.slice().sort((a, b) =>
    a.date === b.date ? (a.id < b.id ? 1 : -1) : (a.date < b.date ? 1 : -1));
  const histHtml = `<div class="svhists"><div class="svperiods__title">${t('存入记录')}</div>` +
    (hist.length
      ? hist.map(d => `
        <div class="svhist">
          <span class="svhist__date">${d.date}${d.seq !== null && d.seq !== undefined ? ' · ' + t('第{0}期', d.seq) : ''}</span>
          <span class="svhist__amt">+${svMoney(d.amount)}</span>
          <button class="svhist__del" data-svdel="${d.id}">${t('删除')}</button>
        </div>`).join('')
      : `<div class="svnext">${t('暂无存入记录')}</div>`) +
    `</div>`;

  box.innerHTML = `
    <div class="svhead">
      <span class="svhead__ico" style="background:${p.color}">${p.icon}</span>
      <div class="svhead__meta">
        <div class="svhead__name">${escHtml(p.name)}</div>
        <div class="svhead__range">${range}</div>
      </div>
      <span class="svhead__pct">${pct.toFixed(1)}%</span>
    </div>
    <div class="svnums">
      <span>${t('剩余')} <b>${svMoney(left)}</b></span>
      <span>${t('已存')} ${p.deposits.length} ${t('笔')}</span>
    </div>
    <div class="bbar"><i class="bbar__fill" style="width:${pct}%"></i></div>
    <div class="svfoot">
      <span class="svfoot__saved">${svMoney(dep)}</span>
      <span class="svfoot__total">${t('总共')} <b>${svMoney(tgt)}</b></span>
    </div>
    <div class="svdepform">${depHtml}</div>
    ${periodHtml}
    ${histHtml}
    <button class="linkbtn" id="svEditPlan">${t('编辑计划名称与关联项目')}</button>
    <button class="linkbtn" id="svDelPlan">${t('删除计划')}</button>`;
}

/** 存入一笔（读详情弹层里的表单；排期法默认下一期，点选过排期行则存选中期） */
function svDeposit() {
  const p = Savings.plans.find(x => x.id === svOpenId);
  if (!p) return;
  const amtEl = $('#svDepAmt'), dateEl = $('#svDepDate');
  if (!amtEl || !dateEl) return;
  const amt = parseFloat(amtEl.value);
  if (!(amt > 0)) { toast(t('请输入金额')); return; }
  let seq = null;
  if (p.method !== 'flex') {
    const sched = svScheduleOf(p) || [];
    const done = svDoneSeqs(p);
    // 选中态已失效（被删/已存）就回落到下一期
    const pick = svPickSeq
      ? sched.find(x => x.seq === svPickSeq && !done.has(x.seq))
      : null;
    const target = pick || svNextOf(p);
    if (!target) return;
    seq = target.seq;
  }
  if (!Savings.deposit(p.id, { seq, date: dateEl.value, amount: amt })) {
    toast(t('保存失败，数据未写入'));
    return;
  }
  svPickSeq = null;
  renderSvPlan();
  renderSavings();
  toast(t('已存入'));
}

/* ---------- 事件绑定（存钱） ---------- */
function bindSavingsEvents() {
  // 顶栏 ⋮ 已在 bindEvents 全局绑定（打开更多菜单）
  $('#menuSavings').addEventListener('click', () => {
    closeSheet('sheetSvMenu');
    App.savFrom = App.page === 'savings' ? (App.savFrom || 'home') : App.page;
    go('savings');
  });
  $('#menuSettings').addEventListener('click', () => {
    closeSheet('sheetSvMenu');
    openSettings();
  });

  // 列表页
  $('#svList').addEventListener('click', e => {
    // 关联项目跳转优先（不冒泡到卡片详情）
    const link = e.target.closest('[data-goproj]');
    if (link) {
      const pid = link.dataset.goproj;
      if (Store.project(pid)) { App.scope = pid; go('proj'); }
      return;
    }
    const card = e.target.closest('[data-svid]');
    if (card) svOpenPlan(card.dataset.svid);
  });
  $('#btnSvAdd').addEventListener('click', openSvAdd);

  // 选存钱法
  $('#svMethodList').addEventListener('click', e => {
    const b = e.target.closest('[data-svm]');
    if (b) svOpenForm(b.dataset.svm);
  });

  // 参数表单
  $('#svFormBody').addEventListener('click', e => {
    const per = e.target.closest('#svPeriodSeg [data-svper]');
    if (per) {
      $$('#svPeriodSeg .seg__btn').forEach(x => x.classList.toggle('is-active', x === per));
      $('#svPeriodSeg').dataset.val = per.dataset.svper;
      return;
    }
    const dir = e.target.closest('#svDirSeg [data-svdir]');
    if (dir) {
      $$('#svDirSeg .seg__btn').forEach(x => x.classList.toggle('is-active', x === dir));
      $('#svDirSeg').dataset.val = dir.dataset.svdir;
      return;
    }
    if (e.target.closest('#svCreateBtn')) svCreate();
  });

  // 详情弹层（innerHTML 反复重建，统一在容器上委托）
  $('#svPlanBody').addEventListener('click', e => {
    // Phase 11：编辑名称 / 关联项目
    if (e.target.closest('#svEditPlan')) { openSvEdit(); return; }
    // 点待存期 → 选中它（存入时存这一期，而不是死板的「下一期」）
    const row = e.target.closest('.svprow[data-svseq]');
    if (row) {
      svPickSeq = parseInt(row.dataset.svseq, 10);
      renderSvPlan();          // 重画以更新高亮与提示行（金额按选中期预填）
      return;
    }
    // 删除一笔存入（两段确认）
    const del = e.target.closest('[data-svdel]');
    if (del) {
      if (!del.dataset.arm) {
        del.dataset.arm = '1';
        del.classList.add('is-arm');
        del.textContent = t('确认删除');
        return;
      }
      if (!Savings.removeDeposit(svOpenId, del.dataset.svdel)) { toast(t('保存失败，数据未写入')); return; }
      renderSvPlan();
      renderSavings();
      toast(t('已删除'));
      return;
    }
    if (e.target.closest('#svDepositBtn')) { svDeposit(); return; }
    // 删除整个计划（两段确认）
    const dp = e.target.closest('#svDelPlan');
    if (dp) {
      if (!dp.dataset.arm) { dp.dataset.arm = '1'; dp.textContent = t('再点一次确认删除'); return; }
      if (!Savings.removePlan(svOpenId)) { toast(t('保存失败，数据未写入')); return; }
      closeSheet('sheetSvPlan');
      renderSavings();
      toast(t('已删除'));
    }
  });
  $('#svEditSave').addEventListener('click', saveSvEdit);
}


/* =========================================================
   Wallet 2.0 —— 独立真实资产钱包（视图层）
   ---------------------------------------------------------
   · 与旧 Account「我的钱包」(#pageWallet) 完全分离，独立页面 #pageWallet2。
   · 所有余额走 Wallet2 纯函数现算，UI 不自带第二套算法。
   · 记账联动：表单新增「扣款项目 / 入账项目」卡，默认「不指定」。
   · 所有写操作检查返回值 + 保存按钮立即禁用，防快速连点重复提交。
   ========================================================= */

const W2_ICONS = ['💬', '🅰', '🏦', '💵', '🪪', '₿', '👛', '💳', '🏧', '📱'];
const W2_COLORS = ['#2f6df6', '#12a971', '#f0b429', '#ab47bc', '#ff7043',
                   '#26a69a', '#ec407a', '#5c6bc0', '#8d6e63', '#e5533d'];
let _w2EditId = null;        // 编辑中的钱包 id（null = 新建）
let _w2StId = null;          // 当前查看流水的钱包 id（用于从流水进入编辑）
let _w2EditIcon = '💬';
let _w2EditColor = '#2f6df6';
let _w2TransferBusy = false;
let _w2AdjustBusy = false;
let _w2EditBusy = false;
/* Phase4 用途分类：展开的分类 key 集合（仅内存，刷新默认收起；不新增 localStorage key） */
const _w2PurposeOpen = new Set();

/** Wallet 2.0 是否可用（核心模块加载成功） */
function w2ok() { return typeof Wallet2 !== 'undefined' && !!Wallet2.balanceOf; }

/** 钱包图标：优先自定义 icon，否则按类型取目录默认 */
function w2Icon(w) {
  if (!w) return '👛';
  if (w.icon) return w.icon;
  if (Wallet2 && Wallet2.typeInfo) return Wallet2.typeInfo(w.type).icon;
  return '👛';
}
/** 钱包显示副标题：银行显示「银行全名」，否则显示 provider 文案 */
function w2Sub(w) {
  if (!w) return '';
  if (w.type === 'bank' && Wallet2 && Wallet2.bankInfo) {
    const b = Wallet2.bankInfo(w.provider);
    return b ? b.name : (w.provider === 'custom' ? t('自定义银行') : w.provider);
  }
  if (w.provider === 'wechat') return t('微信支付');
  if (w.provider === 'alipay') return t('支付宝');
  return w.provider && w.provider !== 'custom' ? w.provider : t('自定义钱包');
}
/** 分组顺序：微信 / 支付宝 / 银行卡 / 其他 */
const W2_GROUP_ORDER = ['wechat', 'alipay', 'bank', 'cash', 'campus', 'digital', 'other'];
function w2GroupLabel(type) {
  const map = { wechat: '微信', alipay: '支付宝', bank: '银行卡' };
  return t(map[type] || '其他');
}

/** 渲染钱包首页（总资产 + 分组卡片 + 空状态 + 首次引导） */
/** Phase4 渲染「按用途查看余额」（金额来自真实钱包实时计算；展开态仅内存） */
function renderW2Purpose() {
  const box = $('#w2Purpose');
  const host = $('#w2PurposeList');
  if (!box || !host || !w2ok()) return;
  const groups = Wallet2.purposeTotals(Store.wallets, Store.records);
  if (!groups.length) { box.hidden = true; return; }
  box.hidden = false;
  let html = '';
  groups.forEach(g => {
    const open = _w2PurposeOpen.has(g.key);
    const ratio = g.ratio.toFixed(2) + '%';
    html += `<div class="w2p" data-purpose="${escHtml(g.key)}">
      <button class="w2p__head" data-purpose-toggle="${escHtml(g.key)}" aria-expanded="${open ? 'true' : 'false'}">
        <span class="w2p__caret">${open ? '▾' : '▸'}</span>
        <span class="w2p__name">${escHtml(g.name)}</span>
        <span class="w2p__meta">${g.count} ${t('个钱包')}</span>
        <span class="w2p__right">
          <span class="w2p__bal">${escHtml(money(g.balance))}</span>
          <span class="w2p__ratio">${escHtml(ratio)}</span>
        </span>
      </button>`;
    if (open) {
      html += `<div class="w2p__detail">`;
      g.wallets.forEach(item => {
        const w = item.wallet;
        html += `<div class="w2p__row">
          <span class="w2p__row-name">${escHtml(w.name)}</span>
          <span class="w2p__row-bal">${escHtml(money(item.balance))}</span>
        </div>`;
      });
      html += `<div class="w2p__sum"><span>${t('分类合计')}</span><b>${escHtml(money(g.balance))}</b></div></div>`;
    }
    html += `</div>`;
  });
  host.innerHTML = html;
}

function renderWallet2() {
  if (!walletIsUnlocked()) return;   // PIN 未解锁：绝不渲染钱包金额

  if (!w2ok()) return;
  const total = Wallet2.totalAssets(Store.wallets, Store.records);
  const totalEl = $('#w2Total');
  if (totalEl) totalEl.textContent = money(total);
  const ledger = ledgerMonthBalance(App.homeMonth);
  $('#w2LedgerLabel').textContent = t('{0}末总账结余', monthLabel(App.homeMonth));
  $('#w2LedgerTotal').textContent = moneySigned(ledger.balance);
  const parts = ledger.wallets.map(([id, value]) => [id, Store.wallet(id).name, value]);
  parts.push(['unassigned', t('未关联钱包的流水净额'), ledger.unassigned],
    ['opening', t('计入总账的项目初始余额'), ledger.opening]);
  $('#w2LedgerParts').innerHTML = parts.map(([id, label, value]) => `
    <div class="w2-ledger__row">
      <span class="w2-ledger__name">${escHtml(label)}</span>
      <span class="w2-ledger__value" data-ledger-part="${escHtml(id)}">${moneySigned(value)}</span>
    </div>`).join('');

  /* Phase4 按用途查看余额：金额来自 Wallet2.purposeTotals（实时，无快照）。
     每个用途可展开/收起明细，展开态仅内存，刷新默认收起。 */
  renderW2Purpose();

  const list = $('#w2List');
  const empty = $('#w2Empty');
  const acts = $('#w2Acts');
  if (!list) return;

  if (!Store.wallets.length) {
    list.innerHTML = '';
    if (empty) empty.hidden = false;
    if (acts) acts.hidden = true;
  } else {
    if (empty) empty.hidden = true;
    if (acts) acts.hidden = false;
    // 分组
    const groups = {};
    Store.wallets.forEach(w => {
      const g = (w.type === 'wechat' || w.type === 'alipay' || w.type === 'bank') ? w.type : 'other';
      (groups[g] || (groups[g] = [])).push(w);
    });
    const order = ['wechat', 'alipay', 'bank', 'other'];
    let html = '';
    order.forEach(g => {
      if (!groups[g] || !groups[g].length) return;
      html += `<div class="w2-group">${escHtml(w2GroupLabel(g))}</div>`;
      groups[g].forEach(w => {
        const bal = Wallet2.balanceOf(w, Store.records);
        const last = Wallet2.lastActivity(w, Store.records);
        let recent = '';
        if (last) {
          const sign = last.delta >= 0 ? '+' : '−';
          const amt = money(Math.abs(last.delta)).replace('¥ ', '¥');
          recent = `<p class="w2-card__recent">${t('最近')}：${escHtml(last.label)} ${sign}${escHtml(amt)}</p>`;
        }
        const offTag = w.enabled === false ? `<span class="w2-card__tag">${t('已停用')}</span>` : '';
        html += `<button class="w2-card ${w.enabled === false ? 'w2-card--off' : ''}" data-w2wallet="${escHtml(w.id)}">
          <span class="w2-card__top">
            <span class="w2-card__ico" style="background:${escHtml(w.color || '#2f6df6')}1a">${escHtml(w2Icon(w))}</span>
            <span class="w2-card__body">
              <span class="w2-card__name">${escHtml(w.name)}${offTag}</span>
              <span class="w2-card__sub">${escHtml(w2Sub(w))}</span>
            </span>
            <span class="w2-card__bal">${escHtml(money(bal))}</span>
          </span>
          ${recent}
        </button>`;
      });
    });
    list.innerHTML = html;
  }

  // 首次引导：一键落地到 ledger_v2_wallets 之外的独立标记（用 wallets key 里是否为空判断）
  // 只有「从未有过钱包」且未点过「知道了」才显示；不每次进入都弹。
  const intro = $('#w2Intro');
  if (intro) {
    const seen = Store.readW2IntroSeen ? Store.readW2IntroSeen() : false;
    intro.hidden = seen || Store.wallets.length > 0;
  }
}

/** 打开钱包编辑弹层（newWalletId=null 表示新建） */
function openW2Edit(id) {
  _w2EditId = id || null;
  _w2EditBusy = false;
  const w = id ? Store.wallet(id) : null;
  const title = $('#w2EditTitle');
  if (title) title.textContent = w ? t('编辑钱包') : t('添加钱包');

  const type = w ? w.type : 'wechat';
  $$('#w2TypeSeg [data-w2type]').forEach(b => {
    b.classList.toggle('is-active', b.dataset.w2type === type);
    b.disabled = !!w; // 编辑时类型不可改（避免 provider 语义错乱）
  });
  _w2SyncTypeFields(type, w ? w.provider : 'wechat');

  const nameEl = $('#w2Name');
  if (nameEl) nameEl.value = w ? w.name : '';
  const obEl = $('#w2Ob');
  if (obEl) { obEl.value = w ? w.openingBalance : 0; obEl.disabled = !!w; }

  /* Phase4：资金用途下拉（数据驱动；旧钱包无字段→其他）。分类名走 i18n。 */
  const ps = $('#w2PurposeSel');
  if (ps) {
    const cats = (Wallet2 && Wallet2.PURPOSE_CATEGORIES) || [];
    const cur = w ? Wallet2.purposeOf(w) : '其他';
    ps.innerHTML = cats.map(c => `<option value="${escHtml(c.key)}"${c.key === cur ? ' selected' : ''}>${escHtml(t(c.name))}</option>`).join('');
  }

  _w2EditIcon = w && w.icon ? w.icon : '💬';
  _w2EditColor = w && w.color ? w.color : W2_COLORS[0];
  _w2RenderIcons();
  _w2RenderColors();

  const saveBtn = $('#w2EditSave');
  const arcBtn = $('#w2EditArchive');
  const delBtn = $('#w2EditDelete');
  if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = w ? t('保存修改') : t('添加钱包'); }
  if (arcBtn) arcBtn.hidden = !w;
  if (delBtn) {
    delBtn.hidden = !w;
    if (w) {
      const used = Store.hasWalletLinks(w.id);
      delBtn.disabled = used;
      delBtn.textContent = used ? t('有关联记录，请用停用归档') : t('删除钱包');
      if (arcBtn) arcBtn.textContent = w.enabled === false ? t('恢复启用') : t('停用钱包');
    }
  }
  openSheet('sheetW2Edit');
}

/** 类型切换时：银行卡显示银行下拉；同步默认名称/图标/颜色 */
function _w2SyncTypeFields(type, provider) {
  const bankField = $('#w2BankField');
  const bankSel = $('#w2Bank');
  if (bankField) bankField.hidden = type !== 'bank';
  if (bankSel && type === 'bank' && Wallet2) {
    bankSel.innerHTML = Wallet2.BANKS.map(b =>
      `<option value="${escHtml(b.id)}"${b.id === provider ? ' selected' : ''}>${escHtml(b.name)}</option>`
    ).join('') + `<option value="custom"${provider === 'custom' ? ' selected' : ''}>${t('自定义银行')}</option>`;
  }
  // 新建时按类型给一个合理的默认名
  if (!_w2EditId) {
    const nameEl = $('#w2Name');
    if (nameEl && !nameEl.value) {
      if (type === 'wechat') nameEl.value = '微信';
      else if (type === 'alipay') nameEl.value = '支付宝';
      else if (type === 'bank' && bankSel) {
        const b = Wallet2 && Wallet2.bankInfo(bankSel.value);
        nameEl.value = b ? b.name : '银行卡';
      } else nameEl.value = '';
    }
    const defIcon = { wechat: '💬', alipay: '🅰', bank: '🏦', custom: '👛' }[type] || '👛';
    _w2EditIcon = defIcon;
    _w2RenderIcons();
  }
}

function _w2RenderIcons() {
  const box = $('#w2Icons');
  if (!box) return;
  box.innerHTML = W2_ICONS.map(ic =>
    `<button type="button" class="w2-icon ${ic === _w2EditIcon ? 'is-active' : ''}" data-w2icon="${escHtml(ic)}">${escHtml(ic)}</button>`
  ).join('');
}
function _w2RenderColors() {
  const box = $('#w2Colors');
  if (!box) return;
  box.innerHTML = W2_COLORS.map(c =>
    `<button type="button" class="w2-color ${c === _w2EditColor ? 'is-active' : ''}" data-w2color="${escHtml(c)}" style="background:${escHtml(c)}"></button>`
  ).join('');
}

/** 保存钱包（新增 / 编辑）。防快速连点：进入即锁按钮 + busy 旗标 */
function saveW2Edit() {
  if (_w2EditBusy) return;
  const nameEl = $('#w2Name'), obEl = $('#w2Ob');
  const name = nameEl ? nameEl.value.trim() : '';
  if (!name) { toast(t('请填写钱包名称')); return; }
  const obRaw = obEl ? obEl.value : 0;
  const ob = Number(obRaw);
  if (!Number.isFinite(ob) || ob < 0) { toast(t('初始余额不合法')); return; }

  const activeTypeBtn = $('#w2TypeSeg .is-active');
  const type = _w2EditId ? (Store.wallet(_w2EditId) || {}).type : (activeTypeBtn ? activeTypeBtn.dataset.w2type : 'other');
  let provider = type;
  if (type === 'bank') {
    const bankSel = $('#w2Bank');
    provider = bankSel ? bankSel.value : 'custom';
  }

  _w2EditBusy = true;
  const saveBtn = $('#w2EditSave');
  if (saveBtn) saveBtn.disabled = true;

  /* Phase4：资金用途（与 type 独立）。改用途不改余额、不产生流水。 */
  const ps = $('#w2PurposeSel');
  const purposeCategory = (ps && ps.value) ? ps.value : '其他';

  let ok = false;
  if (_w2EditId) {
    ok = !!Store.updateWallet(_w2EditId, { name, icon: _w2EditIcon, color: _w2EditColor, purposeCategory });
  } else {
    ok = !!Store.createWallet({
      type, provider, name, openingBalance: ob, icon: _w2EditIcon, color: _w2EditColor, purposeCategory
    });
  }
  if (!ok) {                       // 失败：解锁允许重试（如写盘配额问题）
    _w2EditBusy = false;
    if (saveBtn) saveBtn.disabled = false;
    toast(t('保存失败，数据未写入'));
    return;
  }
  // 成功：保持 busy=true 直到下次打开弹层才解锁 —— 防同步连点重复新建。
  closeSheet('sheetW2Edit');
  renderWallet2();
  renderAdd(); // 记一笔里的钱包选择器数据可能变化
  toast(_w2EditId ? t('已更新钱包') : t('钱包已添加'));
}

/** 删除 / 停用钱包入口 */
function w2Archive() {
  if (!_w2EditId) return;
  const w = Store.wallet(_w2EditId);
  if (!w) return;
  const restore = w.enabled === false;
  if (!restore && !confirm(t('停用后该钱包不计入总资产，历史记录保留。确定停用？'))) return;
  if (!Store.setWalletEnabled(_w2EditId, restore)) { toast(t('操作失败')); return; }
  closeSheet('sheetW2Edit');
  renderWallet2();
  toast(restore ? t('已恢复启用') : t('已停用钱包'));
}
function w2Delete() {
  if (!_w2EditId) return;
  const w = Store.wallet(_w2EditId);
  if (!w) return;
  if (Store.hasWalletLinks(_w2EditId)) {
    toast(t('钱包「{0}」有关联的记账记录或流水；为保护历史数据，请用「停用钱包」归档（记录保留）。', w.name));
    return;
  }
  if (!confirm(t('确定删除钱包「{0}」？该钱包无关联记录，删除后不影响任何历史交易；此操作不可撤销。', w.name))) return;
  if (!Store.removeWallet(_w2EditId)) { toast(t('删除失败，数据未写入')); return; }
  closeSheet('sheetW2Edit');
  renderWallet2();
  renderAdd();
  refreshWalletViews();
  toast(t('已删除钱包'));
}

/** 打开转账弹层（预置可用钱包到下拉） */
function openW2Transfer() {
  if (!walletIsUnlocked()) { requireWalletUnlock(() => openW2Transfer()); return; }

  _w2TransferBusy = false;
  const enabled = Store.wallets.filter(w => w.enabled !== false);
  const opts = enabled.map(w => `<option value="${escHtml(w.id)}">${escHtml(w.name)} · ${escHtml(money(Wallet2.balanceOf(w, Store.records)))}</option>`).join('');
  const from = $('#w2TfFrom'), to = $('#w2TfTo');
  if (from) from.innerHTML = opts;
  if (to) to.innerHTML = opts;
  if (to && enabled.length > 1) to.selectedIndex = 1;
  const amt = $('#w2TfAmount'); if (amt) amt.value = '';
  const note = $('#w2TfNote'); if (note) note.value = '';
  const save = $('#w2TfSave'); if (save) { save.disabled = false; save.textContent = t('确认转账'); }
  if (enabled.length < 2) { toast(t('至少需要两个启用的钱包才能转账')); return; }
  openSheet('sheetW2Transfer');
}
function saveW2Transfer() {
  if (_w2TransferBusy) return;
  const from = $('#w2TfFrom'), to = $('#w2TfTo'), amtEl = $('#w2TfAmount'), noteEl = $('#w2TfNote');
  const fromId = from ? from.value : '', toId = to ? to.value : '';
  const amt = Number(amtEl ? amtEl.value : 0);
  if (!fromId || !toId || fromId === toId) { toast(t('请选择两个不同的钱包')); return; }
  if (!(amt > 0)) { toast(t('请输入正确的转账金额')); return; }

  _w2TransferBusy = true;
  const save = $('#w2TfSave'); if (save) { save.disabled = true; save.textContent = t('转账中…'); }
  const r = Store.addWalletTransfer({
    fromWalletId: fromId, toWalletId: toId, amount: amt,
    date: ymd(new Date()), note: noteEl ? noteEl.value.trim() : ''
  });
  if (!r) {                        // 失败解锁允许重试
    _w2TransferBusy = false;
    if (save) { save.disabled = false; save.textContent = t('确认转账'); }
    toast(t('转账失败，数据未写入'));
    return;
  }
  // 成功保持锁定直到下次打开 —— 防同步连点只扣一次
  closeSheet('sheetW2Transfer');
  renderWallet2();
  const fw = Store.wallet(fromId), tw = Store.wallet(toId);
  toast(t('已转账 · {0} −{1} → {2}', fw ? fw.name : '', money(amt).replace('¥ ', '¥'), tw ? tw.name : ''));
}

/** 打开余额调整弹层 */
function openW2Adjust(presetWalletId) {
  if (!walletIsUnlocked()) { requireWalletUnlock(() => openW2Adjust(presetWalletId)); return; }

  _w2AdjustBusy = false;
  const all = Store.wallets;
  const opts = all.map(w => `<option value="${escHtml(w.id)}">${escHtml(w.name)}${w.enabled === false ? '（' + t('已停用') + '）' : ''}</option>`).join('');
  const sel = $('#w2AdjWallet');
  if (sel) {
    sel.innerHTML = opts;
    if (presetWalletId) sel.value = presetWalletId;
  }
  _w2UpdateAdjCurrent();
  const target = $('#w2AdjTarget'); if (target) target.value = '';
  const note = $('#w2AdjNote'); if (note) note.value = '';
  const save = $('#w2AdjSave'); if (save) { save.disabled = false; save.textContent = t('确认调整'); }
  if (!all.length) { toast(t('请先添加一个钱包')); return; }
  openSheet('sheetW2Adjust');
}
function _w2UpdateAdjCurrent() {
  const sel = $('#w2AdjWallet'), hint = $('#w2AdjCurrent');
  if (!sel || !hint) return;
  const w = Store.wallet(sel.value);
  if (!w) { hint.textContent = ''; return; }
  const bal = Wallet2.balanceOf(w, Store.records);
  hint.innerHTML = t('当前显示') + '：<span class="w2-cur-bal">' + escHtml(money(bal)) + '</span>';
}
function saveW2Adjust() {
  if (_w2AdjustBusy) return;
  const sel = $('#w2AdjWallet'), targetEl = $('#w2AdjTarget'), noteEl = $('#w2AdjNote');
  const walletId = sel ? sel.value : '';
  const target = Number(targetEl ? targetEl.value : NaN);
  if (!walletId) { toast(t('请选择钱包')); return; }
  if (!Number.isFinite(target) || target < 0) { toast(t('请输入正确的目标余额')); return; }

  _w2AdjustBusy = true;
  const save = $('#w2AdjSave'); if (save) { save.disabled = true; save.textContent = t('调整中…'); }
  const r = Store.adjustWallet({
    walletId, target, date: ymd(new Date()), note: noteEl ? noteEl.value.trim() : ''
  });
  if (!r) {                        // 失败解锁允许重试
    _w2AdjustBusy = false;
    if (save) { save.disabled = false; save.textContent = t('确认调整'); }
    toast(t('调整失败，数据未写入'));
    return;
  }
  // 成功保持锁定直到下次打开
  closeSheet('sheetW2Adjust');
  renderWallet2();
  const w = Store.wallet(walletId);
  toast(t('已调整 · {0} 余额为 {1}', w ? w.name : '', money(target)));
}

/** 打开钱包流水弹层 */
function openW2Statement(walletId) {
  if (!walletIsUnlocked()) { requireWalletUnlock(() => openW2Statement(walletId)); return; }

  const w = Store.wallet(walletId);
  if (!w) return;
  _w2StId = walletId;   // Phase 12 修复：流水页的「编辑钱包」需要知道当前钱包
  const title = $('#w2StTitle');
  if (title) title.textContent = w.name;
  const balEl = $('#w2StBal');
  if (balEl) balEl.textContent = money(Wallet2.balanceOf(w, Store.records));
  const st = Wallet2.statement(w, Store.records);
  const list = $('#w2StList');
  if (!list) return;
  if (!st.length) {
    list.innerHTML = `<p class="empty__hint">${t('暂无流水')}</p>`;
    openSheet('sheetW2Statement');
    return;
  }
  const srcLabel = { record: t('记账'), transfer: t('转账'), adjust: t('调整') };
  let html = '', lastDay = '';
  st.forEach(x => {
    if (x.date !== lastDay) {
      lastDay = x.date;
      html += `<div class="w2-st-day">${escHtml(x.date.slice(5).replace('-', '/'))}</div>`;
    }
    const sign = x.delta >= 0 ? '+' : '−';
    const amt = money(Math.abs(x.delta)).replace('¥ ', '¥');
    html += `<div class="w2-st-row">
      <span class="w2-st-row__src w2-st-row__src--${escHtml(x.source)}">${escHtml(srcLabel[x.source] || x.source)}</span>
      <span class="w2-st-row__label">${escHtml(x.label)}</span>
      <span class="w2-st-row__amt ${x.delta >= 0 ? 'w2-st-row__amt--in' : 'w2-st-row__amt--out'}">${sign}${escHtml(amt)}</span>
    </div>`;
  });
  list.innerHTML = html;
  openSheet('sheetW2Statement');
}

/** 记一笔：打开「扣款项目 / 入账项目」选择器 */
function openW2Pick() {
  const isIncome = App.form.type === 'income';
  const title = $('#w2PickTitle');
  if (title) title.textContent = isIncome ? t('入账项目') : t('扣款项目');
  const cur = App.form.walletId || null;
  const list = $('#w2PickList');
  if (!list) return;
  let html = `<button class="optrow ${cur === null ? 'is-active' : ''} w2-pick-none" data-w2pick="">${t('不指定')}<span class="w2-pick-row__meta">${t('钱包余额不变')}</span></button>`;
  const groups = {};
  Store.wallets.forEach(w => {
    const g = (w.type === 'wechat' || w.type === 'alipay' || w.type === 'bank') ? w.type : 'other';
    (groups[g] || (groups[g] = [])).push(w);
  });
  ['wechat', 'alipay', 'bank', 'other'].forEach(g => {
    if (!groups[g] || !groups[g].length) return;
    html += `<div class="w2-pick-sec">${escHtml(w2GroupLabel(g))}</div>`;
    groups[g].forEach(w => {
      /* 锁定状态下不显示钱包余额（只显示名称），避免从记一笔入口泄露金额 */
      const balTxt = walletIsUnlocked() ? money(Wallet2.balanceOf(w, Store.records)) : '••••';
      const off = w.enabled === false ? '（' + t('已停用') + '）' : '';
      html += `<button class="optrow ${cur === w.id ? 'is-active' : ''}" data-w2pick="${escHtml(w.id)}">
        <span>${escHtml(w2Icon(w))} ${escHtml(w.name)}${off}</span>
        <span class="w2-pick-row__meta">${escHtml(balTxt)}</span>
      </button>`;
    });
  });
  html += `<button class="optrow" id="w2PickManage">＋ ${t('管理钱包')}</button>`;
  list.innerHTML = html;
  openSheet('sheetW2Pick');
}

/** 记一笔表单渲染：扣款/入账项目卡（Wallet 2.0，与旧 Account 卡相互独立） */
function renderW2OnAddForm() {
  const card = $('#walCard');
  if (!card) return;
  /* 没有钱包时隐藏此行 —— 用户还没建钱包，显示「不指定」毫无意义，
   * 也避免给老用户的记一笔页平白多出一块视觉噪声。建过钱包后才出现。 */
  if (!Store.wallets.length) { card.hidden = true; return; }
  card.hidden = false;
  const isIncome = App.form.type === 'income';
  const label = $('#walCardLabel');
  if (label) label.textContent = isIncome ? t('入账项目') : t('扣款项目');
  const wid = App.form.walletId || null;
  const w = wid ? Store.wallet(wid) : null;
  const nameEl = $('#walName');
  if (nameEl) nameEl.textContent = w ? w.name : t('不指定');
  const icoEl = $('#walIco');
  if (icoEl) { icoEl.textContent = w ? w2Icon(w) : '💳'; }
  const badge = $('#walBadge');
  if (badge) {
    if (w) {
      const sign = isIncome ? '+' : '−';
      badge.textContent = t('钱包') + ' ' + sign + money(App.form.amountStr ? Number(App.form.amountStr) : 0).replace('¥ ', '¥');
      badge.classList.remove('ownercard__badge--off');
    } else {
      badge.textContent = t('钱包余额不变');
      badge.classList.add('ownercard__badge--off');
    }
  }
}

/** 绑定 Wallet 2.0 全部事件（委托到 document，一次注册） */
function bindWallet2Events() {
  if (!w2ok()) return;
  // 一级 tab 由既有 [data-go] 委托统一处理（wallet2 已进白名单）
  document.addEventListener('click', e => {
    const t2 = e.target;

    // 操作入口
    const wact = t2.closest && t2.closest('[data-w2act]');
    if (wact) {
      if (wact.dataset.w2act === 'transfer') openW2Transfer();
      else if (wact.dataset.w2act === 'adjust') openW2Adjust();
      return;
    }
    // Phase4 用途分类行 → 展开/收起明细（仅内存状态）
    const pt = t2.closest && t2.closest('[data-purpose-toggle]');
    if (pt) {
      const key = pt.dataset.purposeToggle;
      if (_w2PurposeOpen.has(key)) _w2PurposeOpen.delete(key); else _w2PurposeOpen.add(key);
      renderW2Purpose();
      return;
    }

    // 流水弹层 → 编辑钱包（Phase 12 修复：这是 openW2Edit 的唯一真实入口）
    if (t2.closest && t2.closest('#w2StEdit')) {
      const id = _w2StId;
      closeSheet('sheetW2Statement');
      if (id) openW2Edit(id);
      return;
    }

    // 钱包卡片 → 流水
    const card = t2.closest && t2.closest('[data-w2wallet]');
    if (card) { openW2Statement(card.dataset.w2wallet); return; }

    // 添加钱包
    if (t2.closest && (t2.closest('#w2AddBtn') || t2.closest('#w2EmptyAdd'))) { openW2Edit(null); return; }
    if (t2.closest && t2.closest('#w2IntroOk')) {
      if (Store.markW2IntroSeen) Store.markW2IntroSeen();
      const intro = $('#w2Intro'); if (intro) intro.hidden = true;
      return;
    }

    // 编辑弹层内
    const typeBtn = t2.closest && t2.closest('#w2TypeSeg [data-w2type]');
    if (typeBtn) {
      $$('#w2TypeSeg [data-w2type]').forEach(b => b.classList.toggle('is-active', b === typeBtn));
      _w2SyncTypeFields(typeBtn.dataset.w2type, null);
      return;
    }
    const icBtn = t2.closest && t2.closest('[data-w2icon]');
    if (icBtn) { _w2EditIcon = icBtn.dataset.w2icon; _w2RenderIcons(); return; }
    const coBtn = t2.closest && t2.closest('[data-w2color]');
    if (coBtn) { _w2EditColor = coBtn.dataset.w2color; _w2RenderColors(); return; }
    if (t2.closest && t2.closest('#w2EditSave')) { saveW2Edit(); return; }
    if (t2.closest && t2.closest('#w2EditArchive')) { w2Archive(); return; }
    if (t2.closest && t2.closest('#w2EditDelete')) { w2Delete(); return; }

    // 转账 / 调整
    if (t2.closest && t2.closest('#w2TfSave')) { saveW2Transfer(); return; }
    if (t2.closest && t2.closest('#w2AdjSave')) { saveW2Adjust(); return; }
    if (t2.closest && t2.closest('#w2AdjWallet')) return; // select 自身变化走 change

    // 选择器
    if (t2.closest && t2.closest('#walCard')) { openW2Pick(); return; }
    const pick = t2.closest && t2.closest('#w2PickList [data-w2pick]');
    if (pick) {
      const v = pick.dataset.w2pick;
      App.form.walletId = v ? v : null;
      closeSheet('sheetW2Pick');
      renderAdd();
      toast(v ? t('已选扣款/入账项目') : t('已设为不指定 · 钱包余额不变'));
      return;
    }
    if (t2.closest && t2.closest('#w2PickManage')) {
      closeSheet('sheetW2Pick');
      openW2Edit(null);
      return;
    }
  }, false);

  // select change：转账两端变化时无需特别处理；余额调整的钱包变化时刷新「当前显示」
  document.addEventListener('change', e => {
    if (e.target && e.target.id === 'w2AdjWallet') _w2UpdateAdjCurrent();
    if (e.target && e.target.id === 'w2Bank' && !_w2EditId) {
      const b = Wallet2 && Wallet2.bankInfo(e.target.value);
      const nameEl = $('#w2Name');
      if (b && nameEl && (!nameEl.value || nameEl.value === '银行卡')) nameEl.value = b.name;
    }
  }, false);
}

/* ---------- 首次引导标记 ----------
   ⚠️ 不新增第二个 localStorage key：用 wallets key 是否已存在作为「已见过引导」的信号。
   点「知道了」时把空数组 [] 写入 wallets key（本就属于 Wallet 2.0 的单一 key），
   既不污染任何旧数据，也不产生额外持久化源。 */
(function attachW2IntroHelpers() {
  Store.readW2IntroSeen = function () {
    try { return localStorage.getItem(Store.KEY_WAL) !== null; } catch (e) { return false; }
  };
  Store.markW2IntroSeen = function () {
    try {
      if (localStorage.getItem(Store.KEY_WAL) === null) localStorage.setItem(Store.KEY_WAL, '[]');
      return true;
    } catch (e) { return false; }
  };
})();


/* =========================================================
   Wallet PIN —— 访问守卫 / 自动锁定 / 输入交互
   ---------------------------------------------------------
   · 解锁态只存内存（_walletUnlocked），绝不写 localStorage/sessionStorage/Cookie。
   · go() 前置拦截：未解锁不渲染受保护页面，并用不透明全屏层遮挡，防止闪现。
   · 后台/刷新/超时/历史返回 均无法绕过。
   ========================================================= */
const WALLET_PROTECTED_PAGES = { wallet: 1, wallet2: 1 };
const WALLET_IDLE_MS = 5 * 60 * 1000;

let _walletUnlocked = false;
let _walletIdleTimer = null;
let _walletPendingPage = null;
let _walletAfterUnlock = null;
let _pinBuf = '';
let _pinFlow = null;
let _pinLockTimer = null;

function wlkOK() { return typeof WalletLock !== 'undefined' && !!WalletLock.verify; }
function isProtectedPage(p) { return !!WALLET_PROTECTED_PAGES[p]; }
function walletIsUnlocked() { return _walletUnlocked === true; }

/** 把敏感容器清空/打码（即使有人强行看 DOM 也拿不到金额） */
function hideSensitiveDom() {
  ['#wNet', '#wAsset', '#wDebt', '#w2Total', '#w2LedgerTotal', '#w2StBal'].forEach(s => {
    const e = $(s); if (e) e.textContent = '••••';
  });
  ['#wAccList', '#w2List', '#w2LedgerParts', '#w2StList'].forEach(s => {
    const e = $(s); if (e) e.innerHTML = '';
  });
}

function startWalletIdle() {
  stopWalletIdle();
  _walletIdleTimer = setTimeout(() => { walletLockNow('idle'); }, WALLET_IDLE_MS);
}
function stopWalletIdle() { if (_walletIdleTimer) { clearTimeout(_walletIdleTimer); _walletIdleTimer = null; } }
function bumpWalletIdle() { if (_walletUnlocked) startWalletIdle(); }

/** 立即锁定：清内存授权态 + 打码 + 若在受保护页则弹 PIN */
function walletLockNow(reason) {
  if (!_walletUnlocked) return;
  _walletUnlocked = false;
  stopWalletIdle();
  hideSensitiveDom();
  if (isProtectedPage(App.page)) openWalletLock('unlock', App.page);
  if (reason === 'idle') toast(t('长时间无操作，已锁定钱包'));
}

function walletUnlockedEnter() {
  _walletUnlocked = true;
  startWalletIdle();
  /* 必须先取目标页再 closeWalletLock —— 后者会清空 _walletPendingPage，
     否则解锁后停在原页、钱包页永不激活（真 bug，已修）。 */
  const target = _walletPendingPage || App.page;
  closeWalletLock();
  if (isProtectedPage(target)) go(target, { fromBack: true });
  const cb = _walletAfterUnlock; _walletAfterUnlock = null;
  if (typeof cb === 'function') { try { cb(); } catch (e) {} }
}

/** go() 前置守卫：true = 已拦截（不得继续渲染） */
function walletGuardBlocks(page) {
  if (!isProtectedPage(page)) return false;
  if (_walletUnlocked) return false;
  if (!wlkOK()) return false;            // 模块异常：下面 render 仍会再判一次
  _walletPendingPage = page;
  hideSensitiveDom();
  closeNavStack();                       // 避免堆叠面板与 PIN 层叠加
  openWalletLock(WalletLock.isConfigured() ? 'unlock' : 'setup', page);
  return true;
}

/* ---------- PIN 层渲染 ---------- */
function wlkSetErr(msg, ok) {
  const el = $('#wlkErr'); if (!el) return;
  el.textContent = msg || '';
  el.className = 'wlk__err' + (ok ? ' ok' : '');
}
function wlkRenderDots() {
  const dots = $$('#wlkDots i');
  for (let i = 0; i < dots.length; i++) dots[i].classList.toggle('on', i < _pinBuf.length);
}
function wlkSetKeysEnabled(on) {
  $$('#wlkPad .wlk__key').forEach(b => { if (!b.classList.contains('wlk__key--ghost')) b.disabled = !on; });
}
function wlkSetSub(mode, step) {
  const sub = $('#wlkSub'); if (!sub) return;
  let s;
  if (mode === 'setup') s = step === 'confirm' ? t('再次输入密码') : t('设置 6 位数字密码');
  else if (mode === 'change') s = step === 'old' ? t('先输入当前密码') : step === 'confirm' ? t('再次输入新密码') : t('设置新密码');
  else if (mode === 'reset') s = step === 'confirm' ? t('再次输入新密码') : t('设置新密码');
  else s = t('请输入 6 位数字密码');
  sub.textContent = s;
}

function clearLockoutTimer() { if (_pinLockTimer) { clearInterval(_pinLockTimer); _pinLockTimer = null; } }
function wlkStartLockout(sec) {
  clearLockoutTimer();
  let left = sec;
  wlkSetKeysEnabled(false);
  const tick = () => {
    left--;
    if (left <= 0) { clearLockoutTimer(); wlkSetKeysEnabled(true); wlkSetErr(''); return; }
    wlkSetErr(t('已锁定，请 {0} 秒后重试', left));
  };
  _pinLockTimer = setInterval(tick, 1000);
}

function openWalletLock(mode, page) {
  if (!wlkOK()) return;
  _pinFlow = {
    mode: mode, page: page || App.page,
    step: mode === 'change' ? 'old' : (mode === 'setup' ? 'new' : (mode === 'reset' ? 'new' : 'unlock')),
    first: '', oldPin: '', busy: false
  };
  _pinBuf = '';
  clearLockoutTimer();
  const layer = $('#walletLock'); if (!layer) return;
  const title = $('#wlkTitle'), forgot = $('#wlkForgot'), cancel = $('#wlkCancel'), ico = $('#wlkIco');
  if (title) title.textContent = mode === 'setup' ? t('设置钱包密码')
    : mode === 'change' ? t('修改密码') : mode === 'reset' ? t('重置密码') : t('输入钱包密码');
  if (ico) ico.textContent = mode === 'unlock' ? '🔒' : '🔐';
  wlkSetErr('');
  if (forgot) forgot.hidden = (mode !== 'unlock') || !WalletLock.isConfigured();
  if (cancel) cancel.hidden = false;
  wlkSetSub(mode, _pinFlow.step);
  wlkRenderDots();
  wlkSetKeysEnabled(true);
  layer.hidden = false;
}

function closeWalletLock() {
  clearLockoutTimer();
  const layer = $('#walletLock'); if (layer) layer.hidden = true;
  _pinBuf = ''; _pinFlow = null; _walletPendingPage = null;
  const err = $('#wlkErr'); if (err) { err.textContent = ''; err.className = 'wlk__err'; }
}

function wlkKey(k) {
  const f = _pinFlow; if (!f || f.busy) return;
  if (k === 'del') { _pinBuf = _pinBuf.slice(0, -1); wlkRenderDots(); return; }
  if (!/^[0-9]$/.test(k)) return;
  if (_pinBuf.length >= 6) return;
  _pinBuf += k;
  wlkRenderDots();
  if (_pinBuf.length === 6) wlkSubmit();
}

function wlkFail(r) {
  if (r && r.error === 'locked') {
    const sec = Math.max(1, Math.ceil((r.waitMs || 0) / 1000));
    wlkSetErr(t('已锁定，请 {0} 秒后重试', sec));
    wlkStartLockout(sec);
    _pinBuf = ''; wlkRenderDots();
    return;
  }
  if (r && r.error === 'crypto-unavailable') { wlkSetErr(t('当前环境不支持安全校验')); return; }
  const rem = r && typeof r.remaining === 'number' ? r.remaining : 0;
  wlkSetErr(rem > 0 ? t('密码错误，还可尝试 {0} 次', rem) : t('密码错误'));
  _pinBuf = ''; wlkRenderDots();
}

async function wlkSubmit() {
  const f = _pinFlow; if (!f || f.busy) return;
  const pin = _pinBuf;
  if (pin.length !== 6) return;
  f.busy = true; wlkSetKeysEnabled(false);
  try {
    if (f.mode === 'unlock') {
      const r = await WalletLock.verify(pin);
      if (r.ok) { _pinBuf = ''; wlkRenderDots(); toast(t('已解锁')); walletUnlockedEnter(); return; }
      wlkFail(r); return;
    }
    if (f.mode === 'setup') {
      if (f.step === 'new') {
        f.first = pin; f.step = 'confirm'; _pinBuf = ''; wlkRenderDots(); wlkSetSub('setup', 'confirm'); wlkSetErr(''); return;
      }
      if (pin !== f.first) {
        wlkSetErr(t('两次密码不一致')); f.step = 'new'; f.first = ''; _pinBuf = ''; wlkRenderDots(); wlkSetSub('setup', 'new'); return;
      }
      const r = await WalletLock.setup(pin);
      if (r.ok) { toast(t('密码已设置')); _pinBuf = ''; wlkRenderDots(); walletUnlockedEnter(); return; }
      wlkSetErr(r.error === 'storage-failed' ? t('保存失败，数据未写入') : t('设置失败'));
      return;
    }
    if (f.mode === 'change') {
      if (f.step === 'old') {
        const r = await WalletLock.verify(pin);
        if (!r.ok) { wlkFail(r); return; }
        f.oldPin = pin; f.step = 'new'; _pinBuf = ''; wlkRenderDots(); wlkSetSub('change', 'new'); wlkSetErr(''); return;
      }
      if (f.step === 'new') {
        f.first = pin; f.step = 'confirm'; _pinBuf = ''; wlkRenderDots(); wlkSetSub('change', 'confirm'); return;
      }
      if (pin !== f.first) {
        wlkSetErr(t('两次密码不一致')); f.step = 'new'; f.first = ''; _pinBuf = ''; wlkRenderDots(); wlkSetSub('change', 'new'); return;
      }
      const r = await WalletLock.change(f.oldPin, pin);
      if (r.ok) { toast(t('密码已修改')); closeWalletLock(); return; }
      wlkSetErr(r.error === 'old-wrong' ? t('旧密码不正确') : t('修改失败'));
      return;
    }
    if (f.mode === 'reset') {
      if (f.step !== 'confirm') {
        f.first = pin; f.step = 'confirm'; _pinBuf = ''; wlkRenderDots(); wlkSetSub('reset', 'confirm'); return;
      }
      if (pin !== f.first) {
        wlkSetErr(t('两次密码不一致')); f.step = 'new'; f.first = ''; _pinBuf = ''; wlkRenderDots(); wlkSetSub('reset', 'new'); return;
      }
      const r = await WalletLock.resetWith(pin);
      if (r.ok) {
        toast(t('密码已重置'));
        _walletUnlocked = true; startWalletIdle(); closeWalletLock();
        go(f.page && isProtectedPage(f.page) ? f.page : 'home', { fromBack: true });
        return;
      }
      wlkSetErr(t('重置失败'));
      return;
    }
  } finally {
    if (f) f.busy = false;
    /* 只有在「没有锁定倒计时」时才恢复键盘 —— 否则会把 lockout 的禁用态覆盖掉 */
    if (!_pinLockTimer) wlkSetKeysEnabled(true);
    _pinBuf = ''; wlkRenderDots();
  }
}

/** 打开 PIN 层（可带「解锁后执行」回调） */
function requireWalletUnlock(afterUnlock) {
  if (_walletUnlocked) { if (typeof afterUnlock === 'function') afterUnlock(); return; }
  _walletAfterUnlock = typeof afterUnlock === 'function' ? afterUnlock : null;
  openWalletLock(WalletLock.isConfigured() ? 'unlock' : 'setup', App.page);
}

function bindWalletPinEvents() {
  if (!wlkOK()) return;

  const pad = $('#wlkPad');
  if (pad) pad.addEventListener('click', e => {
    const b = e.target.closest('[data-k]'); if (!b) return;
    wlkKey(b.dataset.k);
  });

  // 物理键盘：仅在 PIN 层可见时接管数字/退格
  document.addEventListener('keydown', e => {
    const layer = $('#walletLock');
    if (!layer || layer.hidden) return;
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); wlkKey(e.key); }
    else if (e.key === 'Backspace') { e.preventDefault(); wlkKey('del'); }
  });

  const cancel = $('#wlkCancel');
  if (cancel) cancel.addEventListener('click', () => {
    const mode = _pinFlow && _pinFlow.mode;
    closeWalletLock();
    if (mode === 'unlock' || mode === 'setup') { if (App.page !== 'home') go('home', { fromBack: true }); }
  });
  const forgot = $('#wlkForgot');
  if (forgot) forgot.addEventListener('click', () => {
    const page = _pinFlow ? _pinFlow.page : App.page;
    if (confirm(t('重置钱包密码？重置只影响密码保护，不会清空钱包、账户和账本数据。'))) {
      openWalletLock('reset', page);
    }
  });

  // 设置页入口
  const cBtn = $('#btnPinChange');
  if (cBtn) cBtn.addEventListener('click', () => {
    if (!WalletLock.isConfigured()) { toast(t('请先在钱包页设置密码')); return; }
    requireWalletUnlock(() => openWalletLock('change', App.page));
  });
  const rBtn = $('#btnPinReset');
  if (rBtn) rBtn.addEventListener('click', () => {
    if (!confirm(t('重置钱包密码？重置只影响密码保护，不会清空钱包、账户和账本数据。'))) return;
    openWalletLock('reset', App.page);
  });
  const lBtn = $('#btnPinLockNow');
  if (lBtn) lBtn.addEventListener('click', () => {
    if (!_walletUnlocked) { toast(t('钱包已锁定')); return; }
    walletLockNow('manual');
    toast(t('已锁定钱包'));
  });

  // 生命周期：后台立即锁；重复 visibilitychange 不抖
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (_walletUnlocked) walletLockNow('background');
    } else if (isProtectedPage(App.page) && !_walletUnlocked && wlkOK()) {
      openWalletLock(WalletLock.isConfigured() ? 'unlock' : 'setup', App.page);
    }
  });
  window.addEventListener('pagehide', () => { if (_walletUnlocked) walletLockNow('pagehide'); });

  /* Capacitor 原生生命周期（真机必需）：pause=进后台、resume=回前台。
     与 visibilitychange 双保险；重复事件用 _walletUnlocked 去抖。 */
  (function bindCapLifecycle() {
    const AP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (!AP || typeof AP.addListener !== 'function') return;
    try {
      AP.addListener('pause', () => { if (_walletUnlocked) walletLockNow('pause'); });
      AP.addListener('resume', () => {
        if (isProtectedPage(App.page) && !_walletUnlocked) openWalletLock(WalletLock.isConfigured() ? 'unlock' : 'setup', App.page);
      });
    } catch (e) { /* 插件异常不阻断启动 */ }
  })();

}


/* =========================================================
   堆叠式底部导航（Nav Stack）
   ---------------------------------------------------------
   · Dock 常驻：流水 / 统计 / ＋ / 钱包 / 更多
   · 收纳：总账 / 项目 / 账户（仍在 DOM 中，class=tab + data-go）
   · 展开态只存内存（刷新默认收起）
   · 面板 z-index 31（低于弹层与 PIN 层 80）
   ========================================================= */
const NAV_STACK_PAGES = { total: 1, proj: 1, wallet: 1 };

function navStackOpen() {
  const tb = document.getElementById('tabbar');
  return !!(tb && tb.classList.contains('is-stack-open'));
}

function setNavStack(open) {
  const tb = document.getElementById('tabbar');
  if (!tb) return;
  const on = !!open;
  tb.classList.toggle('is-stack-open', on);
  const more = document.getElementById('tabMore');
  if (more) more.setAttribute('aria-expanded', on ? 'true' : 'false');
  const ico = document.getElementById('tabMoreIco');
  if (ico) ico.textContent = on ? '⌄' : '⋯';
  const st = document.getElementById('navStack');
  if (st) st.setAttribute('aria-hidden', on ? 'false' : 'true');
}

function closeNavStack() { if (navStackOpen()) setNavStack(false); }

/** 当前页在收纳区时，让「更多」显示选中指示（收起时也能看出在哪） */
function updateNavMoreState(page) {
  const more = document.getElementById('tabMore');
  if (!more) return;
  const inStack = !!NAV_STACK_PAGES[page];
  more.classList.toggle('has-active', inStack);
  if (inStack) more.setAttribute('aria-current', 'page');
  else more.removeAttribute('aria-current');
}

function bindNavStackEvents() {
  const more = document.getElementById('tabMore');
  if (more) more.addEventListener('click', e => {
    e.stopPropagation();
    setNavStack(!navStackOpen());          // 只展开/收起，绝不 go()
  });

  const st = document.getElementById('navStack');
  if (st) st.addEventListener('click', e => { e.stopPropagation(); });

  /* 点击面板外部收起（捕获阶段，先于页面其它点击；不改变当前页） */
  document.addEventListener('click', e => {
    if (!navStackOpen()) return;
    const tb = document.getElementById('tabbar');
    if (tb && tb.contains(e.target)) return;
    closeNavStack();
  }, true);

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && navStackOpen()) { closeNavStack(); }
  });

  setNavStack(false);                      // 刷新后默认收起
  updateNavMoreState(App.page);
}


/* ---------- 启动 ---------- */
try {
  Store.init();
} catch (error) {
  if (error.message === 'project-removal-recovery-required') {
    document.body.textContent = t('项目删除未能恢复，请重新打开应用后重试。');
  }
  throw error;
}
I18N.init();// 多语言：独立 key，不参与任何账务计算
I18N.apply(document);            // 先把静态文案刷成当前语言
Theme.init();                      // 智慧主题：独立 key，不参与任何账务计算
Budget.init();                     // 预算：独立 key，只读 Store，不写账务
Savings.init();                    // 存钱：独立 key，与账务完全隔离
syncBgLayer();// 有存图才插入 .bgimg，无图则完全不进DOM
// 已加载公开演示数据时，让首屏显示冻结种子的流水月份。
const demoSeedStatus = window.__demoSeed?.reason;
App.homeMonth = demoSeedStatus === 'seeded' || demoSeedStatus === 'already-initialized'
  ? '2026-10'
  : curMonth();
App.statMonth = curMonth();
App.form = blankForm('daily');
bindEvents();
bindSettingsEvents();
bindSavingsEvents();
bindWalletEvents();
if (typeof bindWallet2Events === 'function') bindWallet2Events();
if (typeof bindWalletPinEvents === 'function') bindWalletPinEvents();
if (typeof bindNavStackEvents === 'function') bindNavStackEvents();
registerBackButtonListener();        // Phase 3：系统返回键监听只注册一次（仅原生容器）
renderScopeBar();

// AI 授权门禁兜底：把「是否已同意」注入 ai-service，使 aiRequest 内部强制校验，
// 即便某个调用方把 mode 传成 'mock' 也无法绕过（ai-service 仍不碰 localStorage）。
if (typeof aiSetConsentProvider === 'function') {
  aiSetConsentProvider(() => aiConsentState(aiConsentGet()) === 'granted');
}
// AI 调试日志：把记录函数注入 ai-service（只传任务/模式/结果/错误码/耗时）
if (typeof aiSetDebugHook === 'function' && typeof aiDebugRecord === 'function') {
  aiSetDebugHook(aiDebugRecord);
}

// 恢复已保存的连接配置（不含密钥；密钥只在内存）
if (typeof aiConnLoad === 'function') aiConnLoad();

// 启动即渲染「模型与连接」顶部状态（密钥状态 + file:// 警告）。
// 不必等用户点开 AI 页才看得到；只读状态判断，不触碰密钥内容。
if (typeof aiConnRenderKeyState === 'function') aiConnRenderKeyState();
if (typeof aiConnRenderFileWarn === 'function') aiConnRenderFileWarn();

// 悬浮 AI 宠物：启动后再初始化（依赖 $ / t / Store 等全局就绪）
if (window.AiPet) AiPet.init();

const qp = new URLSearchParams(location.search).get('p');
go(['home', 'add', 'stats', 'proj', 'total', 'budget', 'savings', 'wallet', 'wallet2'].includes(qp) ? qp : 'home');

// 上周期复盘：**只在启动这一刻检查一次**。
// 无 setInterval / 无后台任务 / 无系统通知——「用户打开 App」就是全部触发条件。
// 是否该提醒由 Budget.lastReminderPeriod 决定，本模块不自己判断。
checkReviewOnLaunch();
