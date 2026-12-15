/* =========================================================
   search.js —— 流水搜索 + 筛选（纯计算，零 DOM）
   ------------------------------------------------------------
   严格约束（与 budget.js / analytics.js / backup.js 同级）：
     · **只读**。绝不修改 Store、绝不写localStorage、绝不改传入的数组。
     · 每个 API 都是纯函数：同样的输入必然同样的输出。
     · 不缓存任何筛选结果 —— 每次现算，所以记一笔之后筛选结果自动跟着变。
     · 不新建第二套分类表 —— 显示名一律问 catInfo()。

   搜索范围：**当前月份内**。
   流水页本来就按月份分月展示，跨月搜索会破坏「月份切换」这个已有语义，
   也会让「筛选结果条数」和「月份标签」互相矛盾。
   所以范围限定在当前月，并在 UI 上明示（见 app.js 的搜索框副标题）。
   ========================================================= */

/* ---------- 金额档位 ---------- */
const SEARCH_AMOUNT_RANGES = [
  { id: 'any', min: null, max: null },
  { id: 'lt50', min: null, max: 50 },
  { id: '50to200', min: 50, max: 200 },
  { id: 'gt200', min: 200, max: null }
];

/** 默认筛选状态 */
function searchDefault() {
  return {
    q: '',            // 关键词
    // ⚠️ 这里**刻意没有** type 字段。收支筛选的单一事实来源是 App.filter，
    //    渲染时用 `Object.assign({}, App.search, { type: App.filter })` 注入。
    //    这里曾有一个**死字段** type:'all' —— 没人读它，但它就是「双状态源」的
    //    复发温床：下一个人写 `App.search.type = x` 就会重现
    //    「chips 的『全部』覆盖掉 sheet 里选的收入」那个 bug。
    //    test/theme.test.js ⑨ 组有守卫禁止它回来（含对返回值的断言）。
    cats: [],         // catId 数组，空 = 不限
    project: '',      // 项目 id，空 = 不限
    amount: 'any'     // 金额档 id
  };
}

/** 关键词归一化：去首尾空格 + 转小写（英文搜索不区分大小写） */
function srQ(q) {
  return String(q === null || q === undefined ? '' : q).trim().toLowerCase();
}

/** 取金额档位定义；未知 id 一律当「不限」，绝不抛错 */
function srRange(id) {
  return SEARCH_AMOUNT_RANGES.find(r => r.id === id) || SEARCH_AMOUNT_RANGES[0];
}

/**
 * 一条流水是否命中关键词。
 *
 * 搜**用户看得见的文本**：备注、分类显示名、项目名。
 * ⚠️ 绝不搜内部 id —— 用户看到的是「餐饮」，不是「food」，
 * 搜 id 只会让人困惑（「food 是哪个分类？」）。
 *
 * @param {object} r     流水
 * @param {string} q     已归一化的关键词（srQ 的结果）
 * @param {object} [ctx] { catName(type,id), projectName(id) } 名称解析器
 *                       不传就退化为只搜 note（最保守，绝不会误召回）
 */
function srMatch(r, q, ctx) {
  if (!q) return true;                       // 空关键词 = 命中全部
  if (!r || typeof r !== 'object') return false;
  if (r.note && String(r.note).toLowerCase().indexOf(q) >= 0) return true;
  const c = ctx || {};
  if (c.catName) {
    const n = c.catName(r.type, r.catId);
    if (n && String(n).toLowerCase().indexOf(q) >= 0) return true;
  }
  if (c.projectName) {
    const n = c.projectName(r.projectId);
    if (n && String(n).toLowerCase().indexOf(q) >= 0) return true;
  }
  return false;
}

/**
 * 核心：筛选一批流水。
 *
 * @param {Array}  list  流水数组（不会被修改）
 * @param {object} f     筛选条件，见 searchDefault()
 * @param {object} [ctx] 名称解析器 { catName, projectName }
 * @returns {Array} 新的数组（顺序与入参一致）
 */
function srFilter(list, f, ctx) {
  const src = Array.isArray(list) ? list : [];
  const q = srQ(f && f.q);
  const type = (f && f.type) || 'all';
  const cats = Array.isArray(f && f.cats) && f.cats.length
    ? new Set(f.cats) : null;
  const project = (f && f.project) || '';
  const range = srRange(f && f.amount);

  return src.filter(r => {
    if (!r) return false;
    if (type !== 'all' && r.type !== type) return false;
    if (cats && !cats.has(r.catId)) return false;
    if (project && r.projectId !== project) return false;
    const amt = Number(r.amount) || 0;
    if (range.min !== null && amt < range.min) return false;
    if (range.max !== null && amt >= range.max) return false;
    if (!srMatch(r, q, ctx)) return false;
    return true;
  });
}

/**
 * 当前有几个「生效中的」筛选条件（用于 UI 显示「筛选 · N」）。
 * 关键词算一个条件 —— 它也是筛选。
 */
