/* =========================================================
   savings.js —— 存钱数据层
   ------------------------------------------------------------
   与 store / budget / analytics / search / backup 同级：
     · 零 DOM · 零 i18n 依赖 · 不修改传入数组
     · 写盘方法返回布尔，失败时**内存保持原状**
       （调用方负责 toast 提示，本模块不碰 UI）
   独立 localStorage key：ledger_v2_savings，与账务完全隔离。
   存钱数据**暂不进备份**（bkExport/bkImport 不含本 key），
   属已知限制 —— 见 README。
   ========================================================= */

/* ---------- 存钱法元数据（icon/颜色/默认名，名字同时是 i18n key） ---------- */
const SV_METHODS = {
  flex:  { icon: '🌱', color: '#2f9e6e', name: '灵活存钱法' },
  d365:  { icon: '📅', color: '#e5533d', name: '365存钱法' },
  w52:   { icon: '🗓️', color: '#ab47bc', name: '52周存钱法' },
  w52r:  { icon: '🔁', color: '#5c6bc0', name: '52周存钱法（逆向）' },
  fixed: { icon: '📌', color: '#f0b429', name: '定额存钱法' },
  d12:   { icon: '💰', color: '#ff7043', name: '12存单法' },
  d36:   { icon: '🪙', color: '#26a69a', name: '36存单法' }
};

/** 各存钱法的周期口径（用于排期与结束日推算） */
const SV_PERIOD_OF = {
  flex: null, d365: 'day', w52: 'week', w52r: 'week',
  fixed: null,          // fixed 由用户选 week / month
  d12: 'month', d36: 'month'
};

/* ---------- 日期小工具（复用 store.js 的 ymd / parseYmd） ---------- */

/** 加 N 天 */
function svAddDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

/** 加 N 个月（超出月末自动收敛到最后一天，如 1-31 → 2-28） */
function svAddMonths(s, n) {
  const d = parseYmd(s);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return ymd(d);
}

/** 往返一致的真实日历日校验（parseYmd 会静默进位，必须拦住） */
function svValidYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return ymd(parseYmd(s)) === s;
}

