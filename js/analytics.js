/* =========================================================
   analytics.js —— 消费分析· 数据层
   ------------------------------------------------------------
   严格约束（与 budget.js / theme.js 同级）：
     · 只做计算，不碰 DOM。全部是纯函数，同样的输入必然同样的输出。
     · 不新建第二套分类表 —— 分类元信息一律问catInfo()。
     · 不缓存任何汇总数字。每次现算，所以流水一变结论立刻跟着变。
     · 阈值全部集中在 ANALYTICS_THRESHOLD，UI 里不许出现裸数字。
     · 与 store.js / budget.js 完全隔离：不写 localStorage、不改它们的字段。

   所有金额单位都是「元」，与 money() 输出一致。
   所有函数都**不修改传入的数组**，需要过滤时一律先 slice()。
   ========================================================= */

/* ---------- 阈值（单一事实来源） ----------
   调阈值只改这里，UI 与测试都读这一份。*/
const ANALYTICS_THRESHOLD = {
  /* 分类环比：超过这个幅度才算「明显变化」，否则视为持平 */
  CATEGORY_CHANGE: 0.20,          // ±20%
  /* 分类占比：占比变化超过这个值算「结构变了」 */
  CATEGORY_SHARE_SHIFT: 0.05,     // ±5 个百分点

  /* 单笔异常：这笔金额超过该分类历史均值的几倍 */
  SINGLE_OUTLIER_TIMES: 2.5,

  /* 消费速度：近 N 天日均 / 参照期日均，超过则算偏快 */
  PACE_FAST_RATIO: 1.25,
  /* 消费速度：低于这个比例算「偏慢 / 稳定」 */
  PACE_SLOW_RATIO: 0.80,

  /* 洞察里「预算提前用完」的判定余量：只剩这点天数就算提前 */
  BUDGET_DAYS_EARLY: 0,

  /* 洞察最少需要多少天的历史，否则不生成结论（数据不足） */
  MIN_DAYS_FOR_INSIGHT: 3
};

/* ---------- 小工具（不与store.js 的同名冲突） ---------- */

/** 数字安全化：非法值一律当0，绝不返回 NaN */
function anNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 同比/环比：prev 为 0 时无法计算百分比，返回 null（**不是 0，也不是 Infinity**） */
function anRate(cur, prev) {
  const c = anNum(cur), p = anNum(prev);
  if (p === 0) return null;                 // 分母为 0：没有可比基线
  return (c - p) / Math.abs(p);
}

/** 四舍五入到指定小数位，避免浮点尾巴 */
function anRound(v, digits = 2) {
  const m = Math.pow(10, digits);
  return Math.round(anNum(v) * m) / m;
}

/**
 * 文案助手：同一句话同时给出「中文成品」与「i18n 模板 + 参数」。
 *
 * 为什么要两份：
 *   · text           直接可显示，且是**中文原文**（i18n 的 key 约定），
 *                    单测与无 i18n 环境（Node）都能用；
 *   · l10n           给 UI 走 `t(l10n[0], ...l10n[1])`，
 *                    英文/繁体才有办法整句翻译。
 *
 * ⚠️ 铁律（Phase 5 收口踩过）：模板里只能放**未翻译的原始片段**，
 * 绝不能把已翻译的片段拼进来，否则英文下会出现中英混杂。
 * 所以分类名用 `{0}` 传参，由app.js 在翻译**之后**再 t(分类名)。
 */
function anMsg(tpl, ...args) {
  const text = tpl.replace(/\{(\d+)\}/g, (m, i) => {
    const v = args[Number(i)];
    if (v === undefined || v === null) return m;
    // {raw:'...'} =用户数据（备注），中文成品里也要原样插入
    if (v && typeof v === 'object' && typeof v.raw === 'string') return v.raw;
    return String(v);
  });
  return { text, l10n: [tpl, args] };
}

/** 取日期区间内的流水（含端点）。date 为 'YYYY-MM-DD' */
function anInRange(list, from, to) {
  return list.filter(r => r && r.date >= from && r.date <= to);
}