function srCount(f) {
  const c = f || {};
  let n = 0;
  if (srQ(c.q)) n++;
  if (c.type && c.type !== 'all') n++;
  if (Array.isArray(c.cats) && c.cats.length) n++;
  if (c.project) n++;
  if (c.amount && c.amount !== 'any') n++;
  return n;
}

/** 是否处于「已筛选」状态 —— 与 srCount>0 等价，但读起来更清楚 */
function srActive(f) { return srCount(f) > 0; }

/**
 * 生成「清除筛选」要写入的状态。
 * 保留月份（那是浏览位置不是筛选条件），其余全清。
 */
function srClear(f) {
  const d = searchDefault();
  // scope 属于「看哪个账本」，也不是筛选条件 —— 保留
  if (f && f.scope !== undefined) d.scope = f.scope;
  return d;
}

/**
 * 汇总命中结果，供 UI 显示「找到 N 笔」。
 * 除了条数，还给出收支两侧的合计 —— 用户筛完通常第一件事就是想看总额。
 *
 * ⚠️ 收支两侧**只收普通收支**：`transfer`（账户互转）和 `repay`（偿还负债）
 *    是资金搬运，既不是收入也不是支出。早期实现写的是
 *    `if (r.type === 'income') income += a; else expense += a;` ——
 *    任何非 income 类型都会被悄悄算成消费。钱包上线后这条 else
 *    必然把转账 / 还款误算进支出，所以改成显式判断。
 *    `count` 仍是「命中条数」（搜索结果里确实包含这些记录，条数不该撒谎）。
 */
function srSummary(list) {
  const src = Array.isArray(list) ? list : [];
  let expense = 0, income = 0, count = 0;
  src.forEach(r => {
    if (!r) return;
    count++;
    const a = Number(r.amount) || 0;
    if (r.type === 'income') income += a;
    else if (r.type === 'expense') expense += a;
  });
  return { count, expense, income, net: income - expense };
}

/* ---------- 排序 ---------- */
/** 四种排序。顺序即 UI 里的展示顺序 */
const SEARCH_SORTS = ['date_desc', 'date_asc', 'amount_desc', 'amount_asc'];

/**
 * 排序层。
 *
 * ⚠️ **严格与 srFilter 分层**：srFilter 只回答「哪些命中」，
 *    srSort 只回答「按什么顺序摆」。两者都不碰对方的职责。
 *    把排序塞进 srFilter 会破坏「筛选结果保持入参顺序」这个隐式契约。
 *
 * 稳定性：JS 的 Array.prototype.sort 规范要求稳定（ES2019 起），
 * 所以比较函数只返回 -1/0/1，**绝不用 >= / <=**（那会让同值元素换位）。
 * 实测同额 / 同日的记录始终保持入参顺序。
 *
 * 容错：非法日期与非法金额用哨兵值排到**末尾**，
 * 既不抛错，也不会让一条坏记录挤在最前面误导用户。
 *
 * @param {Array}  list 流水数组（**不会被修改**，返回新数组）
 * @param {string} sort 'date_desc'|'date_asc'|'amount_desc'|'amount_asc'
 * @returns {Array} 新数组；未知 sort 时保持入参顺序
 */
function srSort(list, sort) {
  const src = Array.isArray(list) ? list : [];
  if (SEARCH_SORTS.indexOf(sort) < 0) return src.slice();

  // 一次算好比较键，避免比较函数里反复解析（也保证同一条只解析一次）
  const keyed = src.map((r, i) => {
    const amt = r && Number(r.amount);
    const d = r && typeof r.date === 'string' ? r.date : '';
    // 非法 → 排到末尾
    const badAmt = !(typeof amt === 'number' && isFinite(amt));
    const badDate = !/^\d{4}-\d{2}-\d{2}$/.test(d);
    return { r, i, amt: badAmt ? null : amt, date: badDate ? null : d,
             badAmt, badDate };
  });

  const byDate = sort === 'date_desc' || sort === 'date_asc';
  const desc = sort === 'date_desc' || sort === 'amount_desc';

  keyed.sort((x, y) => {
    // 非法值一律沉底（两都是非法时退回原序）
    if (byDate) {
      if (x.badDate || y.badDate) {
        if (x.badDate !== y.badDate) return x.badDate ? 1 : -1;
        return x.i - y.i;
      }
      if (x.date === y.date) return x.i - y.i;
      return desc ? (x.date < y.date ? 1 : -1) : (x.date > y.date ? 1 : -1);
    }
    if (x.badAmt || y.badAmt) {
      if (x.badAmt !== y.badAmt) return x.badAmt ? 1 : -1;
      return x.i - y.i;
    }
    if (x.amt === y.amt) return x.i - y.i;       // ← 稳定性的关键
    return desc ? (x.amt < y.amt ? 1 : -1) : (x.amt > y.amt ? 1 : -1);
  });

  return keyed.map(k => k.r);
}

/* Node 环境下可require 供单测使用 */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SEARCH_AMOUNT_RANGES, SEARCH_SORTS,
    searchDefault, srQ, srRange,
    srMatch, srFilter, srCount, srActive, srClear, srSummary,
    srSort
  };
}
