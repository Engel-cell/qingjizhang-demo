/* =========================================================
   store.js —— 数据层
   项目（独立账本） + 总账户（聚合口径）
   ========================================================= */

/* ---------- 分类表 ---------- */
const CATS = {
  expense: [
    { id: 'food',    name: '餐饮', icon: '🍜', color: '#ff7043' },
    { id: 'daily',   name: '日用', icon: '🧻', color: '#42a5f5' },
    { id: 'traffic', name: '交通', icon: '🚇', color: '#26a69a' },
    { id: 'shop',    name: '购物', icon: '🛍️', color: '#ec407a' },
    { id: 'fun',     name: '娱乐', icon: '🎮', color: '#ab47bc' },
    { id: 'home',    name: '居住', icon: '🏠', color: '#8d6e63' },
    { id: 'study',   name: '学习', icon: '📚', color: '#5c6bc0' },
    { id: 'med',     name: '医疗', icon: '💊', color: '#ef5350' },
    { id: 'gift',    name: '人情', icon: '🎁', color: '#ffa726' },
    { id: 'other',   name: '其他', icon: '📌', color: '#90a4ae' }
  ],
  income: [
    { id: 'salary',   name: '工资', icon: '💰', color: '#12a971' },
    { id: 'parttime', name: '兼职', icon: '🧾', color: '#2f9e6e' },
    { id: 'redpack',  name: '红包', icon: '🧧', color: '#e5533d' },
    { id: 'invest',   name: '理财', icon: '📈', color: '#3f8cff' },
    { id: 'refund',   name: '报销', icon: '↩️', color: '#7e57c2' },
    { id: 'oincome',  name: '其他', icon: '✨', color: '#66bb6a' }
  ]
};

const PROJECT_COLORS = ['#2f6df6', '#12a971', '#f0b429', '#ab47bc', '#ff7043',
                        '#26a69a', '#ec407a', '#5c6bc0', '#8d6e63', '#e5533d'];

/* ---------- 工具函数 ---------- */
const pad2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const monthKey = s => s.slice(0, 7);
/** Phase 12：严格 YYYY-MM-DD 校验（拒绝 2025-13-99 这类字符串） */
const isYmd = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && ymd(parseYmd(s)) === s;
/** 全局单调序号 —— uid 的唯一性靠它兜底。
 *  同一毫秒里连续生成 800+ 个 id 时，光靠随机数必然碰撞。 */
let _uidSeq = 0;
/**
 * 生成唯一 id。
 *
 * ⚠️ **随机部分不能只取 4 位**（审计发现的 P1 缺陷）：
 *    `Math.random().toString(36).slice(2,6)` 的可选空间只有 36^4 ≈ 168 万，
 *    而 buildMock 一次就生成 820+ 条 → 两两碰撞概率约 **20%**（实测 8 轮命中 1 轮）。
 *    碰撞的后果不只是「id 不好看」：
 *      · `Store.get(id)` 只返回第一条匹配 → 另一条**永远编辑不到**
 *      · 导入校验的 dup-record-id 会拒绝整份备份 → 用户以为「备份坏了」
 *    所以加**单调序号**：同一毫秒内靠序号保证唯一，
 *    随机部分只负责跨会话降低碰撞。
 *    ⚠️ 不影响 buildMock 的排序确定性 —— 它的 tiebreaker 用数据内容键，不用 id。
 */
const uid = (p = 'r') =>
  p + Date.now().toString(36) + (_uidSeq++).toString(36) + Math.random().toString(36).slice(2, 6);
const clone = o => JSON.parse(JSON.stringify(o));

function catInfo(type, id) {
  const list = CATS[type] || [];
  return list.find(c => c.id === id) || { id: 'other', name: '其他', icon: '📌', color: '#90a4ae' };
}

function money(n) {
  const v = Math.abs(Number(n) || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return '¥ ' + v;
}
function signedMoney(rec) {
  return (rec.type === 'income' ? '+' : '−') + money(rec.amount).replace('¥ ', '¥');
}

/** 字节数 → 人类可读（用于存储占用提示）。只做单位换算，不做任何容量判断。 */
function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 / 1024).toFixed(2) + ' MB';
}

/* ---------- 默认项目 ---------- */
const DEFAULT_PROJECT = { id: 'daily', name: '日常', icon: '🏠', color: '#2f6df6', includeInTotal: true, system: true };

/* ---------- 模拟数据生成 ---------- */
const MOCK_TEMPLATES = [
  // [type, catId, 备注, 最小, 最大, 每月次数]
  ['expense', 'food',    '食堂午饭',       12,  26, 26],
  ['expense', 'food',    '早餐豆浆油条',   6,  12, 12],
  ['expense', 'food',    '和同学下馆子',   45, 120,  5],
  ['expense', 'food',    '奶茶',            9,  22, 11],
  ['expense', 'daily',   '洗发水牙膏',      25,  68,  4],
  ['expense', 'traffic', '地铁',            3,   7, 20],
  ['expense', 'traffic', '打车回学校',     14,  38,  6],
  ['expense', 'shop',    '换季 T 恤',      59, 149,  3],
  ['expense', 'shop',    '数据线 / 杂项',   9,  45,  5],
  ['expense', 'fun',     '看电影',         38,  78,  2],
  ['expense', 'fun',     '游戏',           18,  68,  4],
  ['expense', 'home',    '房租',          400, 900,  1],
  ['expense', 'home',    '宿舍电费水费',    20,  60,  2],
  ['expense', 'study',   '教材 / 笔芯',     15,  88,  3],
  ['expense', 'med',     '感冒药',          18,  56,  1],
  ['expense', 'gift',    '同学生日礼物',    30, 100,  1],
  ['expense', 'other',   '杂项',            10,  40,  4],
  ['income',  'parttime','家教结课',       200, 460,  3],
  ['income',  'redpack', '家里给的生活费',  500,1200,  1],
  ['income',  'salary',  '奖学金',        500,2000,  1],
  ['income',  'refund',  '团费退回',        50, 160,  1],
  ['income',  'invest',  '基金赎回',        30, 220,  2]
];

/** 额外项目的账目模板 */
const PROJECT_TEMPLATES = {
  'p-gaokao': [
    ['expense', 'study',   '考研数学讲义',    45, 120, 3],
    ['expense', 'study',   '网课 / 题库',     60, 260, 3],
    ['expense', 'daily',   '打印资料',        10,  35, 3],
    ['expense', 'food',    '自习室咖啡',       8,  20, 6],
    ['expense', 'traffic', '通勤公交',         2,   6, 8],
    ['income',  'parttime','家教',           200, 460, 4],
    ['income',  'invest',  '兼职稿费',        80, 300, 2]
  ],
  'p-skill': [
    ['expense', 'fun',     '吉他课 / 教材',   90, 300, 2],
    ['expense', 'shop',    '琴弦 / 配件',     30, 120, 2],
    ['expense', 'fun',     '演出场地',        60, 200, 1],
    ['income',  'parttime','街头演出',       150, 500, 2]
  ]
};