/** 按 type 过滤。type 为空则不过滤 */
function anByType(list, type) {
  return type ? list.filter(r => r.type === type) : list.slice();
}

/* =========================================================
   一、基础统计
   ========================================================= */

/**
 * 汇总一批流水。
 * @param {Array} list 流水
 * @returns {{
 *   expense:number, income:number, net:number,
 *   expenseCount:number, incomeCount:number, count:number,
 *   avgExpense:number, maxExpense:object|null, maxIncome:object|null
 * }}
 */
function anSummary(list) {
  const src = Array.isArray(list) ? list : [];
  const exp = src.filter(r => r.type === 'expense');
  const inc = src.filter(r => r.type === 'income');
  const expense = exp.reduce((s, r) => s + anNum(r.amount), 0);
  const income  = inc.reduce((s, r) => s + anNum(r.amount), 0);

  // 最大单笔：金额相同时取日期靠后的（更可能是「最近的大额」）
  const pick = arr => {
    if (!arr.length) return null;
    let best = arr[0];
    for (const r of arr) {
      const a = anNum(r.amount), b = anNum(best.amount);
      if (a > b || (a === b && r.date > best.date)) best = r;
    }
    return best;
  };

  return {
    expense: anRound(expense),
    income:  anRound(income),
    net:     anRound(income - expense),
    expenseCount: exp.length,
    incomeCount:  inc.length,
    count:        src.length,
    // 平均每笔支出（不是日均 —— 日均见 anDailyAvg，它需要知道区间天数）
    avgExpense: exp.length ? anRound(expense / exp.length) : 0,
    maxExpense: pick(exp),
    maxIncome:  pick(inc)
  };
}

/**
 * 日均支出。需要显式给区间天数，**不自己猜**。
 * @param {number} total 区间支出总额
 * @param {number} days  区间实际天数（调用方按周期算，analytics 不碰日期逻辑）
 */
function anDailyAvg(total, days) {
  const d = anNum(days);
  return d > 0 ? anRound(anNum(total) / d) : 0;
}

/* =========================================================
   二、分类分析
   ========================================================= */

/**
 * 按分类聚合。
 * @param {Array}  list 流水
 * @param {string} [type] 'expense' | 'income'，省略则两者都算
 * @returns {Array<{catId,name,icon,color,amount,count,share}>}
 *          share 是 0..1 的占比；按金额倒序。
 */
function anByCategory(list, type) {
  const src = anByType(Array.isArray(list) ? list : [], type);
  const total = src.reduce((s, r) => s + anNum(r.amount), 0);
  const agg = new Map();

  for (const r of src) {
    const id = r.catId || 'other';
    const info = catInfo(r.type, id);
    let cell = agg.get(id);
    if (!cell) {
      cell = { catId: id, name: info.name, icon: info.icon, color: info.color,
               amount: 0, count: 0, share: 0 };
      agg.set(id, cell);
    }
    cell.amount = anRound(cell.amount + anNum(r.amount));
    cell.count += 1;
  }

  const out = [...agg.values()];
  out.forEach(c => { c.share = total > 0 ? anRound(c.amount / total, 4) : 0; });
  return out.sort((a, b) => b.amount - a.amount);
}

/**
 * 两个分类聚合结果的环比对比。
 * @returns {Array<{catId,name,icon,color,cur,prev,delta,rate,change}>}
 *   change: 'up' | 'down' | 'flat' | 'new' | 'gone'
 *   rate:  变化率，prev 为 0 时是 null
 * 前后两期都没有出现的分类不列入。
 */
