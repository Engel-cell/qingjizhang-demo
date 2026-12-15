/* =========================================================
   budget.js —— 预算层
   ------------------------------------------------------------
   职责：回答「这个周期我花了多少、有没有超、超在哪」。
   设计原则：
     ① **不缓存任何汇总数字**。「本周已消费 ¥500」这类值一律不存，
        每次查询都从 Store.records 现算。新增/修改/删除流水会自动反映。
     ② **只统计支出**。收入不抵扣预算（收入 5000 + 支出 1200 + 预算 1000
        → 使用率 120%，不是 -380%）。
     ③ **分类预算与总预算并存且独立**。分类超支 ≠ 总预算超支；
        未设分类预算的支出照样计入总预算。
     ④ **不碰账务**。独立 localStorage key，只读 Store，不写 Store。
   ========================================================= */

/* ---------- 阈值常量（集中在此，不散落） ---------- */

/** 使用率 ≥ 此值判为「接近预算」 */
const BUDGET_NEAR_RATIO = 0.8;
/** 预算金额上限（防手滑输入天文数字） */
const BUDGET_MAX = 99999999.99;
/** 支持的周期类型 */
const BUDGET_TYPES = ['week', 'month', 'year'];
/** 默认空配置 */
const BUDGET_DEFAULT = {
  week:  { total: null, cats: {}, lastReminderPeriod: null },
  month: { total: null, cats: {}, lastReminderPeriod: null },
  year:  { total: null, cats: {}, lastReminderPeriod: null },
  updatedAt: 0
};

/* =========================================================
   纯函数工具（不依赖全局，避免与 store.js 的 pad2/ymd 撞名）
   ========================================================= */
const bPad2 = n => String(n).padStart(2, '0');
const bYmd = d => `${d.getFullYear()}-${bPad2(d.getMonth() + 1)}-${bPad2(d.getDate())}`;
const bDay  = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const bMon  = n => ((n % 12) + 12) % 12;

/** 日期字符串 → 预算金额。非法值（NaN/负数/Infinity/非数字）返回 null */
function bAmount(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!isFinite(n) || n < 0 || n > BUDGET_MAX) return null;
  return Math.round(n * 100) / 100;          // 分位取整，与账务口径一致
}

/** 保留两位小数（统计用） */
function bRound(n) { return Math.round((Number(n) || 0) * 100) / 100; }

/* ---------- 周期算法 ---------- */

/**
 * ISO 周：以**周一**为一周之始。
 * 周归属由「该周周四所在的年份」决定，这是 ISO-8601 的标准做法，
 * 能正确处理跨年周（如 2026-12-28～2027-01-03 属于 2027-W01）。
 */
function bIsoWeek(d) {
  const t = bDay(d);
  const dayNum = (t.getDay() + 6) % 7;      // 周一=0 … 周日=6
  t.setDate(t.getDate() - dayNum + 3);      // 移到本周周四
  const year = t.getFullYear();
  const jan4 = new Date(year, 0, 4);        // 该年第 1 周必含 1 月 4 日
  const jan4Day = (jan4.getDay() + 6) % 7;
  const week = 1 + Math.round(((t - jan4) / 86400000 - 3 + jan4Day) / 7);
  return { year, week, id: `${year}-W${bPad2(week)}` };
}

/** 某个日期所在周的周一 / 周日 */
function bWeekRange(d) {
  const t = bDay(d);
  const start = new Date(t);
  start.setDate(t.getDate() - ((t.getDay() + 6) % 7));   // 回到周一
  const end = new Date(start);
  end.setDate(start.getDate() + 6);                        // 周日
  return { start: bYmd(start), end: bYmd(end) };
}

/**
 * 周期查询。
 * @param {'week'|'month'|'year'} type
 * @param {Date} [date] 默认今天
 * @returns {{type,id,start,end}} id 形如 2026-W41 / 2026-10 / 2026
 */