/** 生成最近 N 个月流水 */
function buildMock(months = 6) {
  const list = [];
  const today = new Date();
  let seed = 20260906;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  // 基准时间戳固定，不取 Date.now()。
  // Date.now() 会让同一批模拟数据每次运行都产生不同的 createdAt，
  // 进而导致排序抖动（同数据不同序），像素级视觉回归因此无法进行。
  const baseTs = new Date(2026, 0, 1).getTime();

  const pushSet = (templates, projectId, extraExcludeRate = 0) => {
    for (let back = months - 1; back >= 0; back--) {
      const md = new Date(today.getFullYear(), today.getMonth() - back, 1);
      const year = md.getFullYear(), month = md.getMonth();
      const dim = new Date(year, month + 1, 0).getDate();
      const maxDay = back === 0 ? today.getDate() : dim;

      templates.forEach(([type, catId, note, min, max, times]) => {
        const count = Math.max(1, Math.round(times * (maxDay / dim)));
        for (let i = 0; i < count; i++) {
          const day = 1 + Math.floor(rnd() * maxDay);
          list.push({
            id: uid(),
            type, catId, note,
            amount: Math.round((min + rnd() * (max - min)) * 100) / 100,
            date: ymd(new Date(year, month, day)),
            projectId,
            excludeFromTotal: extraExcludeRate > 0 && rnd() < extraExcludeRate,
            createdAt: baseTs + back * 86400000 + day * 3600000 + i
          });
        }
      });
    }
  };

  pushSet(MOCK_TEMPLATES, 'daily');
  pushSet(PROJECT_TEMPLATES['p-gaokao'], 'p-gaokao', 0.25);   // 考研项目：多数计入总账，约 1/4 单独排除
  pushSet(PROJECT_TEMPLATES['p-skill'], 'p-skill', 0);         // 练手项目：整项目不入总账

  // 保证当月有单笔排除样本，方便看到「未入总账」标记
  const todayKey = ymd(new Date());
  const monthly = list.filter(r => monthKey(r.date) === todayKey.slice(0, 7));
  const pool = monthly.filter(r => r.projectId === 'daily').slice(0, 2);
  pool.forEach(r => { r.excludeFromTotal = true; });

  // 排序：日期倒序 → createdAt 倒序 → 内容键升序
  //
  // ⚠️ 最后一级 tiebreaker 不能省，而且**必须用数据内容，不能用 id**。
  // 原因：createdAt 由 Date.now() 派生，id 由 uid() 里的 Math.random() 派生，
  // 同一批模拟数据在不同次运行里这两者都不同 → 同一天内的记录顺序会抖动。
  // 后果是「同一个 seed 每次打开顺序不同」，也让像素级视觉回归彻底没法做
  // （同数据不同序 = 满屏差异，但数据本身毫无变化）。
  // 用 catId + amount + note + projectId 组成内容键，它只依赖 rnd()，
  // 而 rnd() 有固定种子，因此完全确定。
  const keyOf = r => r.catId + '|' + r.amount + '|' + r.note + '|' + r.projectId;
  return list.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
    return keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0;
  });
}

const MOCK_PROJECTS = [
  { id: 'daily',    name: '日常',     icon: '🏠', color: '#2f6df6', includeInTotal: true,  system: true,  createdAt: 1 },
  { id: 'p-gaokao', name: '考研上岸', icon: '📖', color: '#12a971', includeInTotal: true,  system: false, createdAt: 2 },
  { id: 'p-skill',  name: '吉他练手', icon: '🎸', color: '#ab47bc', includeInTotal: false, system: false, createdAt: 3 }
];

/* =========================================================
   Store
   ========================================================= */