function svValidAmount(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/* ---------- 计划排期（纯函数） ---------- */

/**
 * 计划的完整排期表。
 *   flex → null（无固定排期，自由存入）
 *   其余 → [{ seq, amount }, ...]
 */
function svScheduleOf(p) {
  if (!p || !SV_METHODS[p.method]) return null;
  switch (p.method) {
    case 'flex': return null;
    case 'd365': {  // 第 n 天存 n 元（递增）或 366-n 元（递减）；总额始终 66,795
      const dir = p.dir === 'desc' ? 'desc' : 'asc';
      return Array.from({ length: 365 }, (_, i) =>
        ({ seq: i + 1, amount: dir === 'desc' ? 365 - i : i + 1 }));
    }
    case 'w52': {  // 第 n 周 = base + (n-1)×step；迷你版 base=step=1 → 1,378，标准版 10/10 → 13,780
      const { base, step } = svWeekParams(p);
      return Array.from({ length: 52 }, (_, i) =>
        ({ seq: i + 1, amount: round2(base + i * step) }));
    }
    case 'w52r': { // 逆向：第 n 周 = base + (52-n)×step；迷你版第 1 周 52 元
      const { base, step } = svWeekParams(p);
      return Array.from({ length: 52 }, (_, i) =>
        ({ seq: i + 1, amount: round2(base + (51 - i) * step) }));
    }
    default: {   // fixed / d12 / d36：定额 × N 期
      // d12 / d36 的期数是方法自带的，缺 times 时按方法推导，
      // 免得纯函数被一个不完整的对象问出 0 期排期（曾因此假失败）。
      let times = p.times;
      if (!Number.isInteger(times) || times < 1) {
        times = p.method === 'd12' ? 12 : p.method === 'd36' ? 36 : NaN;
      }
      if (!Number.isInteger(times) || times < 1) return null;
      return Array.from({ length: times }, (_, i) => ({ seq: i + 1, amount: p.perAmount }));
    }
  }
}

/** 52 周法的参数：起步金额 base 与每周递增 step（缺省各为 1，即迷你版） */
function svWeekParams(p) {
  const base = svValidAmount(p.base) ? p.base : 1;
  const step = svValidAmount(p.step) ? p.step : 1;
  return { base, step };
}

/** 金额保留两位小数（避免 0.1+0.2 之类的浮点尾差进排期） */
function round2(n) { return Math.round(n * 100) / 100; }

/** 目标总额：排期法 = 排期求和；flex = 用户设的目标 */
function svTargetOf(p) {
  const s = svScheduleOf(p);
  if (!s) return svValidAmount(p.target) ? p.target : 0;
  return s.reduce((a, c) => a + c.amount, 0);
}

/** 已存总额 */
function svDepositedOf(p) {
  if (!p || !Array.isArray(p.deposits)) return 0;
  return p.deposits.reduce((a, c) => a + c.amount, 0);
}

/** 第 seq 期的应存日期 */
function svSeqDate(p, seq) {
  const period = SV_PERIOD_OF[p.method] || p.period;
  if (period === 'day')   return svAddDays(p.startDate, seq - 1);
  if (period === 'week')  return svAddDays(p.startDate, (seq - 1) * 7);
  return svAddMonths(p.startDate, seq - 1);
}

/** 计划结束日；flex 无固定期限 → null */
function svEndDateOf(p) {
  if (p.method === 'flex') return null;
  const s = svScheduleOf(p);
  if (!s || !s.length) return null;
  return svSeqDate(p, s[s.length - 1].seq);
}

/** 已存过的期号集合 */
function svDoneSeqs(p) {
  const done = new Set();
  (p.deposits || []).forEach(d => { if (d.seq !== null && d.seq !== undefined) done.add(d.seq); });
  return done;
}

/** 下一期待存期（flex 或已全部存完 → null） */
function svNextOf(p) {
  const s = svScheduleOf(p);
  if (!s) return null;
  const done = svDoneSeqs(p);
  return s.find(x => !done.has(x.seq)) || null;
}

/* =========================================================
   Savings 主对象
   ========================================================= */
const Savings = {
  KEY: 'ledger_v2_savings',
  plans: [],
  /* 计划名称长度上限（Phase 10 / P3-1）。
   * 历史上 `svBuildPlan` / `updatePlan` 对超长名称直接 slice(0, 24) ——
   * 用户（或导入的备份）看到的名字被**静默改写**，没有任何提示。
   * 现在写入路径改为「超长即拒绝」，由调用方给出明确提示；
   * 读盘路径（svSanitizePlan）仍保留截断，保证历史数据能正常加载。 */
  NAME_MAX: 24,
  /* 最近一次写入失败的原因（不持久化）：
   * 'name-too-long' | null */
  lastError: null,

  init() {
    this.plans = [];
    let raw = null;
    try { raw = localStorage.getItem(this.KEY); } catch (e) { raw = null; }
    if (!raw) return;
    let arr = null;
    try { arr = JSON.parse(raw); } catch (e) { arr = null; }
    if (!Array.isArray(arr)) return;
    this.plans = arr.map(svSanitizePlan).filter(Boolean);
  },

  /** 整体写盘：成功才替换内存；失败返回 false、内存不动 */
  _write(next) {
    let ok = true;
    try { localStorage.setItem(this.KEY, JSON.stringify(next)); } catch (e) { ok = false; }
    if (ok) this.plans = next;
    return ok;
  },

  /**
   * 新建计划。入参白名单校验，非法返回 null。
   * 成功返回新建的计划对象（内存里的引用，勿直接改）。
   */
  addPlan(input) {
    this.lastError = null;
    /* 超长名称：明确拒绝，不再静默截断（P3-1）。
     * 注意这里只拦「写入」；读盘清洗仍会截断旧数据，历史数据不受影响。 */
    if (input && typeof input.name === 'string' && input.name.trim().length > this.NAME_MAX) {
      this.lastError = 'name-too-long';
      return null;
    }
    const p = svBuildPlan(input);
    if (!p) return null;
    // 关联项目必须存在，否则回落 null（不允许关联已删除/不存在的项目）
    if (p.projectId && typeof Store !== 'undefined' && Store && typeof Store.project === 'function') {
      if (!Store.project(p.projectId)) p.projectId = null;
    }
    const next = JSON.parse(JSON.stringify(this.plans));
    next.push(p);
    return this._write(next) ? p : null;
  },

  /** 编辑计划基础信息 + 关联项目（Phase 项目分账） */
  updatePlan(id, patch) {
    this.lastError = null;
    if (typeof id !== 'string' || !id || !patch || typeof patch !== 'object') return false;
    /* 超长名称明确拒绝（P3-1）：编辑是用户主动输入，静默截断等于改用户内容 */
    if (typeof patch.name === 'string' && patch.name.trim().length > this.NAME_MAX) {
      this.lastError = 'name-too-long';
      return false;
    }
    const next = JSON.parse(JSON.stringify(this.plans));
    const p = next.find(x => x.id === id);
    if (!p) return false;
    if (typeof patch.name === 'string' && patch.name.trim()) p.name = patch.name.trim();
    if (typeof patch.startDate === 'string' && svValidYmd(patch.startDate)) p.startDate = patch.startDate;
    if (patch.projectId !== undefined) {
      let pid = typeof patch.projectId === 'string' && patch.projectId ? patch.projectId : null;
      if (pid && typeof Store !== 'undefined' && Store && typeof Store.project === 'function') {
        if (!Store.project(pid)) pid = null;   // 关联不存在项目 → 回落 null
      }
      p.projectId = pid;
    }
    return this._write(next);
  },

  /**
   * 删除项目时解除关联（Phase 项目分账）。
   * 只把关联该项目的计划 projectId 置 null —— 不删计划、不删存入记录、不改金额。
   * @returns {number|null} 解除的计划数；写盘失败 null
   */
  unlinkProject(projectId) {
    if (typeof projectId !== 'string' || !projectId) return 0;
    const { plans, count } = this._planProjectUnlink(projectId);
    if (!count) return 0;
    return this._write(plans) ? count : null;
  },

  /* 仅准备解除关联的快照，由调用方决定如何提交。 */
  _planProjectUnlink(projectId) {
    let count = 0;
    const plans = this.plans.map(plan => {
      if (plan.projectId !== projectId) return plan;
      count++;
      return { ...plan, projectId: null };
    });
    return { plans, count };
  },

  /** 删除计划（连同其存入记录） */
  removePlan(id) {
    if (typeof id !== 'string' || !id) return false;
    const next = JSON.parse(JSON.stringify(this.plans));
    const i = next.findIndex(p => p.id === id);
    if (i < 0) return false;
    next.splice(i, 1);
    return this._write(next);
  },

  /**
   * 存入一笔。
   *   flex：seq 传 null，金额自由
   *   排期法：seq 必须在排期内且未存过
   */
  deposit(planId, dep) {
    const plan = this.plans.find(p => p.id === planId);
    if (!plan) return false;
    const d = svBuildDeposit(plan, dep);
    if (!d) return false;
    const next = JSON.parse(JSON.stringify(this.plans));
    const np = next.find(p => p.id === planId);
    np.deposits.push(d);
    return this._write(next);
  },

  /** 删除一笔存入记录（退钱） */
  removeDeposit(planId, depId) {
    if (typeof depId !== 'string' || !depId) return false;
    const next = JSON.parse(JSON.stringify(this.plans));
    const np = next.find(p => p.id === planId);
    if (!np) return false;
    const i = np.deposits.findIndex(d => d.id === depId);
    if (i < 0) return false;
    np.deposits.splice(i, 1);
    return this._write(next);
  }
};

/* ---------- 构造 / 清洗（纯函数，供 init 与 addPlan 复用） ---------- */

/** 新建计划的入参校验与补全；非法返回 null */
function svBuildPlan(input) {
  if (!input || typeof input !== 'object') return null;
  const m = SV_METHODS[input.method];
  if (!m) return null;
  if (!svValidYmd(input.startDate)) return null;

  const p = {
    id: uid('sv'),
    method: input.method,
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 24) : m.name,
    icon: m.icon,
    color: m.color,
    startDate: input.startDate,
    period: SV_PERIOD_OF[input.method] || input.period || null,
    perAmount: null,
    times: null,
    target: null,
    dir: null,   // d365 专属：asc（递增）/ desc（递减）
    base: null,  // w52/w52r 专属：起步金额
    step: null,  // w52/w52r 专属：每周递增额
    deposits: [],
    /* 关联项目（Phase 项目分账）：'pid' 或 null=不关联。
       关联只建立引用，不产生交易、不改项目余额、不改 deposits。 */
    projectId: typeof input.projectId === 'string' && input.projectId
      ? input.projectId.slice(0, 40) : null,
    createdAt: new Date().toISOString()
  };

  if (input.method === 'flex') {
    if (!svValidAmount(input.target)) return null;
    p.target = input.target;
    p.period = null;
  } else if (input.method === 'fixed') {
    if (!svValidAmount(input.perAmount)) return null;
    if (!Number.isInteger(input.times) || input.times < 1 || input.times > 999) return null;
    if (input.period !== 'week' && input.period !== 'month') return null;
    p.perAmount = input.perAmount;
    p.times = input.times;
    p.period = input.period;
  } else if (input.method === 'd365') {
    p.dir = input.dir === 'desc' ? 'desc' : 'asc';
  } else if (input.method === 'w52' || input.method === 'w52r') {
    // 起步/递增可选：缺省各为 1（迷你版 1,378）；10/10 即标准版 13,780
    p.base = svValidAmount(input.base) ? input.base : 1;
    p.step = svValidAmount(input.step) ? input.step : 1;
  } else if (input.method === 'd12' || input.method === 'd36') {
    if (!svValidAmount(input.perAmount)) return null;
    p.perAmount = input.perAmount;
    p.times = input.method === 'd12' ? 12 : 36;
    p.period = 'month';
  }
  // d365 / w52 / w52r：无额外参数
  return p;
}