function anCompareCategory(cur, prev) {
  const C = Array.isArray(cur) ? cur : [];
  const P = Array.isArray(prev) ? prev : [];
  const pMap = new Map(P.map(c => [c.catId, c]));
  const cMap = new Map(C.map(c => [c.catId, c]));
  const out = [];

  for (const c of C) {
    const p = pMap.get(c.catId);
    const prevAmount = p ? p.amount : 0;
    const rate = p ? anRate(c.amount, prevAmount) : null;
    // 「新增」= 上期完全没有这个分类；「持平」= 变化在阈值内
    let change;
    if (!p) change = 'new';
    else if (rate === null) change = 'flat';
    else if (Math.abs(rate) >= ANALYTICS_THRESHOLD.CATEGORY_CHANGE) change = rate > 0 ? 'up' : 'down';
    else change = 'flat';

    out.push({
      catId: c.catId, name: c.name, icon: c.icon, color: c.color,
      cur: c.amount, prev: anRound(prevAmount),
      delta: anRound(c.amount - prevAmount),
      rate, change
    });
  }

  // 按「变化最明显」排：涨幅大的在前，其次是跌幅大的
  const rank = { up: 0, down: 1, new: 2, flat: 3, gone: 4 };
  return out.sort((a, b) => {
    if (rank[a.change] !== rank[b.change]) return rank[a.change] - rank[b.change];
    return Math.abs(b.delta) - Math.abs(a.delta);
  });
}

/**
 * 与上一期分类占比的结构变化（百分点差）。
 * @returns {Array<{catId,name,icon,color,shift}>} shift 为正=占比上升
 */
function anShareShift(cur, prev) {
  const P = new Map((Array.isArray(prev) ? prev : []).map(c => [c.catId, c.share]));
  return (Array.isArray(cur) ? cur : [])
    .map(c => ({ catId: c.catId, name: c.name, icon: c.icon, color: c.color,
                 from: anNum(P.get(c.catId)), shift: anRound(c.share - anNum(P.get(c.catId)), 4) }))
    .sort((a, b) => Math.abs(b.shift) - Math.abs(a.shift));
}

/* =========================================================
   三、时间区间
   ========================================================= */

/**
 * 各种口径的日期区间。**只算区间，不碰流水**。
 * @param {string} refDate 'YYYY-MM-DD' 作为「今天」的参照
 * @param {string} kind
 *   'last7' 最近 7 天（含今天）
 *   'last30'最近 30 天（含今天）
 *   'prevMonth' 上一个自然月
 * 依赖 store.js 的 ymd / parseYmd（同为顶层函数，全局可见）。
 */
function anRange(refDate, kind) {
  const d = parseYmd(refDate);
  const shift = n => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return ymd(x); };
  const iso = (x, y, z) => {
    const p = n => (n < 10 ? '0' + n : '' + n);
    return x + '-' + p(y) + '-' + p(z);
  };

  if (kind === 'last7')  return { from: shift(-6), to: refDate, days: 7 };
  if (kind === 'last30') return { from: shift(-29), to: refDate, days: 30 };
  if (kind === 'last3m') {
    // 3 个**自然月**（含 refDate 所在月），不是「往前 90 天」。
    // 财务语境下「近 3 个月」指日历月；用 90 天会在月末切出上一年的月份，
    // 也会让闰年与非闰年算出不同的「三个月」。
    const months = [];
    for (let k = 2; k >= 0; k--) {
      const x = new Date(d.getFullYear(), d.getMonth() - k, 1);
      months.push(iso(x.getFullYear(), x.getMonth() + 1, 1).slice(0, 7));
    }
    const first = months[0];
    const fy = Number(first.slice(0, 4)), fm = Number(first.slice(5, 7));
    const from = iso(fy, fm, 1);
    // days = 从区间首日到 refDate 的实际天数（含两端）
    const days = Math.round((d.getTime() - parseYmd(from).getTime()) / 86400000) + 1;
    return { from, to: refDate, days, months };
  }
  if (kind === 'prevMonth') {
    const y = d.getFullYear(), m = d.getMonth();       // m 是 0-based
    const py = m === 0 ? y - 1 : y;
    const pm = m === 0 ? 11 : m - 1;
    const lastDay = new Date(py, pm + 1, 0).getDate();  // 该月最后一天
    return { from: iso(py, pm + 1, 1), to: iso(py, pm + 1, lastDay),
             days: lastDay, month: iso(py, pm + 1, 1).slice(0, 7) };
  }
  // 未知口径：给一个空区间而不是抛错，调用方能安全降级
  return { from: '', to: '', days: 0 };
}

/* =========================================================
   三点五、消费趋势（时间维度）
   ========================================================= */