const Store = {
  KEY_REC: 'ledger_v2_records',
  KEY_PRJ: 'ledger_v2_projects',
  /* 「我的钱包」唯一新增的 key（用户明确授权：方案 A，仅此一个例外）。
   * 只存**账户实体元数据**；资金交易仍是 records 里的流水，
   * 通过 accountId / fromAccountId / toAccountId 引用账户。 */
  KEY_ACC: 'ledger_v2_accounts',
  /* Wallet 2.0 —— 独立真实资产钱包（与 Account 完全隔离的全新 key）。
   * 只存钱包实体元数据 + 钱包专属 flow（transfer / adjust）；
   * 记账联动仍走 records 上的 walletId 引用。旧数据无此 key → 空数组，不写盘。 */
  KEY_WAL: 'ledger_v2_wallets',
  KEY_PROJECT_REMOVAL: 'ledger_v2_project_removal',

  records: [],
  projects: [],
  accounts: [],
  wallets: [],

  /* 上一次 removeProject 的失败码，供 UI 区分普通写入失败与待恢复事务。 */
  removeError: null,

  init() {
    this._recoverProjectRemoval();
    this.records = this._read(this.KEY_REC, null);
    this.projects = this._read(this.KEY_PRJ, null);
    /* 旧数据没有这个 key → _read 返回 null → 内存里给空数组，但**不写盘**。
     * 写盘会让从未用过钱包的用户凭空多出一个 key，
     * 也会让「旧版数据迁移后保持不变」这类断言失去意义。 */
    this.accounts = this._read(this.KEY_ACC, null) || [];
    /* 旧数据没有 wallets key → 空数组，但**不写盘**（与 accounts 同范式） */
    this.wallets = this._read(this.KEY_WAL, null) || [];

    if (!this.projects || !this.projects.length) {
      this.projects = clone(MOCK_PROJECTS);
      this._saveProjects();
    }
    if (!this.records) {
      this.records = buildMock();
      this._saveRecords();
    }
    this._sanitize();
  },

  _read(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v : fallback;
    } catch (e) { return fallback; }
  },
  /* ---------- 落盘：失败必须被看见 ----------
   * ⚠️ 旧实现是 `try{...}catch(e){}` —— 配额超限时内存里已经改了、
   *    磁盘上没写，界面却照常显示成功，刷新就「凭空消失」。
   *    现在统一返回 true/false，由调用方决定是否回滚内存。 */
  _writeKey(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (e) { return false; }
  },
  _saveRecords() { return this._writeKey(this.KEY_REC, this.records); },
  _saveProjects() { return this._writeKey(this.KEY_PRJ, this.projects); },
  _saveAccounts() { return this._writeKey(this.KEY_ACC, this.accounts); },
  _saveWallets() { return this._writeKey(this.KEY_WAL, this.wallets); },

  /**
   * 同时写 records + projects + accounts 的原子提交。
   *
   * 供重置和清除数据使用，钱包键仅在调用方提供钱包快照时写入。
   *
   * 返回值三态（调用方必须区分，不能只当 boolean 用）：
   *   true            全部写成功
   *   false           失败，且已成功回滚到旧值（数据一致）
   *   'inconsistent'  失败，且**回滚本身也失败** —— 磁盘可能停留在
   *                   「半份新 + 半份旧」，调用方必须明确告知用户，
   *                   绝不能当成普通失败、更不能当成成功。
   */
  _commitAll(prevRec, prevPrj, prevAcc, prevWal) {
    /* prevWal 可省略：没有钱包参与时（旧调用方）保持原三 key 行为，
     * 且不写 wallets key —— 维护「无钱包用户 key 数不变」的既有不变量。 */
    const withWal = arguments.length >= 4 && prevWal !== undefined && prevWal !== null;
    const okR = this._saveRecords();
    const okP = this._saveProjects();
    const okA = this._saveAccounts();
    const okW = withWal ? this._saveWallets() : true;
    if (okR && okP && okA && okW) return true;

    // 回滚：把已写成功的 key 写回旧值。回滚也要看返回值。
    let rollbackOk = true;
    if (okR) { this.records = prevRec; if (!this._saveRecords()) rollbackOk = false; }
    if (okP) { this.projects = prevPrj; if (!this._saveProjects()) rollbackOk = false; }
    if (okA) { this.accounts = prevAcc; if (!this._saveAccounts()) rollbackOk = false; }
    if (withWal && okW) { this.wallets = prevWal; if (!this._saveWallets()) rollbackOk = false; }

    // 内存无论如何恢复旧值，保证进程内视图一致
    this.records = prevRec;
    this.projects = prevPrj;
    this.accounts = prevAcc;
    if (withWal) this.wallets = prevWal;
    return rollbackOk ? false : 'inconsistent';
  },

  /* 删除回滚恢复原始存储值，包括本来不存在的键。完成后才清除日志。 */
  _restoreProjectRemoval(previous) {
    for (let i = previous.length - 1; i >= 0; i--) {
      const [key, raw] = previous[i];
      if (localStorage.getItem(key) === raw) continue;
      if (raw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, raw);
    }
    localStorage.removeItem(this.KEY_PROJECT_REMOVAL);
  },

  _recoverProjectRemoval() {
    try {
      const journal = localStorage.getItem(this.KEY_PROJECT_REMOVAL);
      if (journal === null) return;
      const previous = JSON.parse(journal);
      const keys = [this.KEY_REC, this.KEY_PRJ, 'ledger_v2_savings'];
      if (!Array.isArray(previous) || !previous.length || previous.length > keys.length ||
          !previous.every(entry => Array.isArray(entry) && entry.length === 2 &&
            keys.includes(entry[0]) && (entry[1] === null || typeof entry[1] === 'string')) ||
          new Set(previous.map(([key]) => key)).size !== previous.length) {
        throw new Error('Invalid project removal journal');
      }
      this._restoreProjectRemoval(previous);
    } catch (error) {
      throw new Error('project-removal-recovery-required', { cause: error });
    }
  },

  /* localStorage 只保证单键写入。日志先落盘，删除日志是这次操作的提交点。 */
  _commitProjectRemoval(updates) {
    let previous, next;
    try {
      if (localStorage.getItem(this.KEY_PROJECT_REMOVAL) !== null) return 'rollback-failed';
      previous = updates.map(([key]) => [key, localStorage.getItem(key)]);
      next = updates.map(([key, value]) => [key, JSON.stringify(value)]);
      localStorage.setItem(this.KEY_PROJECT_REMOVAL, JSON.stringify(previous));
    } catch (error) {
      return 'write-failed';
    }
    try {
      for (const [key, raw] of next) localStorage.setItem(key, raw);
      localStorage.removeItem(this.KEY_PROJECT_REMOVAL);
      return null;
    } catch (error) {
      try {
        this._restoreProjectRemoval(previous);
      } catch (rollbackError) {
        return 'rollback-failed';
      }
      return 'write-failed';
    }
  },

  /** 兼容旧数据：给没有 projectId 的记录补默认项目；给账户补缺失字段 */
  _sanitize() {
    const ids = new Set(this.projects.map(p => p.id));
    if (!ids.has('daily')) this.projects.unshift(clone(DEFAULT_PROJECT));

    /* 项目字段补全（Phase 9 / F2）：`includeInTotal` 只能是布尔。
     * 缺失或类型非法 → 补 true（普通项目默认计入总账），
     * **显式 false 一律保留** —— 那是用户的选择，不能被覆盖。
     * 补全后磁盘与内存都是布尔，总账 / 预算 / 项目页读到的口径才能一致。 */
    let prjDirty = false;
    this.projects.forEach(p => {
      if (!p || typeof p !== 'object') return;
      if (typeof p.includeInTotal !== 'boolean') { p.includeInTotal = true; prjDirty = true; }
    });
    if (prjDirty) this._saveProjects();

    let dirty = false;
    this.records.forEach(r => {
      if (!r.projectId || !ids.has(r.projectId)) { r.projectId = 'daily'; dirty = true; }
      if (typeof r.excludeFromTotal !== 'boolean') { r.excludeFromTotal = false; dirty = true; }
    });
    if (dirty) this._saveRecords();

    /* 账户字段补全。**只补缺失字段，不猜归属、不批量回填流水。**
     * 没有 accounts key 的旧数据走不到这里（init 时就是空数组）。 */
    let accDirty = false;
    this.accounts.forEach(a => {
      if (!a || typeof a !== 'object') return;
      if (typeof a.kind !== 'string' || (a.kind !== 'asset' && a.kind !== 'debt')) {
        a.kind = 'asset'; accDirty = true;
      }
      if (typeof a.provider !== 'string' || !a.provider) { a.provider = 'custom'; accDirty = true; }
      if (typeof a.name !== 'string' || !a.name) { a.name = '未命名账户'; accDirty = true; }
      if (typeof a.archived !== 'boolean') { a.archived = false; accDirty = true; }
      const ob = Number(a.openingBalance);
      if (!Number.isFinite(ob) || ob < 0) { a.openingBalance = 0; accDirty = true; }
    });
    if (accDirty) this._saveAccounts();

    /* Wallet 2.0 字段补全。**只补缺失字段，不猜归属、不批量回填流水的 walletId。**
     * 旧流水没有 walletId 就保持没有 —— 不指定就是不指定。 */
    let walDirty = false;
    this.wallets.forEach(w => {
      if (!w || typeof w !== 'object') return;
      if (typeof w.type !== 'string' || !w.type) { w.type = 'other'; walDirty = true; }
      if (typeof w.name !== 'string' || !w.name) { w.name = '未命名钱包'; walDirty = true; }
      if (typeof w.provider !== 'string' || !w.provider) { w.provider = 'custom'; walDirty = true; }
      /* Phase4：旧钱包无用途字段 → 赋「其他」。这是元数据字段补全，
         与 type/provider 的处理一致；不触碰余额/流水，不改变资金。 */
      if (typeof w.purposeCategory !== 'string' || !w.purposeCategory) { w.purposeCategory = '其他'; walDirty = true; }
      if (typeof w.enabled !== 'boolean') { w.enabled = true; walDirty = true; }
      const wob = Number(w.openingBalance);
      if (!Number.isFinite(wob) || wob < 0) { w.openingBalance = 0; walDirty = true; }
      if (typeof w.sortOrder !== 'number' || !Number.isFinite(w.sortOrder)) { w.sortOrder = 0; walDirty = true; }
      if (!Array.isArray(w.flows)) { w.flows = []; walDirty = true; }
    });
    if (walDirty) this._saveWallets();
  },

  /** @returns {boolean|'inconsistent'} 失败时内存已回滚，界面必须据此提示 */
  reset() {
    const prevRec = this.records, prevPrj = this.projects, prevAcc = this.accounts;
    const prevWal = this.wallets.length ? this.wallets : null;
    this.records = buildMock();
    this.projects = clone(MOCK_PROJECTS);
    this.accounts = [];
    this.wallets = [];
    return this._commitAll(prevRec, prevPrj, prevAcc, prevWal);
  },

  /**
   * 清空账务：留下**空账本 + 仅默认项目**。
   *
   * ⚠️ 不能只把 localStorage 的 key 删掉就算完 —— init() 一旦发现
   *    `ledger_v2_records` 缺失，会立刻重灌 buildMock() 的示例数据
   *    （800+ 条），用户会以为「清空根本没生效」。
   *    空数组是 init() 认可的合法状态（`![]` 为 false），所以写回
   *    `[]` 才是真正的「清空」。
   *
   * 账户同理：写回 `[]` 而不是删 key —— 删掉会让「清除所有数据」后
   * 钱包状态看起来像「从未初始化过」，且 `app.js` 按 `ledger_v2_` 前缀
   * 遍历删除的逻辑也会漏掉它。
   *
   * @returns {boolean|'inconsistent'} 失败时为 false（内存已回滚）；
   *          'inconsistent' 表示回滚也失败，磁盘可能不一致。
   */
  clearAll() {
    const prevRec = this.records, prevPrj = this.projects, prevAcc = this.accounts;
    const prevWal = this.wallets.length ? this.wallets : null;
    this.records = [];
    this.projects = [clone(DEFAULT_PROJECT)];
    this.accounts = [];
    this.wallets = [];
    return this._commitAll(prevRec, prevPrj, prevAcc, prevWal);
  },

  /* ---------- 项目 CRUD ---------- */
  project(id) { return this.projects.find(p => p.id === id) || null; },

  createProject(data) {
    const p = Object.assign({
      id: uid('p-'), name: '新项目', icon: '📁',
      color: PROJECT_COLORS[this.projects.length % PROJECT_COLORS.length],
      includeInTotal: true, system: false, createdAt: Date.now()
    }, data);
    /* Phase 12：新项目默认「已确认初始余额 0 + 创建日生效」。
     * 旧项目（字段缺失）不走这里，保持 unconfirmed，绝不自动填 0。 */
    if (p.initialBalance === undefined && p.initialBalanceDate === undefined) {
      const nd = typeof p.createdAt === 'number' ? new Date(p.createdAt) : new Date();
      p.initialBalance = 0;
      p.initialBalanceDate = ymd(nd);
    }
    /* id 唯一性（Phase 9 / F3）：同 id 两条会让 removeProject 一次删两条，
     * 也让 records / savings 的归属变得不可判定。uid 正常不会撞，
     * 但调用方显式传入 id 时必须拦住。 */
    if (this.projects.some(x => x && x.id === p.id)) return null;
    this.projects.push(p);
    if (!this._saveProjects()) { this.projects.pop(); return null; }
    return p;
  },

  updateProject(id, patch) {
    const i = this.projects.findIndex(p => p.id === id);
    if (i < 0) return null;
    const prev = this.projects[i];
    this.projects[i] = Object.assign({}, prev, patch);
    if (!this._saveProjects()) { this.projects[i] = prev; return null; }
    return this.projects[i];
  },

  /** @returns {number|null} 成功返回被转移的流水数；写盘失败返回 null */
  removeProject(id) {
    this.removeError = null;
    if (id === 'daily') { this.removeError = 'system-project'; return false; }  // 日常是默认账本，不允许删
    /* 同 id 多条项目 → 直接拒绝（Phase 9-B / A2）。
     * 记录迁移与计划解绑都是「按 id 批量」的：删掉其中一条后，剩下的那条
     * 会被剥掉全部记录（迁回 daily）和全部计划关联（置 null），变成空壳 ——
     * 等于「删一个项目、坏两个」。恢复前替用户猜归属比拒绝更危险，
     * 所以这里在任何写入之前就返回失败，三处存储一个字节都不动。 */
    let sameId = 0;
    for (let i = 0; i < this.projects.length; i++) {
      if (this.projects[i] && this.projects[i].id === id) sameId++;
    }
    if (sameId > 1) { this.removeError = 'dup-project-id'; return null; }
    if (sameId === 0) { this.removeError = 'not-found'; return null; }

    const n = this.projectCount(id);
    const records = n ? this.records.map(r => r.projectId === id ? { ...r, projectId: 'daily' } : r) : this.records;
    const projects = this.projects.filter(p => !p || p.id !== id);
    const savings = typeof Savings !== 'undefined' ? Savings : null;
    const unlink = savings ? savings._planProjectUnlink(id) : null;
    const updates = [];
    if (n) updates.push([this.KEY_REC, records]);
    updates.push([this.KEY_PRJ, projects]);
    if (unlink && unlink.count) updates.push([savings.KEY, unlink.plans]);

    this.removeError = this._commitProjectRemoval(updates);
    if (this.removeError) return null;
    this.records = records;
    this.projects = projects;
    if (unlink && unlink.count) savings.plans = unlink.plans;
    return n;
  },

  projectCount(id) { return this.records.filter(r => r.projectId === id).length; },

  /* =========================================================
     重复项目 ID 体检与修复（Phase 10 / P3-2）
     ---------------------------------------------------------
     背景：记录与存钱计划**只按 projectId 关联**，项目对象本身没有
     「这条记录属于哪一个同 id 副本」的信息。因此可以安全做的唯一
     修复是：让用户选择保留哪一个**项目对象**（名称/图标/颜色/创建时间），
     其余同 id 副本移除；记录与计划因为 id 不变，一条都不动。

     明确不做：
       · 不自动合并、不自动选默认项、不自动迁移任何记录；
       · 不重写 id（那会破坏 records / savings 的引用）；
       · 不动 savings（计划关联保持原样，绝不静默改写）。
     ========================================================= */

  /**
   * 只读体检：返回所有「同 id 出现多次」的项目组。
   * 无重复时返回空数组。
   */
  dupProjectGroups() {
    const idx = new Map();
    for (let i = 0; i < this.projects.length; i++) {
      const p = this.projects[i];
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id) continue;
      if (!idx.has(p.id)) idx.set(p.id, []);
      idx.get(p.id).push(i);
    }
    const out = [];
    idx.forEach((idxs, id) => {
      if (idxs.length < 2) return;
      const recCount = this.records.filter(r => r && r.projectId === id).length;
      const planCount = (typeof Savings !== 'undefined' && Savings && Array.isArray(Savings.plans))
        ? Savings.plans.filter(p => p && p.projectId === id).length
        : 0;
      out.push({
        id,
        recordCount: recCount,
        planCount,
        items: idxs.map(i => {
          const p = this.projects[i];
          return {
            index: i,
            name: typeof p.name === 'string' ? p.name : '',
            icon: p.icon,
            color: p.color,
            createdAt: p.createdAt
          };
        })
      });
    });
    return out;
  },

  /**
   * 修复一组重复 ID：保留 `keepIndex`（在 `dupProjectGroups()[].items`
   * 中的序号）对应的项目对象，移除同 id 的其它条目。
   *
   * 原子性：只写 `ledger_v2_projects` 一个 key；写失败时内存回滚，
   * records / savings 从未被读写过，因此不可能出现半完成状态。
   *
   * @returns {{ok:true, id:string, removed:number} | {ok:false, error:string}}
   */
  resolveDuplicateProject(id, keepIndex) {
    this.removeError = null;
    if (typeof id !== 'string' || !id) return { ok: false, error: 'bad-id' };

    const idxs = [];
    for (let i = 0; i < this.projects.length; i++) {
      const p = this.projects[i];
      if (p && p.id === id) idxs.push(i);
    }
    if (idxs.length < 2) return { ok: false, error: 'not-duplicate' };
    if (!Number.isInteger(keepIndex) || keepIndex < 0 || keepIndex >= idxs.length) {
      return { ok: false, error: 'bad-index' };
    }

    const keepAt = idxs[keepIndex];
    const next = [];
    for (let i = 0; i < this.projects.length; i++) {
      const p = this.projects[i];
      // 同 id 且不是「保留项」→ 跳过；其它项目（含 null 脏项）原样保留
      if (p && p.id === id && i !== keepAt) continue;
      next.push(p);
    }

    const prev = this.projects;
    this.projects = next;
    if (!this._saveProjects()) {
      this.projects = prev;           // 写盘失败 → 内存回滚，磁盘本来就没变
      this.removeError = 'write-failed';
      return { ok: false, error: 'write-failed' };
    }
    return { ok: true, id: id, removed: idxs.length - 1 };
  },

  /* ---------- 记录 CRUD ---------- */

  /**
   * 账户引用是否合法：undefined / null 表示「未关联」（旧流水就是这个状态，放行）；
   * 非空值必须指向一个真实存在的账户，否则拒绝 —— 绝不让悬空引用静默进库。
   */
  _accRefOk(v) {
    if (v === undefined || v === null || v === '') return true;
    return typeof v === 'string' && !!this.account(v);
  },

  /** Wallet 2.0 钱包引用是否合法：undefined / null / '' 表示「不指定」（旧流水默认态）；
   *  非空值必须指向一个真实存在的钱包，杜绝悬空引用。 */
  _walRefOk(v) {
    if (v === undefined || v === null || v === '') return true;
    return typeof v === 'string' && !!this.wallet(v);
  },

  add(rec) {
    const item = Object.assign({
      id: uid(), type: 'expense', catId: 'food', amount: 0,
      note: '', date: ymd(new Date()), projectId: 'daily', excludeFromTotal: false,
      createdAt: Date.now()
    }, rec);
    /* id 唯一性：同 id 二次插入会让 Store.get() 只中一条，
     * 另一条永远编辑不到（store.js 顶部注释记录过同类 P1 缺陷）。 */
    if (item.id && this.get(item.id)) return null;
    /* 账户引用校验：悬空 accountId / fromAccountId / toAccountId 一律拒绝 */
    if (!this._accRefOk(item.accountId)) return null;
    if (!this._accRefOk(item.fromAccountId)) return null;
    if (!this._accRefOk(item.toAccountId)) return null;
    /* Wallet 2.0：walletId 必须指向存在的钱包；缺省/undefined/null 视为不指定 */
    if (!this._walRefOk(item.walletId)) return null;
    this.records.unshift(item);
    if (!this._saveRecords()) { this.records.shift(); return null; }
    return item;
  },

  update(id, patch) {
    const i = this.records.findIndex(r => r.id === id);
    if (i < 0) return null;
    const prev = this.records[i];
    const next = Object.assign({}, prev, patch);
    /* 账户引用校验：把记录改到不存在的账户同样要拒绝 */
    if (!this._accRefOk(next.accountId)) return null;
    if (!this._accRefOk(next.fromAccountId)) return null;
    if (!this._accRefOk(next.toAccountId)) return null;
    if (!this._walRefOk(next.walletId)) return null;
    this.records[i] = next;
    if (!this._saveRecords()) { this.records[i] = prev; return null; }
    return this.records[i];
  },

  /** @returns {boolean} 写盘失败返回 false（内存已回滚，记录还在） */
  remove(id) {
    const i = this.records.findIndex(r => r.id === id);
    if (i < 0) return false;
    const prev = this.records[i];
    this.records = this.records.filter(r => r.id !== id);
    if (!this._saveRecords()) { this.records.splice(i, 0, prev); return false; }
    return true;
  },

  get(id) { return this.records.find(r => r.id === id) || null; },

  /* =======================================================
     账户 CRUD（「我的钱包」）
     -------------------------------------------------------
     · 账户是**实体元数据**，存 KEY_ACC；资金交易是流水，存 KEY_REC。
     · 余额永远是「算出来的」：openingBalance + Σ关联流水影响，
       **不维护任何余额快照字段**（wallet.js 的纯函数负责算）。
     · 写盘失败一律回滚内存并返回 null / false，绝不假成功。
     ======================================================= */

  /** 取一个账户 */
  account(id) { return this.accounts.find(a => a && a.id === id) || null; },

  /** 规范化金额：两位小数、非负、有限数。非法返回 null */
  _normAmt(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(n * 100) / 100;
  },

  /** updatedAt 严格单调推进，避免同一毫秒内 prev === next 让调用方误判「没更新」 */
  _nextTs(prev) {
    const now = Date.now();
    return (typeof prev === 'number' && now <= prev) ? prev + 1 : now;
  },

  /**
   * 新建账户。
   * @returns {object|null} 写盘失败 / 校验不过返回 null（内存已回滚）
   */
  createAccount(data) {
    const kind = data && data.kind;
    if (kind !== 'asset' && kind !== 'debt') return null;
    const name = data && typeof data.name === 'string' ? data.name.trim() : '';
    if (!name) return null;
    const ob = this._normAmt(data && data.openingBalance !== undefined ? data.openingBalance : 0);
    if (ob === null) return null;
    const provider = data && typeof data.provider === 'string' && data.provider
      ? data.provider : 'custom';
    const a = {
      id: uid('a-'), name: name, kind: kind, provider: provider,
      openingBalance: ob, createdAt: Date.now(), updatedAt: Date.now(),
      archived: false
    };
    this.accounts.push(a);
    if (!this._saveAccounts()) { this.accounts.pop(); return null; }
    return a;
  },

  /** 改账户。id / kind 不允许改（kind 变更会颠覆余额语义，属危险操作） */
  updateAccount(id, patch) {
    const i = this.accounts.findIndex(a => a && a.id === id);
    if (i < 0) return null;
    const prev = this.accounts[i];
    const p = patch || {};
    if (p.kind !== undefined && p.kind !== prev.kind) return null;   // 禁止改 kind
    if (p.id !== undefined && p.id !== prev.id) return null;         // 禁止改 id
    let name = prev.name;
    if (p.name !== undefined) {
      if (typeof p.name !== 'string' || !p.name.trim()) return null;
      name = p.name.trim();
    }
    let ob = prev.openingBalance;
    if (p.openingBalance !== undefined) {
      const v = this._normAmt(p.openingBalance);
      if (v === null) return null;
      ob = v;
    }
    const next = Object.assign({}, prev, p, {
      name: name, openingBalance: ob,
      updatedAt: this._nextTs(prev.updatedAt)
    });
    this.accounts[i] = next;
    if (!this._saveAccounts()) { this.accounts[i] = prev; return null; }
    return next;
  },

  /** 停用账户：历史流水一条不动，只是不再出现在可选项里 */
  archiveAccount(id) {
    const i = this.accounts.findIndex(a => a && a.id === id);
    if (i < 0) return false;
    const prev = this.accounts[i];
    if (prev.archived === true) return true;                        // 幂等
    this.accounts[i] = Object.assign({}, prev, {
      archived: true, updatedAt: this._nextTs(prev.updatedAt)
    });
    if (!this._saveAccounts()) { this.accounts[i] = prev; return false; }
    return true;
  },

  /**
   * 删除账户。**名下有流水关联时一律拒绝**（只能停用）——
   * 这是「删除不允许破坏历史记录」的最强保证。
   */
  removeAccount(id) {
    if (!this.account(id)) return false;
    const used = this.records.some(r =>
      r && (r.accountId === id || r.fromAccountId === id || r.toAccountId === id));
    if (used) return false;
    const prev = this.accounts;
    this.accounts = this.accounts.filter(a => !a || a.id !== id);
    if (!this._saveAccounts()) { this.accounts = prev; return false; }
    return true;
  },

  /** 资金流水共用的入参校验：方向、账户、金额、日期 */
  _fundOk(fromId, toId, amount, date, wantFrom, wantTo) {
    const from = this.account(fromId), to = this.account(toId);
    if (!from || !to) return null;
    if (from.id === to.id) return null;
    if (from.kind !== wantFrom || to.kind !== wantTo) return null;
    const amt = this._normAmt(amount);
    if (amt === null || amt <= 0) return null;                      // 零 / 负数 / 非法一律拒
    const d = date || ymd(new Date());
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
    return { from: from, to: to, amount: amt, date: d };
  },

  /**
   * 账户互转：仅允许 **资产账户 → 资产账户**。
   * 不计入支出、不计入收入（统计模块按 type 过滤，天然安全）。
   * 只写 records 一个 key —— 账户数据本身不变，余额由流水算出。
   * @returns {object|null}
   */
  addTransfer(o) {
    o = o || {};
    const v = this._fundOk(o.fromAccountId, o.toAccountId, o.amount, o.date, 'asset', 'asset');
    if (!v) return null;
    const item = {
      id: uid('t-'), type: 'transfer', catId: 'transfer', amount: v.amount,
      note: typeof o.note === 'string' ? o.note : '',
      date: v.date, projectId: 'daily', excludeFromTotal: true,
      fromAccountId: v.from.id, toAccountId: v.to.id,
      createdAt: Date.now()
    };
    this.records.unshift(item);
    if (!this._saveRecords()) { this.records.shift(); return null; }
    return item;
  },

  /**
   * 偿还负债：**资产账户 → 负债账户**。现金减少、欠款减少。
   * 不计入支出（否则还款会被重复统计成消费）。
   * @returns {object|null}
   */
  addRepay(o) {
    o = o || {};
    const v = this._fundOk(o.fromAccountId, o.toAccountId, o.amount, o.date, 'asset', 'debt');
    if (!v) return null;
    const item = {
      id: uid('y-'), type: 'repay', catId: 'repay', amount: v.amount,
      note: typeof o.note === 'string' ? o.note : '',
      date: v.date, projectId: 'daily', excludeFromTotal: true,
      fromAccountId: v.from.id, toAccountId: v.to.id,
      createdAt: Date.now()
    };
    this.records.unshift(item);
    if (!this._saveRecords()) { this.records.shift(); return null; }
    return item;
  },

  /* =======================================================
     Wallet 2.0 —— 独立真实资产钱包
     -------------------------------------------------------
     · 钱包实体存 KEY_WAL；记账联动走 records 的 walletId 引用。
     · 余额无快照字段，现算：openingBalance + Σ(联动) + Σ(flows)，
       由 wallet2-core.js 的纯函数负责。
     · 转账 / 调整只写 wallet.flows，不写 records —— 不污染统计口径，
       且单 key 原子，天然保证「总资产不变」与「不半更新」。
     ======================================================= */

  /** 取一个钱包 */
  wallet(id) { return this.wallets.find(w => w && w.id === id) || null; },

  /** 新建钱包。写盘失败 / 校验不过返回 null（内存已回滚） */
  createWallet(data) {
    const d = data || {};
    const name = typeof d.name === 'string' ? d.name.trim() : '';
    if (!name) return null;
    const type = typeof d.type === 'string' && d.type ? d.type : 'other';
    const provider = typeof d.provider === 'string' && d.provider ? d.provider : 'custom';
    /* Phase4 资金用途分类：默认「其他」。与 type（账户类型）是两个独立维度，不得混用。
       仅接受非空字符串，透传用户选择的分类名；后续分类可扩展，此处不写死枚举。 */
    const purposeCategory = (typeof d.purposeCategory === 'string' && d.purposeCategory.trim())
      ? d.purposeCategory.trim() : '其他';
    const ob = this._normAmt(d.openingBalance !== undefined ? d.openingBalance : 0);
    if (ob === null) return null;
    const now = Date.now();
    const w = {
      id: uid('w-'), name: name, type: type, provider: provider,
      purposeCategory: purposeCategory,
      icon: typeof d.icon === 'string' ? d.icon : '👛',
      color: typeof d.color === 'string' ? d.color : '#2f6df6',
      openingBalance: ob, enabled: d.enabled !== false,
      sortOrder: Number.isFinite(Number(d.sortOrder)) ? Number(d.sortOrder) : this.wallets.length,
      createdAt: now, updatedAt: now,
      flows: []
    };
    this.wallets.push(w);
    if (!this._saveWallets()) { this.wallets.pop(); return null; }
    return w;
  },

  /** 改钱包元数据。id / openingBalance 不能直接改（余额调整走 adjustWallet） */
  updateWallet(id, patch) {
    const i = this.wallets.findIndex(w => w && w.id === id);
    if (i < 0) return null;
    const prev = this.wallets[i];
    const p = patch || {};
    if (p.id !== undefined && p.id !== prev.id) return null;
    if (p.openingBalance !== undefined) return null;   // 调余额必须留痕
    let name = prev.name;
    if (p.name !== undefined) {
      if (typeof p.name !== 'string' || !p.name.trim()) return null;
      name = p.name.trim();
    }
    /* Phase4：用途分类可编辑；不接受空/非字符串，但不写死枚举（后续可扩展分类）。
       注意：改用途绝不触碰 openingBalance / flows，因此不改变余额、不产生虚假流水。 */
    let purposeCategory = prev.purposeCategory;
    if (p.purposeCategory !== undefined) {
      if (typeof p.purposeCategory !== 'string' || !p.purposeCategory.trim()) return null;
      purposeCategory = p.purposeCategory.trim();
    }
    const next = Object.assign({}, prev, p, {
      name: name, id: prev.id, flows: prev.flows,
      purposeCategory: purposeCategory,
      updatedAt: this._nextTs(prev.updatedAt)
    });
    this.wallets[i] = next;
    if (!this._saveWallets()) { this.wallets[i] = prev; return null; }
    return next;
  },

  /** 启用 / 停用。停用不影响余额、历史流水一条不动 */
  setWalletEnabled(id, enabled) {
    const i = this.wallets.findIndex(w => w && w.id === id);
    if (i < 0) return false;
    const prev = this.wallets[i];
    const val = enabled !== false;
    if (prev.enabled === val) return true;               // 幂等
    this.wallets[i] = Object.assign({}, prev, { enabled: val, updatedAt: this._nextTs(prev.updatedAt) });
    if (!this._saveWallets()) { this.wallets[i] = prev; return false; }
    return true;
  },

  /** 删除钱包。仍有绑定流水（records 或 flows）时一律拒绝，只能停用 */
  hasWalletLinks(id) {
    const w = this.wallet(id);
    if (!w) return false;
    if ((w.flows || []).length > 0) return true;
    return this.records.some(r => r && r.walletId === id);
  },

  removeWallet(id) {
    const w = this.wallet(id);
    if (!w) return false;
    if (this.hasWalletLinks(id)) return false;
    const prev = this.wallets;
    this.wallets = this.wallets.filter(x => !x || x.id !== id);
    if (!this._saveWallets()) { this.wallets = prev; return false; }
    return true;
  },

  /** 钱包内部转账：from -amount / to +amount，总资产恒定。
   *  两笔 flow 写在同一 wallets key 里，一次性落盘 —— 不会只扣一侧。
   *  @returns {{transferId, ...}|null} */
  addWalletTransfer(o) {
    o = o || {};
    const from = this.wallet(o.fromWalletId), to = this.wallet(o.toWalletId);
    if (!from || !to || from.id === to.id) return null;
    const amt = this._normAmt(o.amount);
    if (amt === null || amt <= 0) return null;            // 零 / 负 / 非法一律拒
    const d = o.date || ymd(new Date());
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
    const transferId = uid('wt-');
    const now = Date.now();
    const mk = (w, amount) => ({
      id: uid('wf-'), kind: 'transfer', transferId: transferId,
      walletId: w.id, peerId: (amount >= 0 ? from.id : to.id),
      amount: amount, date: d,
      note: typeof o.note === 'string' ? o.note : '', createdAt: now
    });
    /* 单 key（wallets）一次写盘天然原子 —— 不存在「只写一侧」的中间态。
     * 两侧 flow 一起 push；失败则把两侧新增的 flow 精确弹回，内存也干净。 */
    const nFrom = from.flows.length, nTo = to.flows.length;
    from.flows.push(mk(from, -amt));
    to.flows.push(mk(to, amt));
    if (!this._saveWallets()) {
      from.flows.length = nFrom;
      to.flows.length = nTo;
      return null;
    }
    return { transferId: transferId, fromWalletId: from.id, toWalletId: to.id, amount: amt, date: d };
  },

  /** 撤销一笔钱包转账（按 transferId 移除两侧 flow） */
  removeWalletTransfer(transferId) {
    if (!transferId) return false;
    /* 原地改每个钱包对象的 flows 属性（保持对象引用稳定），并记录旧数组用于回滚。 */
    const saved = [];
    this.wallets.forEach(w => {
      if (!w || !Array.isArray(w.flows)) return;
      const next = w.flows.filter(f => f.transferId !== transferId);
      if (next.length !== w.flows.length) { saved.push([w, w.flows]); w.flows = next; }
    });
    if (!saved.length) return false;
    if (!this._saveWallets()) {
      saved.forEach(pair => { pair[0].flows = pair[1]; });
      return false;
    }
    return true;
  },

  /** 余额调整：把余额校准到 target，生成明确的 adjust flow（不改写历史记账）。
   *  delta = target − 当前余额（当前余额 = openingBalance + 联动 + flows）。 */
  adjustWallet(o) {
    o = o || {};
    const w = this.wallet(o.walletId);
    if (!w) return null;
    const target = this._normAmt(o.target);
    if (target === null) return null;
    const d = o.date || ymd(new Date());
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
    /* 现算当前余额（与 wallet2-core.balanceOf 同口径，避免依赖加载顺序） */
    let cur = this._normAmt(w.openingBalance);
    this.records.forEach(r => {
      if (!r || r.walletId !== w.id) return;
      const a = this._normAmt(r.amount);
      if (a === null) return;
      if (r.type === 'expense') cur = this._normAmt(cur - a);
      else if (r.type === 'income') cur = this._normAmt(cur + a);
    });
    (w.flows || []).forEach(f => {
      const a = Number(f && f.amount);
      if (Number.isFinite(a)) cur = this._normAmt(cur + a);
    });
    /* delta 必须是「带符号」的两位小数，不能用只收非负数的 _normAmt */
    const signed = Math.round((target - cur) * 100) / 100;
    const flow = {
      id: uid('wf-'), kind: 'adjust', walletId: w.id,
      amount: signed, target: target, date: d,
      note: typeof o.note === 'string' ? o.note : '', createdAt: Date.now()
    };
    w.flows.push(flow);
    if (!this._saveWallets()) { w.flows.pop(); return null; }
    return flow;
  },

  /* ---------- 口径查询 ----------
     scope: 'total'（总账户） | 'all'（全部项目） | 项目 id
  */

  /** 总账户口径：项目**没有显式关闭** includeInTotal，且该笔未被单独排除。
   *
   * ⚠️ Phase 9 / F2：这里必须用 `!== false` 而不是真值判断。
   *   真值判断会把「字段缺失 / 类型非法」当成「独立项目」排除，
   *   而预算层用的是 `=== false`（不排除），于是同一个项目在
   *   首页显示 0 元、预算却算进去了 —— 两处口径相反。
   *   `!== false` 与预算层完全一致：只有**用户明确设置 false** 才排除。 */
  totalIncludedRecords() {
    const on = new Set(this.projects
      .filter(p => p && p.includeInTotal !== false)
      .map(p => p.id));
    return this.records.filter(r => on.has(r.projectId) && !r.excludeFromTotal);
  },

  /** 按作用域 + 月份取记录 */
  byScope(scope, month) {
    let list;
    if (scope === 'total') list = this.totalIncludedRecords();
    else if (scope === 'all') list = this.records;
    else list = this.records.filter(r => r.projectId === scope);
    return month ? list.filter(r => monthKey(r.date) === month) : list;
  },

  byMonth(month) { return this.records.filter(r => monthKey(r.date) === month); },

  /**
   * 汇总：返回 { expense, income, count, bizCount, flowCount }
   *
   * · expense / income 本来就直接按 type 过滤，新类型不会污染金额。
   * · `count` **保持既有语义不变**（全部流水条数）—— 不悄悄重定义它，
   *   否则现有调用方的行为会在无人察觉的情况下改变。
   * · 新增两个明确字段供需要区分「普通收支」与「资金流水」的界面使用：
   *     - bizCount  普通收支笔数（expense + income）
   *     - flowCount 资金流水笔数（transfer + repay）
   */
  sum(list) {
    const expense = list.filter(r => r.type === 'expense').reduce((s, r) => s + r.amount, 0);
    const income = list.filter(r => r.type === 'income').reduce((s, r) => s + r.amount, 0);
    const bizCount = list.filter(r => r.type === 'expense' || r.type === 'income').length;
    const flowCount = list.filter(r => r.type === 'transfer' || r.type === 'repay').length;
    return { expense, income, count: list.length, bizCount, flowCount };
  },

  /** 单项目在某月的汇总 */
  projectMonthSum(projectId, month) {
    return this.sum(this.byMonth(month).filter(r => r.projectId === projectId));
  },

  /* =========================================================
     项目连续余额（Phase 11 跨月流转 + Phase 12 初始余额）
     ---------------------------------------------------------
     Phase 11：初始余额按系统定义 0 计算，全部流水参与。
     Phase 12：用户可显式设置 `initialBalance` + `initialBalanceDate`。
       · 生效日**当天流水计入**；初始余额代表生效日前的存量；
       · 生效日前的流水仍保留，但不计入余额；
       · 旧项目字段缺失 → unconfirmed，计算口径等同 Phase 11（不自动填 0）。
     不新增 localStorage key，不复制/生成任何结转流水。
     ========================================================= */

  /** 初始余额状态：confirmed / unconfirmed / invalid（只读，不写盘） */
  projectOpeningState(p) {
    if (!p || typeof p !== 'object') return 'invalid';
    const hasB = p.initialBalance !== undefined && p.initialBalance !== null;
    const hasD = p.initialBalanceDate !== undefined && p.initialBalanceDate !== null;
    if (!hasB && !hasD) return 'unconfirmed';
    if (hasB !== hasD) return 'invalid';
    if (typeof p.initialBalance !== 'number' || !Number.isFinite(p.initialBalance)) return 'invalid';
    if (!isYmd(p.initialBalanceDate)) return 'invalid';
    return 'confirmed';
  },

  /** 校验用户输入的初始余额补丁；返回 null 表示合法 */
  validateOpeningPatch(patch) {
    if (!patch || typeof patch !== 'object') return 'bad-patch';
    if (typeof patch.initialBalance !== 'number' || !Number.isFinite(patch.initialBalance)) {
      return 'bad-balance';
    }
    if (!isYmd(patch.initialBalanceDate)) return 'bad-date';
    return null;
  },

  /** 写入初始余额（一步原子写；失败返回 error，不改内存） */
  setProjectOpening(id, patch) {
    const err = this.validateOpeningPatch(patch);
    if (err) return { ok: false, error: err };
    const p = this.project(id);
    if (!p) return { ok: false, error: 'no-project' };
    const r = this.updateProject(id, {
      initialBalance: patch.initialBalance,
      initialBalanceDate: patch.initialBalanceDate
    });
    return r ? { ok: true } : { ok: false, error: 'write-failed' };
  },

  /** 修改初始余额/生效日的影响预览（纯计算，零写入） */
  openingImpact(id, patch) {
    const p = this.project(id);
    if (!p) return null;
    const err = this.validateOpeningPatch(patch);
    if (err) return { error: err };
    const st = this.projectOpeningState(p);
    const oldBase = st === 'confirmed' ? p.initialBalance : 0;
    const oldEff = st === 'confirmed' ? p.initialBalanceDate : '0000-00-00';
    const newBase = patch.initialBalance, newEff = patch.initialBalanceDate;
    const rs = this.records.filter(r => r && r.projectId === id && typeof r.date === 'string');
    const months = new Set(rs.map(r => r.date.slice(0, 7)));
    months.add(monthKey(ymd(new Date())));
    if (oldEff !== '0000-00-00') months.add(oldEff.slice(0, 7));
    months.add(newEff.slice(0, 7));
    const changed = [];
    for (const m of [...months].sort()) {
      const before = this._openingCalcAt(id, m, true, oldBase, oldEff);
      const after = this._openingCalcAt(id, m, true, newBase, newEff);
      if (Math.abs(before.net - after.net) > 1e-9) {
        changed.push({ month: m, before: before.net, after: after.net });
      }
    }
    return {
      months: changed.length,
      changed,
      excluded: rs.filter(r => r.date.slice(0, 10) < newEff).length,
      added: rs.filter(r => r.date.slice(0, 10) >= newEff && r.date.slice(0, 10) < oldEff).length,
      oldEff, newEff
    };
  },

  /** 内部：带显式 base/eff 的累计计算（不读取项目字段，供影响预览复用） */
  _openingCalcAt(projectId, month, endOfMonth, base, eff, includeExcluded = true) {
    const key = String(month || '').slice(0, 7);
    if (!key) return { income: 0, expense: 0, net: 0 };
    const cut = endOfMonth ? key + '-99' : key + '-01';
    /* 基线是否生效按**月末**判断：生效日在月中时，月初基线已经存在，
     * 只是生效日前的流水不计入。不能用 cut（月初）判断，否则会把基线丢掉。 */
    if (eff && eff > key + '-99') return { income: 0, expense: 0, net: 0 };
    let income = 0, expense = 0;
    for (let i = 0; i < this.records.length; i++) {
      const r = this.records[i];
      if (!r || r.projectId !== projectId || typeof r.date !== 'string') continue;
      if (!includeExcluded && r.excludeFromTotal) continue;
      const d = r.date.slice(0, 10);
      if (!d || d < eff) continue;
      if (endOfMonth ? (d > cut) : (d >= cut)) continue;
      const a = Number(r.amount);
      if (!Number.isFinite(a)) continue;
      if (r.type === 'income') income += a;
      else if (r.type === 'expense') expense += a;
    }
    return { income, expense, net: base + income - expense };
  },

  /** 截至某月月初('01' 之前)或月末('99' 之前)的累计收支（含初始余额） */
  projectBalanceAt(projectId, month, endOfMonth) {
    const p = this.project(projectId);
    const st = this.projectOpeningState(p);
    const base = st === 'confirmed' ? p.initialBalance : 0;
    const eff = st === 'confirmed' ? p.initialBalanceDate : '0000-00-00';
    return this._openingCalcAt(projectId, month, endOfMonth, base, eff);
  },

  /** 单项目某月的期初 / 当月收支 / 期末余额（余额连续，流水不复制） */
  projectMonthBalance(projectId, month) {
    const open = this.projectBalanceAt(projectId, month, false);
    const close = this.projectBalanceAt(projectId, month, true);
    const p = this.project(projectId);
    const st = this.projectOpeningState(p);
    return {
      opening: open.net,
      income: close.income - open.income,
      expense: close.expense - open.expense,
      closing: close.net,
      state: st,
      initialBalance: st === 'confirmed' ? p.initialBalance : null,
      initialBalanceDate: st === 'confirmed' ? p.initialBalanceDate : null
    };
  }
};