function bPeriodOf(type, date) {
  const d = date instanceof Date ? date : new Date();
  if (type === 'week') {
    const w = bIsoWeek(d);
    const r = bWeekRange(d);
    return { type: 'week', id: w.id, start: r.start, end: r.end };
  }
  if (type === 'year') {
    const y = d.getFullYear();
    return { type: 'year', id: String(y), start: `${y}-01-01`, end: `${y}-12-31` };
  }
  // month（默认分支，非法 type 也落到这里，保证永不抛错）
  const y = d.getFullYear(), m = d.getMonth();
  const last = new Date(y, m + 1, 0).getDate();
  return {
    type: 'month',
    id: `${y}-${bPad2(m + 1)}`,
    start: `${y}-${bPad2(m + 1)}-01`,
    end: `${y}-${bPad2(m + 1)}-${bPad2(last)}`
  };
}

/**
 * 上一周期 id。用于「进入新周期时回看上一个周期」。
 * @param {'week'|'month'|'year'} type
 * @param {Date} [date] 当前周期的参照日期
 */
function bPrevPeriodId(type, date) {
  const d = date instanceof Date ? new Date(date) : new Date();
  if (type === 'week') {
    const r = bWeekRange(d);
    // 从本周周一退 7 天 = 上周周一
    const back = new Date(Number(r.start.slice(0, 4)),
                          Number(r.start.slice(5, 7)) - 1,
                          Number(r.start.slice(8, 10)));
    back.setDate(back.getDate() - 7);
    return bIsoWeek(back).id;
  }
  if (type === 'year') return String(d.getFullYear() - 1);
  // month
  const prev = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  return `${prev.getFullYear()}-${bPad2(prev.getMonth() + 1)}`;
}

/** 状态判定：阈值来自 BUDGET_NEAR_RATIO，不在函数里写死 */
function bStatus(spent, budget) {
  const b = Number(budget);
  if (!isFinite(b) || b <= 0) return 'unset';      // 没设预算 / 预算为 0
  const ratio = Number(spent) / b;
  if (ratio > 1) return 'over';
  if (ratio >= BUDGET_NEAR_RATIO) return 'near';
  return 'normal';
}

/* =========================================================
   Budget
   ========================================================= */