/**
 * 消费趋势：把一段时间的流水按「天」或「月」聚成序列。
 *
 * 与 anSummary 的区别：anSummary 给的是**一个数**（本月花了多少），
 * anTrend 给的是**一条线**（钱是怎么随时间分布的）。
 *
 * 三种口径：
 *   last7   近 7 天（含今天）        → 7 个点，粒度 = 日
 *   last30近 30 天（含今天）        → 30 个点，粒度 = 日
 *   last3m  近 3 个**自然月**        → 3 个点，粒度 = 月
 *
 * ⚠️ 不缓存：每次调用都现算，所以记一笔之后趋势立刻跟着变。
 * ⚠️ 不修改输入：需要遍历时只读，绝不 sort() / splice() 传入的数组。
 * ⚠️ 数据不足时返回**合法的空结构**而不是抛错，也不编造「上升趋势」这类结论。
 *
 * @param {object} p
 *   records  Array  流水（可跨月，函数自己按区间过滤）
 *   kind     string 'last7' | 'last30' | 'last3m'
 *   refDate  string 'YYYY-MM-DD'，缺省用今天
 * @returns {{kind,from,to,days,points,totalExpense,totalIncome}}
 *   points[i] = { key, label, expense, income, net }
 *   key   = 'YYYY-MM-DD'（日粒度）或 'YYYY-MM'（月粒度）
 *   label = 纯数字（语言中立，具体排版交给 charts.js）
 */
function anTrend(p) {
  const q = p || {};
  const kind = q.kind;
  const ref = typeof q.refDate === 'string' && q.refDate
    ? q.refDate
    : ymd(new Date());

  const rng = anRange(ref, kind);
  const empty = {
    kind, from: rng.from, to: rng.to, days: rng.days,
    points: [], totalExpense: 0, totalIncome: 0
  };
  // 未知口径：合法空结构，UI 能安全降级
  if (!rng.from || !rng.to || !rng.days) return empty;

  const monthly = kind === 'last3m';

  /* ---- ① 铺好骨架：每个时间桶先建一个 0 点，缺失的日子也有位置 ---- */
  const bucket = new Map();
  if (monthly) {
    (rng.months || []).forEach(m => {
      bucket.set(m, { key: m, label: String(Number(m.slice(5, 7))), expense: 0, income: 0 });
    });
  } else {
    const d0 = parseYmd(rng.from);
    for (let i = 0; i < rng.days; i++) {
      const key = ymd(new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + i));
      bucket.set(key, { key, label: String(Number(key.slice(8, 10))), expense: 0, income: 0 });
    }
  }

  /* ---- ② 累加：区间外的、日期非法的、金额非法的全部跳过 ---- */
  const src = Array.isArray(q.records) ? q.records : [];
  src.forEach(r => {
    if (!r || typeof r !== 'object') return;
    const key = monthly ? String(r.date || '').slice(0, 7) : String(r.date || '');
    if (!bucket.has(key)) return;          // 区间外或格式不对 → 直接跳过
    // 区间用闭区间 [from, to]；月粒度时 key 已在 months 白名单里
    if (!monthly && (key < rng.from || key > rng.to)) return;
    const b = bucket.get(key);
    const amt = anNum(r.amount);
    if (r.type === 'income') b.income += amt;
    else b.expense += amt;
  });

  /* ---- ③ 出点：Map 保持插入序，已经是升序；这里再补 net ---- */
  const points = [...bucket.values()].map(b => ({
    key: b.key, label: b.label,
    expense: b.expense, income: b.income,
    net: b.income - b.expense
  }));

  let totalExpense = 0, totalIncome = 0;
  points.forEach(p => { totalExpense += p.expense; totalIncome += p.income; });

  return { kind, from: rng.from, to: rng.to, days: rng.days,
           points, totalExpense, totalIncome };
}

/* =========================================================
   四、消费异常（确定性规则，不用任何 AI）
   ========================================================= */