/** 总账余额基线（Phase 12）：仅已确认且计入总账的项目参与；
 *  未确认旧项目贡献 0 ⇒ 现有总账显示口径不变。
 *  只影响余额，不影响收入/支出统计。
 *  实现为全局纯函数（不属于 Store 的持久化字段/方法），便于 UI 直接调用。 */
function totalOpeningBalance(month, includeAll) {
  let total = 0;
  for (let i = 0; i < Store.projects.length; i++) {
    const p = Store.projects[i];
    if (!p || (!includeAll && p.includeInTotal === false)) continue;
    if (Store.projectOpeningState(p) !== 'confirmed') continue;
    total += Store._openingCalcAt(p.id, month, false, p.initialBalance, p.initialBalanceDate, !!includeAll).net;
  }
  return total;
}

/* 按月末累计总账结余。用分汇总，保证钱包归属明细相加等于显示的结余。 */
function ledgerMonthBalance(month) {
  const cutoff = month + '-31';
  const effectiveDates = new Map();
  let opening = 0;
  for (const project of Store.projects) {
    if (!project || project.includeInTotal === false || effectiveDates.has(project.id)) continue;
    const confirmed = Store.projectOpeningState(project) === 'confirmed';
    const date = confirmed ? project.initialBalanceDate : '';
    effectiveDates.set(project.id, date);
    if (confirmed && date <= cutoff) opening += Math.round(project.initialBalance * 100);
  }

  const walletIds = new Set(Store.wallets.map(wallet => wallet.id));
  const wallets = new Map();
  let unassigned = 0;
  for (const record of Store.records) {
    if (!record || record.excludeFromTotal || !effectiveDates.has(record.projectId)) continue;
    if (record.type !== 'income' && record.type !== 'expense') continue;
    const date = typeof record.date === 'string' ? record.date.slice(0, 10) : '';
    if (!isYmd(date) || date > cutoff || date < effectiveDates.get(record.projectId)) continue;
    const amount = Number(record.amount);
    if (!Number.isFinite(amount)) continue;
    const cents = Math.round(amount * 100) * (record.type === 'expense' ? -1 : 1);
    if (walletIds.has(record.walletId)) {
      wallets.set(record.walletId, (wallets.get(record.walletId) || 0) + cents);
    } else {
      unassigned += cents;
    }
  }
  const assigned = Array.from(wallets.values()).reduce((sum, cents) => sum + cents, 0);
  return { balance: (opening + unassigned + assigned) / 100, opening: opening / 100,
    unassigned: unassigned / 100, wallets: Array.from(wallets, ([id, cents]) => [id, cents / 100]) };
}