/** 存入记录校验；非法返回 null */
function svBuildDeposit(plan, dep) {
  if (!dep || typeof dep !== 'object') return null;
  if (!svValidYmd(dep.date)) return null;
  if (!svValidAmount(dep.amount)) return null;

  let seq = null;
  if (plan.method !== 'flex') {
    const s = svScheduleOf(plan);
    if (!s) return null;
    if (!Number.isInteger(dep.seq)) return null;
    const hit = s.find(x => x.seq === dep.seq);
    if (!hit) return null;                       // 超出排期
    if (svDoneSeqs(plan).has(dep.seq)) return null; // 该期已存过
    seq = dep.seq;
  }
  return { id: uid('sd'), seq, date: dep.date, amount: dep.amount };
}

/** 从 localStorage 读出的脏数据清洗；非法计划整体丢弃 */
function svSanitizePlan(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const m = SV_METHODS[raw.method];
  if (!m) return null;
  if (!svValidYmd(raw.startDate)) return null;

  const p = {
    id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 40) : uid('sv'),
    method: raw.method,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 24) : m.name,
    icon: m.icon,
    color: m.color,
    startDate: raw.startDate,
    period: SV_PERIOD_OF[raw.method] || (raw.period === 'week' || raw.period === 'month' ? raw.period : null),
    perAmount: null,
    times: null,
    target: null,
    dir: null,
    base: null,
    step: null,
    deposits: [],
    /* 关联项目：旧数据无此字段 → null（向前兼容，不丢计划） */
    projectId: typeof raw.projectId === 'string' && raw.projectId ? raw.projectId.slice(0, 40) : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString()
  };

  if (raw.method === 'flex') {
    if (!svValidAmount(raw.target)) return null;
    p.target = raw.target;
    p.period = null;
  } else if (raw.method === 'fixed') {
    if (!svValidAmount(raw.perAmount)) return null;
    if (!Number.isInteger(raw.times) || raw.times < 1 || raw.times > 999) return null;
    p.perAmount = raw.perAmount;
    p.times = raw.times;
    if (p.period !== 'week' && p.period !== 'month') return null;
  } else if (raw.method === 'd365') {
    // 旧数据无 dir → 默认递增；非法值同样回落递增
    p.dir = raw.dir === 'desc' ? 'desc' : 'asc';
  } else if (raw.method === 'w52' || raw.method === 'w52r') {
    p.base = svValidAmount(raw.base) ? raw.base : 1;
    p.step = svValidAmount(raw.step) ? raw.step : 1;
  } else if (raw.method === 'd12' || raw.method === 'd36') {
    if (!svValidAmount(raw.perAmount)) return null;
    p.perAmount = raw.perAmount;
    p.times = raw.method === 'd12' ? 12 : 36;
    p.period = 'month';
  }

  if (Array.isArray(raw.deposits)) {
    // 逐条清洗；seq 合法性以清洗后的计划为基准
    for (const d of raw.deposits) {
      if (!d || typeof d !== 'object') continue;
      if (!svValidYmd(d.date)) continue;
      if (!svValidAmount(d.amount)) continue;
      let seq = null;
      if (p.method !== 'flex') {
        const s = svScheduleOf(p);
        if (!s || !Number.isInteger(d.seq) || !s.find(x => x.seq === d.seq)) continue;
        seq = d.seq;
      }
      if (p.deposits.some(x => x.seq === seq) && seq !== null) continue; // 重复期号去重
      p.deposits.push({
        id: typeof d.id === 'string' && d.id ? d.id.slice(0, 40) : uid('sd'),
        seq, date: d.date, amount: d.amount
      });
    }
  }
  return p;
}

/* ---------- Node 测试导出 ---------- */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    Savings, SV_METHODS, SV_PERIOD_OF,
    svScheduleOf, svTargetOf, svDepositedOf, svSeqDate, svEndDateOf,
    svDoneSeqs, svNextOf, svAddDays, svAddMonths, svValidYmd,
    svBuildPlan, svBuildDeposit, svSanitizePlan, svWeekParams
  };
}