/**
 * 检测消费异常。
 *
 * 全部规则都是**可解释的确定性判断**，每条都能回答「凭什么说它异常」：
 *   R1 分类环比：某分类比上期涨/跌超过 CATEGORY_CHANGE
 *   R2 单笔离群：这笔超过该分类历史均值的 SINGLE_OUTLIER_TIMES 倍
 *   R3 消费速度：近 7 天日均 / 上期日均 超过 PACE_FAST_RATIO
 *   R4 占比抬升：某分类占比比上期抬升超过 CATEGORY_SHARE_SHIFT
 *
 * 任何一条规则的数据不足时，**该条规则不产出**，而不是产出假结论。
 *
 * @param {object} ctx
 *   cur / prev     两期流水数组
 *   prevDays       上期天数（用于日均）
 *   curDays        本期天数
 * @returns {Array<{level:'warn'|'watch'|'ok', rule, ico, title, detail, metric}>}
 */
function anAnomalies(ctx) {
  const c = ctx || {};
  const cur  = Array.isArray(c.cur)  ? c.cur  : [];
  const prev = Array.isArray(c.prev) ? c.prev : [];
  const out = [];

  /* ---- R1 分类环比 ---- */
  const curC  = anByCategory(cur, 'expense');
  const prevC = anByCategory(prev, 'expense');
  const cmp = anCompareCategory(curC, prevC);
  const movers = cmp.filter(x => x.change === 'up' || x.change === 'down');
  // 最多报 2 条，避免刷屏
  movers.slice(0, 2).forEach(x => {
    const up = x.change === 'up';
    const deltaTxt = money(Math.abs(x.delta));
    const rateTxt  = x.rate === null ? ''
      : '（' + (up ? '+' : '−') + Math.round(Math.abs(x.rate) * 100) + '%）';
    out.push(Object.assign({
      rule: 'category_change',
      level: 'watch',
      ico: up ? '!' : '✓',
      metric: { catId: x.catId, rate: x.rate, delta: x.delta }
    }, {
      title: anMsg((up ? '{0}支出明显上升' : '{0}支出明显下降'), x.name),
      detail: anMsg((up ? '比上期多 {0}{1}' : '比上期少 {0}{1}'), deltaTxt, rateTxt)
    }));
  });

  /* ---- R2 单笔离群 ---- */
  const expCur = cur.filter(r => r.type === 'expense');
  // 每个分类的历史均值只用**本期**（没有更长历史时这是唯一可算的基线）
  const meanByCat = new Map();
  anByCategory(expCur, 'expense').forEach(cg => {
    const arr = expCur.filter(r => r.catId === cg.catId);
    meanByCat.set(cg.catId, arr.length ? arr.reduce((s, r) => s + anNum(r.amount), 0) / arr.length : 0);
  });
  expCur.forEach(r => {
    const mean = anNum(meanByCat.get(r.catId));
    if (mean <= 0) return;                       // 均值为 0 → 无法判定，跳过
    const times = anNum(r.amount) / mean;
    if (times >= ANALYTICS_THRESHOLD.SINGLE_OUTLIER_TIMES) {
      const info = catInfo('expense', r.catId);
      out.push(Object.assign({
        rule: 'single_outlier',
        level: 'warn',
        ico: '!',
        metric: { catId: r.catId, amount: anNum(r.amount), times: anRound(times, 2) }
      }, {
        title: anMsg('{0}有一笔明显偏大的支出', info.name),
        detail: anMsg('{0}，是该分类均值的 {1} 倍', money(r.amount), anRound(times, 1))
      }));
    }
  });

  /* ---- R3 消费速度 ---- */
  const curExp  = anSummary(expCur).expense;
  const prevExp = anSummary(prev.filter(r => r.type === 'expense')).expense;
  const curDays  = anNum(c.curDays);
  const prevDays = anNum(c.prevDays);
  if (curDays > 0 && prevDays > 0 && prevExp > 0) {
    const curAvg  = curExp / curDays;
    const prevAvg = prevExp / prevDays;
    const pace = prevAvg > 0 ? curAvg / prevAvg : null;
    if (pace !== null && pace >= ANALYTICS_THRESHOLD.PACE_FAST_RATIO) {
      out.push(Object.assign({
        rule: 'pace_fast',
        level: 'warn',
        ico: '!',
        metric: { pace: anRound(pace, 3) }
      }, {
        title: anMsg('当前消费速度偏快'),
        detail: anMsg('本期日均 {0}，是上期日均的 {1}%', money(curAvg), Math.round(pace * 100))
      }));
    } else if (pace !== null && pace <= ANALYTICS_THRESHOLD.PACE_SLOW_RATIO) {
      out.push(Object.assign({
        rule: 'pace_slow',
        level: 'ok',
        ico: '✓',
        metric: { pace: anRound(pace, 3) }
      }, {
        title: anMsg('消费节奏平稳'),
        detail: anMsg('本期日均 {0}，低于上期的 {1}%', money(curAvg), Math.round(pace * 100))
      }));
    }
  }

  /* ---- R4 占比抬升 ---- */
  const shifts = anShareShift(curC, prevC).filter(x => x.shift >= ANALYTICS_THRESHOLD.CATEGORY_SHARE_SHIFT);
  shifts.slice(0, 1).forEach(x => {
    out.push(Object.assign({
      rule: 'share_shift',
      level: 'watch',
      ico: '!',
      metric: { catId: x.catId, shift: x.shift }
    }, {
      title: anMsg('{0}在支出结构里的占比上升', x.name),
      detail: anMsg('占比 {0} 个百分点（现为 {1}%）',
                    Math.round(x.shift * 100),
                    Math.round((x.from + x.shift) * 100))
    }));
  });

  return out;
}