const Budget = {
  KEY: 'ledger_v2_budgets',

  cfg: JSON.parse(JSON.stringify(BUDGET_DEFAULT)),
  ready: false,

  /* ---------- 生命周期 ---------- */

  init() {
    this.cfg = this._readCfg();
    this.ready = true;
    return this.cfg;
  },

  /** 只读深拷贝，外部改不到内部状态 */
  get() { return JSON.parse(JSON.stringify(this.cfg)); },

  /** 只读某一周期的配置（副本），省去调用点到处写 .get().week */
  getType(type) {
    const slot = this.cfg[type];
    return slot ? JSON.parse(JSON.stringify(slot))
                : { total: null, cats: {}, lastReminderPeriod: null };
  },

  /** 存用量（字节），供调试面板查看 */
  usage() {
    let bytes = 0;
    try { bytes = (localStorage.getItem(this.KEY) || '').length; } catch (e) { bytes = 0; }
    return { cfg: bytes, total: bytes };
  },

  /** 隔离自查：预算只碰自己的 key */
  auditLedger() {
    let raw = null;
    try { raw = localStorage.getItem(this.KEY); } catch (e) { raw = null; }
    return { budgets: raw !== null, key: this.KEY };
  },

  /* ---------- 写入 ---------- */

  /**
   * 设置预算。
   * 两种调用形态：
   *   Budget.set('week', { total: 1000, cats: { food: 300 } })
   *   Budget.set({ week: {...}, month: {...} })      // 批量
   * 局部更新，未提及的字段保持原值。
   * 非法金额被忽略（不写入、不抛错），保持原值。
   * @returns {object|null} 更新后的配置副本；写盘失败返回 **null**（内存已回滚）
   */
  set(a, b) {
    const prev = JSON.parse(JSON.stringify(this.cfg));
    if (typeof a === 'string') {
      this._setOne(a, b);
    } else if (a && typeof a === 'object') {
      Object.keys(a).forEach(type => this._setOne(type, a[type]));
    }
    this.cfg.updatedAt = Date.now();
    if (!this._writeCfg()) { this.cfg = prev; return null; }
    return this.get();
  },

  _setOne(type, patch) {
    if (!BUDGET_TYPES.includes(type)) return;
    const slot = this.cfg[type];
    if (!patch || typeof patch !== 'object') return;

    if (patch.total !== undefined) {
      // 显式传 null 表示「取消总预算」；其它非法值一律忽略
      if (patch.total === null) slot.total = null;
      else {
        const v = bAmount(patch.total);
        if (v !== null) slot.total = v;
      }
    }

    if (patch.cats && typeof patch.cats === 'object') {
      Object.keys(patch.cats).forEach(catId => {
        const raw = patch.cats[catId];
        if (raw === null) { delete slot.cats[catId]; return; }   // 取消该分类预算
        const v = bAmount(raw);
        if (v !== null) slot.cats[catId] = v;
        // 非法值直接跳过 —— 绝不能因为一个错值就丢掉整个分类预算
      });
    }
  },

  /**
   * 清空某类预算；不传 type 则清空全部（仅预算层，账务与主题不动）
   * @returns {object|null} 写盘失败返回 **null**（内存已回滚）
   */
  clear(type) {
    const prev = JSON.parse(JSON.stringify(this.cfg));
    if (type && BUDGET_TYPES.includes(type)) {
      this.cfg[type] = { total: null, cats: {}, lastReminderPeriod: null };
    } else {
      const keep = this.cfg.lastReminderPeriod;
      this.cfg = JSON.parse(JSON.stringify(BUDGET_DEFAULT));
      this.cfg.lastReminderPeriod = keep;
    }
    this.cfg.updatedAt = Date.now();
    if (!this._writeCfg()) { this.cfg = prev; return null; }
    return this.get();
  },

  /* ---------- 查询（全部现算，不读缓存） ---------- */

  /**
   * 周期查询。
   * @param {'week'|'month'|'year'} type
   * @param {Date} [date]
   */
  getPeriod(type, date) { return bPeriodOf(type, date); },

  /**
   * 读取真实流水算出某周期的消费。
   * 只统计 type==='expense'，按日期落在 [start,end] 过滤，按 catId 聚合。
   * 作用域 = **参与总账的流水**（项目 includeInTotal=false 或记录级
   * excludeFromTotal 都不进预算）——与首页 / 总账 / 月度统计同一口径。
   * 独立项目的钱既然不计入总账，就不该占用全局预算额度。
   *
   * @param {'week'|'month'|'year'} type
   * @param {string} [periodId] 省略则取当前周期
   * @param {Date}   [date]     periodId 省略时用于定位当前周期
   * @returns {{type,period,start,end,total,byCat,count}}
   */
  getSpending(type, periodId, date) {
    const p = periodId ? this._periodById(type, periodId, date) : bPeriodOf(type, date);
    const empty = { type, period: p.id, start: p.start, end: p.end, total: 0, byCat: {}, count: 0 };

    // Store 不在（单元测试里单独跑预算层）→ 返回全零，绝不抛错
    if (typeof Store === 'undefined' || !Store || !Array.isArray(Store.records)) return empty;

    let total = 0, count = 0;
    const byCat = {};
    // 独立项目（includeInTotal=false）与记录级 excludeFromTotal 都不进预算。
    // 不直接复用 totalIncludedRecords()：它要求项目表完整，而预算层允许
    // 只用 records 驱动（单测/旧数据），项目表缺失时不能把正常记录误排除。
    // 只对「明确归属一个已存在且 includeInTotal===false 的项目」的记录排除。
    const independent = new Set(
      (Array.isArray(Store.projects) ? Store.projects : [])
        .filter(p => p && p.includeInTotal === false)
        .map(p => p.id)
    );
    for (const r of Store.records) {
      if (!r || r.type !== 'expense') continue;            // 收入不进预算
      if (r.excludeFromTotal === true) continue;           // 记录级排除
      if (independent.has(r.projectId)) continue;          // 独立项目排除
      if (typeof r.date !== 'string' || r.date < p.start || r.date > p.end) continue;
      const amt = Number(r.amount) || 0;
      total += amt;
      count++;
      const cid = r.catId || 'other';
      byCat[cid] = bRound((byCat[cid] || 0) + amt);
    }
    empty.total = bRound(total);
    empty.byCat = byCat;
    empty.count = count;
    return empty;
  },

  /**
   * 使用率 + 状态。
   * @returns {{type,period,start,end,budget,spent,ratio,remaining,status}}
   */
  getUsage(type, periodId, date) {
    const sp = this.getSpending(type, periodId, date);
    const budget = this._budgetOf(type);
    const hasBudget = budget !== null && budget > 0;
    const ratio = hasBudget ? sp.total / budget : null;
    return {
      type, period: sp.period, start: sp.start, end: sp.end,
      budget,
      spent: sp.total,
      ratio: ratio === null ? null : bRound(ratio * 100) / 100,
      remaining: hasBudget ? bRound(budget - sp.total) : null,
      status: bStatus(sp.total, budget)
    };
  },

  /**
   * 分类使用率。**未设该分类预算的分类也要返回**，
   * 否则调用方会漏掉「这 ¥300 得计入总预算」的事实。
   * @returns {Array<{catId,budget,spent,ratio,over,status,hasBudget}>}
   */
  getCategoryUsage(type, periodId, date) {
    const sp = this.getSpending(type, periodId, date);
    const cats = this.cfg[type] && this.cfg[type].cats ? this.cfg[type].cats : {};
    // 预算里有、但本期没花钱的分类也要列出来（用户需要看到「还没花」）
    const ids = new Set(Object.keys(cats).concat(Object.keys(sp.byCat)));
    return [...ids].sort().map(catId => {
      const spent = sp.byCat[catId] || 0;
      const raw = cats[catId];
      const budget = typeof raw === 'number' ? raw : null;
      const hasBudget = budget !== null && budget > 0;
      return {
        catId,
        budget,
        spent,
        hasBudget,
        ratio: hasBudget ? bRound(spent / budget * 100) / 100 : null,
        over: hasBudget ? bRound(Math.max(0, spent - budget)) : 0,
        status: hasBudget ? bStatus(spent, budget) : 'unset'
      };
    });
  },

  /**
   * 下一周期提醒：进入新周期后，检查**上一个周期**是否超预算且尚未提醒过。
   * 纯查询，不写状态 —— 真正「已提醒」由 ackReminder() 落库。
   * 不依赖定时器/后台，只在调用时（即用户打开 App 时）检查一次。
   *
   * @param {'week'|'month'|'year'} type
   * @param {Date} [date] 视作「现在」
   * @returns {null|{type,period,next,budget,spent,over,topCat}}
   */
  getReminder(type, date) {
    const slot = this.cfg[type];
    if (!slot) return null;

    const cur = bPeriodOf(type, date);
    const prevId = bPrevPeriodId(type, date);

    // 已提醒过 → 不再提醒
    if (slot.lastReminderPeriod === prevId) return null;

    // 上个周期没设预算 →无从判断超支
    const prevBudget = slot.total;
    if (!(typeof prevBudget === 'number' && prevBudget > 0)) return null;

    const sp = this.getSpending(type, prevId, date);
    if (sp.total <= prevBudget) return null;

    // 找出超支最多的分类（有预算且超了的那批里，over 最大者）
    let topCat = null;
    const cats = slot.cats || {};
    for (const catId of Object.keys(cats)) {
      const b = cats[catId];
      if (!(typeof b === 'number' && b > 0)) continue;
      const spent = sp.byCat[catId] || 0;
      if (spent <= b) continue;
      const over = bRound(spent - b);
      if (!topCat || over > topCat.over) {
        topCat = { catId, budget: b, spent, over };
      }
    }

    return {
      type,
      period: prevId,                              // 超支的那个周期
      next: cur.id,                                 // 当前周期
      budget: prevBudget,
      spent: sp.total,
      over: bRound(sp.total - prevBudget),
      topCat
    };
  },

  /**
   * 确认已提醒：把该周期标记为「不再提醒」。
   * 提醒只显示一次靠的就是这个字段。
   * @param {'week'|'month'|'year'} type
   * @param {string} [periodId] 省略则取「上一周期」，date 与 getReminder 保持同一基准
   * @param {Date}   [date]
   * @returns {object|null} 更新后的配置副本；写盘失败返回 **null**（内存已回滚）
   */
  ackReminder(type, periodId, date) {
    if (!this.cfg[type]) return this.get();
    const prev = JSON.parse(JSON.stringify(this.cfg));
    const id = periodId || bPrevPeriodId(type, date);
    this.cfg[type].lastReminderPeriod = id;
    this.cfg.updatedAt = Date.now();
    if (!this._writeCfg()) { this.cfg = prev; return null; }
    return this.get();
  },

  /* ---------- 内部 ---------- */

  /** 某类型的总预算；null 表示未设置 */
  _budgetOf(type) {
    const slot = this.cfg[type];
    if (!slot) return null;
    const v = slot.total;
    return (typeof v === 'number' && v > 0) ? v : null;
  },

  /** 由 periodId 反解该周期的起止日期。找不到就退回当前周期 */
  _periodById(type, periodId, date) {
    const d = date instanceof Date ? date : new Date();
    if (type === 'week') {
      const m = /^(\d{4})-W(\d{1,2})$/.exec(String(periodId));
      if (m) {
        const jan4 = new Date(Number(m[1]), 0, 4);
        const jan4Day = (jan4.getDay() + 6) % 7;
        const mon = new Date(Number(m[1]), 0, 4 - jan4Day + (Number(m[2]) - 1) * 7);
        const r = bWeekRange(mon);
        return { type, id: periodId, start: r.start, end: r.end };
      }
    } else if (type === 'year') {
      if (/^\d{4}$/.test(String(periodId))) {
        return { type, id: periodId, start: periodId + '-01-01', end: periodId + '-12-31' };
      }
    } else {
      const m = /^(\d{4})-(\d{1,2})$/.exec(String(periodId));
      if (m) {
        const y = Number(m[1]), mo = Number(m[2]);
        if (mo >= 1 && mo <= 12) {
          const last = new Date(y, mo, 0).getDate();
          return {
            type, id: `${y}-${bPad2(mo)}`,
            start: `${y}-${bPad2(mo)}-01`, end: `${y}-${bPad2(mo)}-${bPad2(last)}`
          };
        }
      }
    }
    return bPeriodOf(type, d);
  },

  /* ---------- 存储 ---------- */

  _readKey(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  _writeKey(k, v) {
    try { localStorage.setItem(k, v); return true; } catch (e) { return false; }
  },
  _dropKey(k) { try { localStorage.removeItem(k); } catch (e) {} },

  _readCfg() {
    const raw = this._readKey(this.KEY);
    if (!raw) return JSON.parse(JSON.stringify(BUDGET_DEFAULT));
    try {
      const v = JSON.parse(raw);
      return this._sanitize(v);
    } catch (e) {
      // JSON 损坏 → 回落到默认，不抛错也不碰账务
      return JSON.parse(JSON.stringify(BUDGET_DEFAULT));
    }
  },

  _writeCfg() { return this._writeKey(this.KEY, JSON.stringify(this.cfg)); },

  /** 逐字段清洗：任何脏数据都不能让读取崩溃 */
  _sanitize(v) {
    const out = JSON.parse(JSON.stringify(BUDGET_DEFAULT));
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;

    BUDGET_TYPES.forEach(type => {
      const src = v[type];
      if (!src || typeof src !== 'object' || Array.isArray(src)) return;

      const total = bAmount(src.total);
      if (total !== null && total > 0) out[type].total = total;

      if (src.cats && typeof src.cats === 'object' && !Array.isArray(src.cats)) {
        Object.keys(src.cats).forEach(catId => {
          const a = bAmount(src.cats[catId]);
          if (a !== null && a > 0) out[type].cats[catId] = a;
        });
      }

      if (typeof src.lastReminderPeriod === 'string' && src.lastReminderPeriod) {
        out[type].lastReminderPeriod = src.lastReminderPeriod;
      }
    });

    if (typeof v.updatedAt === 'number' && isFinite(v.updatedAt)) out.updatedAt = v.updatedAt;
    return out;
  }
};

/* ---------- 测试用导出 ---------- */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    Budget, BUDGET_DEFAULT, BUDGET_NEAR_RATIO, BUDGET_TYPES, BUDGET_MAX,
    bPeriodOf, bPrevPeriodId, bIsoWeek, bWeekRange, bStatus, bAmount
  };
}