/* =========================================================
   五、消费洞察
   ========================================================= */

/**
 * 生成结论式洞察。
 *
 * ⚠️ 铁律：**没有数据依据就不生成**。每条洞察都必须能指回一个真实数字。
 * 任何一条需要的前置数据不足（历史为空 / 天数不够 / 预算未设），
 * 该条直接不产出，绝不用「可能」「大概」糊弄。
 *
 * @param {object} ctx
 *   cur / prev    两期流水
 *   curDays / prevDays
 *   budget        预算对象 { hasRatio, budget, spent, remaining, ratio, daysLeft }，
 *                 没有就传 null —— 此时不生成任何预算相关洞察
 * @returns {Array<{ico,text,tone}>} tone: 'info'|'warn'|'ok'
 */
function anInsights(ctx) {
  const c = ctx || {};
  const cur  = Array.isArray(c.cur)  ? c.cur  : [];
  const prev = Array.isArray(c.prev) ? c.prev : [];
  const out = [];

  const curDays  = anNum(c.curDays);
  const prevDays = anNum(c.prevDays);
  const curExp   = anSummary(cur.filter(r => r.type === 'expense')).expense;
  const prevExp  = anSummary(prev.filter(r => r.type === 'expense')).expense;

  /* ---- 洞察1：最高支出分类 ---- */
  const top = anByCategory(cur, 'expense')[0];
  if (top && curExp > 0) {
    out.push(Object.assign({
      ico: top.icon || '•',
      tone: 'info'
    }, anMsg('{0}是本期支出最高的分类，{1}，占总支出的 {2}%。',
             top.name, money(top.amount), Math.round(top.share * 100))));
  }

  /* ---- 洞察2：消费速度 ---- */
  if (curDays > 0 && prevDays > 0 && prevExp > 0) {
    const curAvg = curExp / curDays, prevAvg = prevExp / prevDays;
    const pace = prevAvg > 0 ? curAvg / prevAvg : null;
    if (pace !== null && Math.abs(pace - 1) >= 0.05) {
      const faster = pace > 1;
      out.push(Object.assign({
        ico: faster ? '!' : '✓',
        tone: faster && pace >= ANALYTICS_THRESHOLD.PACE_FAST_RATIO ? 'warn' : 'info'
      }, anMsg('本期日均支出 {0}，比上期日均{1} {2}%。',
               money(curAvg), faster ? '快' : '慢',
               Math.round(Math.abs(pace - 1) * 100))));
    }
  }

  /* ---- 洞察3：预算提前用完（必须真的有预算） ---- */
  const b = c.budget;
  if (b && b.hasRatio && b.budget > 0 && curDays > 0) {
    const curAvg = curExp / curDays;
    if (curAvg > 0) {
      const daysLeftNum = Math.floor(b.remaining / curAvg);
      if (daysLeftNum < curDays && b.remaining < b.budget * ANALYTICS_THRESHOLD.BUDGET_DAYS_EARLY + b.budget) {
        // 剩余额度按当前速度只能撑daysLeftNum 天，而本期还剩 curDays 天
        if (daysLeftNum < curDays) {
          out.push(Object.assign({
            ico: '!',
            tone: 'warn'
          }, anMsg('按当前日均 {0} 的速度，剩余的 {1} 只能再撑 {2} 天，'
                 + '比本期结束（还有 {3} 天）提前 {4} 天。',
                   money(curAvg), money(b.remaining), Math.max(0, daysLeftNum),
                   curDays, curDays - Math.max(0, daysLeftNum))));
        }
      }
    }
  }

  /* ---- 洞察4：最大单笔 ---- */
  const s = anSummary(cur);
  if (s.maxExpense) {
    const info = catInfo('expense', s.maxExpense.catId);
    // ⚠️ 分类名与备注必须**分成两个参数**。
    // 拼成 "居住· 房租" 一个字符串后，UI 侧 t() 查不到整句就退回原文，
    // 连「居住」也一起不翻译了。
    // 拆开后：{1} 是分类名（可翻译），{2} 是用户备注（**不翻译**，是用户自己的字）。
    const withNote = !!s.maxExpense.note;
    out.push(Object.assign({
      ico: info.icon || '•',
      tone: 'info'
    }, anMsg(withNote
      ? '最大的一笔支出是 {0}（{1} · {2}，{3}）。'
      : '最大的一笔支出是 {0}（{1}，{2}）。',
      money(s.maxExpense.amount), info.name,
      // 备注是**用户自己写的字**，用 {raw} 标记让 UI 跳过翻译
      withNote ? { raw: s.maxExpense.note } : '',
      s.maxExpense.date)));
  }

  /* ---- 数据不足兜底：一条都没生成就说清楚 ---- */
  if (!out.length) {
    out.push(Object.assign({
      ico: '◔',
      tone: 'info'
    }, anMsg('数据还不足，暂时无法生成洞察。')));
  }
  return out;
}

/* =========================================================
   六、给 UI 的单一入口
   ========================================================= */

/**
 * 一次性拿到统计页增强需要的全部数据。
 * UI 只调这一个函数，不自己拼 pipeline。
 *
 * @param {object} p
 *   cur        本期流水
 *   prev       上期流水
 *   curDays / prevDays
 *   budget     预算对象或 null
 * @returns {{
 *   summary, categories, compare, prevCategories,
 *   anomalies, insights, topCategory, maxExpense,
 *   momRate  本期支出相对上期的变化率
 * }}
 */
function anReport(p) {
  const q = p || {};
  const cur  = Array.isArray(q.cur)  ? q.cur  : [];
  const prev = Array.isArray(q.prev) ? q.prev : [];
  const curDays  = anNum(q.curDays);
  const prevDays = anNum(q.prevDays);

  const summary = anSummary(cur);
  const curC  = anByCategory(cur, 'expense');
  const prevC = anByCategory(prev, 'expense');

  return {
    summary,
    categories:  curC,
    prevCategories: prevC,
    compare:     anCompareCategory(curC, prevC),
    shareShift:  anShareShift(curC, prevC),
    anomalies:   anAnomalies({ cur, prev, curDays, prevDays }),
    insights:    anInsights({ cur, prev, curDays, prevDays, budget: q.budget || null }),
    topCategory: curC[0] || null,
    maxExpense:  summary.maxExpense,
    momRate:     anRate(summary.expense, anSummary(prev).expense)
  };
}

/* Node 环境下可require 供单测使用 */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ANALYTICS_THRESHOLD,
    anNum, anRate, anRound, anInRange, anByType,
    anSummary, anDailyAvg,
    anByCategory, anCompareCategory, anShareShift,
    anRange, anTrend, anAnomalies, anInsights, anReport, anMsg
  };
}