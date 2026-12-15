/* =========================================================
   backup.js —— 数据导入 / 导出（纯数据层，零 DOM）
   ------------------------------------------------------------
   严格约束（与 budget.js / analytics.js 同级）：
     · 只做序列化、校验、提交。不碰 DOM，不弹窗，不下载文件。
     · **绝不设计第二套账本 schema** —— 字段完全照抄 Store / Budget /
       Theme 现有的真实结构。改了这里就等于改了数据契约。
     · 不缓存任何东西。每次现读现写。

   铁律：**validate → 全部通过 → 一次性提交**
   绝不允许「解析一点写一点」—— 中途失败会留下半套数据，比不导入更糟。
   所以 validate() 是纯函数（只读不写），import() 先validate 全过再动手。

   localStorage key 归属（与各模块的 KEY 常量一一对应）：
     records / projects  →  Store
     budgets             →  Budget
     theme/theme_img     →  Theme
     lang                →  I18N
     savings             →  Savings（Phase 6-H 纳入；key 早已存在，非新增）
   本模块**不新增任何 key**。
   ========================================================= */

/* ---------- 常量 ---------- */
const BACKUP_FORMAT = 'ledger-v2-backup';
const BACKUP_VERSION = 1;

/**
 * 取 Savings 模块（存在才用）。
 *
 * ⚠️ 必须守卫：部分沙箱（如 backup.test.js）只加载
 *    store / budget / theme / backup，没有 savings.js。
 *    直接引用 `Savings` 会抛 ReferenceError，把既有 159 条断言全带崩。
 */
function bkSavings() {
  return (typeof Savings !== 'undefined' && Savings
    && typeof Savings.init === 'function') ? Savings : null;
}

/** 单笔流水的合法 type。
 *  `transfer` / `repay` 是「我的钱包」新增的资金流水：
 *   · transfer = 资产账户互转（不计收支）
 *   · repay    = 偿还负债（不计收支）
 *  不扩这里，含转账 / 还款的备份会被自己的校验拒掉。 */
const BK_TYPES = ['expense', 'income', 'transfer', 'repay'];
/** 三个预算周期 */
const BK_PERIODS = ['week', 'month', 'year'];
/**
 * budgets 对象里**除周期外的合法顶层字段**。
 *
 * ⚠️ 踩过的真缺陷：Budget.get() 返回的结构是
 *   { week:{...}, month:{...}, year:{...}, updatedAt: 1791384388549 }
 * `updatedAt` 是 Budget 自己维护的时间戳，不是某个「周期」。
 * 校验时若只允许 BK_PERIODS，会把 updatedAt 判成「非法周期」，
 * 导致**每一份真实备份都无法导入**。
 */
const BK_BUDGET_META_KEYS = ['updatedAt'];
/** 导入允许的记录条数上限（防超大文件把内存打爆） */
const BK_MAX_RECORDS = 50000;
/** 标识字段的最大长度（Phase 9-B / A1）。
 *  `savings.js` 读盘时对 计划 id / 存入 id / projectId 都做 slice(0, 40)，
 *  超过 40 的 ID 恢复后会被**改写**。改写本身不算丢数据，但两条超长 ID
 *  如果前 40 位相同，截断后就撞成同一个 id —— 此后 update / remove 只会
 *  命中第一条，另一条永远改不到，而且用户完全看不出来。
 *  所以校验必须在截断**之前**用原始长度判断，超长直接拒绝。 */
const BK_MAX_ID = 40;
/** 计划名称上限，与 `savings.js` 的 `svSanitizePlan` 保持一致。
 *  读盘清洗会把超长名称截到 24 字（历史兼容，不能拒绝旧备份），
 *  但预览必须**提前告知**用户「恢复后名字会变短」（Phase 10 / P3-1）。 */
const BK_NAME_MAX = 24;
/* ---------- 小工具 ---------- */

/** 把错误码翻成用户能懂的话。data 层不碰 i18n，这里只给 key。 */
function bkErr(code, detail) {
  return { ok: false, error: code, detail: detail === undefined ? null : detail };
}

/** 数字安全化：非法值返回 null（区别于 0 —— 0 是合法金额） */
function bkNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/* =========================================================
   一、导出
   ========================================================= */

/**
 * 生成一份完整备份。
 *
 * 只导出**用户数据**，不导出运行时状态：
 *   · 不导 App 对象、当前页、筛选条件、编辑中的草稿
 *   · 不导 DOM 状态、图表实例、主题的 _imgCache
 *   · 不导语言偏好 —— 它是设备设置不是数据（但会记在 meta 里供参考）
 *
 * @returns {object} 可直接 JSON.stringify 的备份对象
 */
  function bkExport() {
    const SV = bkSavings();
    const meta = {
      exportedAt: new Date().toISOString(),
      app: 'ledger',
      lang: (typeof I18N !== 'undefined' && typeof I18N.get === 'function')
        ? I18N.get() : null,
      counts: {
        records: Store.records.length,
        projects: Store.projects.length,
        accounts: Store.accounts.length,
        wallets: Store.wallets.length,
        savings: SV ? SV.plans.length : 0
      }
    };

    const out = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      meta,
      records: JSON.parse(JSON.stringify(Store.records)),
      projects: JSON.parse(JSON.stringify(Store.projects)),
      /* 「我的钱包」账户实体。**可选字段** —— 旧版 App 的 bkValidate 不
       * 检查未知顶层字段，所以旧版导入新备份时会忽略它，不会因此失败；
       * 反过来新版导入旧备份时这里缺失，按空数组处理（见 bkValidate）。 */
      accounts: JSON.parse(JSON.stringify(Store.accounts)),
      /* Wallet 2.0 —— 独立真实资产钱包。可选字段：旧版备份无此字段，
       * 新版导入按空数组兜底；旧版 App 导入新备份会忽略未知字段。 */
      wallets: JSON.parse(JSON.stringify(Store.wallets)),
      /* 存钱计划（Phase 6-H）。可选字段，规则与 accounts / wallets 一致：
       *   · 旧备份没有 savings → 恢复时不动目标端的存钱计划
       *   · 旧版 App 导入新备份 → 忽略这个未知顶层字段，不会失败
       * 计划里的 projectId 是「关联」而非「资金」，导出不产生任何交易。 */
      savings: SV ? JSON.parse(JSON.stringify(SV.plans)) : [],
      budgets: Budget.get(),                       // 已是深拷贝
      theme: Theme.get()
    };

  /* 背景图单独放 —— 它可能很大，混在配置里会让配置本身难读。
   * Phase 9 / F7：**始终写这个字段**，没有图时写 null。
   *   为什么不能省略：省略会让「没有自定义背景」和「旧版备份没这个字段」
   *   在恢复时无法区分。现在语义明确：
   *     · themeImage = { … }  → 恢复该背景
   *     · themeImage = null   → 明确要求清除背景
   *     · 字段不存在（旧备份）→ 保留目标设备现有背景
   */
  const img = bkReadImg();
  out.themeImage = img || null;

  return out;
}

/** 读原始背景图记录（不解码 dataUrl，只是把存的内容取出来） */
function bkReadImg() {
  try {
    const raw = localStorage.getItem(Theme.KEY_IMG);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || typeof v.dataUrl !== 'string') return null;
    return { id: v.id || 'bg', mime: v.mime || 'image/jpeg',
             w: v.w || 0, h: v.h || 0, dataUrl: v.dataUrl };
  } catch (e) { return null; }
}

/** 备份文件名：ledger-backup-2026-10-07.json */
function bkFileName(date) {
  const d = date || new Date();
  const p = n => (n < 10 ? '0' : '') + n;
  return 'ledger-backup-' + d.getFullYear() + '-' + p(d.getMonth() + 1)
       + '-' + p(d.getDate()) + '.json';
}

/* =========================================================
   二、校验（纯函数，绝不写任何东西）
   ========================================================= */

/**
 * 校验一条流水。返回 null 表示合法，否则返回错误描述。
 *
 * ⚠️ 只校验**结构**，不校验业务规则（比如金额是否够用）——
 * 那是 Store 的事。这里只保证「导入后 App 不会崩」。
 */
function bkCheckRecord(r, i) {
  const at = 'records[' + i + ']';
  if (!r || typeof r !== 'object' || Array.isArray(r)) return at + ' 不是对象';
  if (typeof r.id !== 'string' || !r.id) return at + '.id 缺失';
  if (BK_TYPES.indexOf(r.type) < 0) return at + '.type 非法: ' + r.type;
  const amt = bkNum(r.amount);
  if (amt === null) return at + '.amount 不是数字';
  if (typeof r.date !== 'string' || !bkValidYmd(r.date)) {
    return at + '.date 不是真实存在的日期（应为 YYYY-MM-DD）: ' + r.date;
  }
  if (r.catId !== undefined && typeof r.catId !== 'string') return at + '.catId 类型错';
  if (r.note !== undefined && r.note !== null && typeof r.note !== 'string') {
    return at + '.note 类型错';
  }
  if (r.projectId !== undefined && typeof r.projectId !== 'string') {
    return at + '.projectId 类型错';
  }
  if (r.excludeFromTotal !== undefined && typeof r.excludeFromTotal !== 'boolean') {
    return at + '.excludeFromTotal 类型错';
  }
  /* 钱包账户引用字段：只能是「缺省（未关联）」或非空字符串。
   * 数字 / 空串 / null 之外的脏值在这里就拦掉，别带进导入。 */
  const ACC_FIELDS = ['accountId', 'fromAccountId', 'toAccountId'];
  for (let k = 0; k < ACC_FIELDS.length; k++) {
    const f = ACC_FIELDS[k], v = r[f];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !v) return at + '.' + f + ' 类型错';
  }
  return null;
}

function bkCheckProject(p, i) {
  const at = 'projects[' + i + ']';
  if (!p || typeof p !== 'object' || Array.isArray(p)) return at + ' 不是对象';
  if (typeof p.id !== 'string' || !p.id) return at + '.id 缺失';
  /* 项目 id 本身不会被 Store 截断，但计划里的 projectId 会被截成 40 位，
   * 超长项目 id 永远无法被计划正确关联（A1）。应用自产 id 约 20 位，
   * 这条只拦手改或第三方生成的备份。 */
  if (p.id.length > BK_MAX_ID) {
    return at + '.id 超长（' + p.id.length + ' > ' + BK_MAX_ID
      + '），计划里的 projectId 会被截断而无法关联到本项目';
  }
  if (typeof p.name !== 'string') return at + '.name 类型错';
  if (p.includeInTotal !== undefined && typeof p.includeInTotal !== 'boolean') {
    return at + '.includeInTotal 类型错';
  }
  /* Phase 12：初始余额字段（可选）。
   * 旧备份两个字段都没有 → 通过（恢复后为 unconfirmed，不自动填 0）；
   * 只出现一个、类型非法、日期非法 → 拒绝，避免静默误读。 */
  const hasB = p.initialBalance !== undefined && p.initialBalance !== null;
  const hasD = p.initialBalanceDate !== undefined && p.initialBalanceDate !== null;
  if (hasB !== hasD) {
    return at + '.initialBalance 与 initialBalanceDate 不完整（需同时存在或同时缺失）';
  }
  if (hasB) {
    if (typeof p.initialBalance !== 'number' || !Number.isFinite(p.initialBalance)) {
      return at + '.initialBalance 必须是有限数字';
    }
    if (!bkValidYmd(p.initialBalanceDate)) return at + '.initialBalanceDate 日期非法';
  }
  return null;
}

/**
 * 校验一个钱包账户。返回 null 表示合法。
 *
 * 与 bkCheckRecord / bkCheckProject 同级别：**只查结构**，
 * 业务规则（余额是否为负之类）不在这里管。
 */
function bkCheckAccount(a, i) {
  const at = 'accounts[' + i + ']';
  if (!a || typeof a !== 'object' || Array.isArray(a)) return at + ' 不是对象';
  if (typeof a.id !== 'string' || !a.id) return at + '.id 缺失';
  if (typeof a.name !== 'string') return at + '.name 类型错';
  // kind 只有两种；这是资产 / 负债语义的分界，错一个方向净资产就全错
  if (a.kind !== 'asset' && a.kind !== 'debt') return at + '.kind 非法: ' + a.kind;
  if (a.provider !== undefined && typeof a.provider !== 'string') return at + '.provider 类型错';
  const ob = bkNum(a.openingBalance);
  if (ob === null) return at + '.openingBalance 不是数字';
  if (ob < 0) return at + '.openingBalance 不能为负';
  if (a.archived !== undefined && typeof a.archived !== 'boolean') return at + '.archived 类型错';
  if (a.createdAt !== undefined && bkNum(a.createdAt) === null) return at + '.createdAt 不是数字';
  if (a.updatedAt !== undefined && bkNum(a.updatedAt) === null) return at + '.updatedAt 不是数字';
  return null;
}

/**
 * 校验一个 Wallet 2.0 钱包（含其 flows）。返回 null 表示合法。
 * 只查结构；余额是派生值，不在这里重算。
 */
function bkCheckWallet(w, i) {
  const at = 'wallets[' + i + ']';
  if (!w || typeof w !== 'object' || Array.isArray(w)) return at + ' 不是对象';
  if (typeof w.id !== 'string' || !w.id) return at + '.id 缺失';
  if (typeof w.name !== 'string') return at + '.name 类型错';
  if (typeof w.type !== 'string') return at + '.type 类型错';
  if (w.provider !== undefined && typeof w.provider !== 'string') return at + '.provider 类型错';
  if (w.enabled !== undefined && typeof w.enabled !== 'boolean') return at + '.enabled 类型错';
  const ob = bkNum(w.openingBalance);
  if (ob === null || ob < 0) return at + '.openingBalance 非法';
  if (w.flows !== undefined && !Array.isArray(w.flows)) return at + '.flows 类型错';
  if (Array.isArray(w.flows)) {
    for (let j = 0; j < w.flows.length; j++) {
      const f = w.flows[j], fat = at + '.flows[' + j + ']';
      if (!f || typeof f !== 'object' || Array.isArray(f)) return fat + ' 不是对象';
      if (typeof f.id !== 'string' || !f.id) return fat + '.id 缺失';
      if (f.kind !== 'transfer' && f.kind !== 'adjust') return fat + '.kind 非法: ' + f.kind;
      if (bkNum(f.amount) === null) return fat + '.amount 非法';
      if (f.date !== undefined && (typeof f.date !== 'string' || !bkValidYmd(f.date))) {
        return fat + '.date 非法';
      }
    }
  }
  return null;
}

/**
 * 校验一个存钱计划（含其 deposits）。返回 null 表示合法。
 *
 * ⚠️ 这里的规则是 **Savings 自身清洗逻辑的结构镜像**：
 *    - method 必须在 SV_METHODS 白名单里（不硬编码第二份存钱法清单）
 *    - 金额沿用 svValidAmount 的口径：必须是有限正数，**不接受字符串**
 *    - flex 必须有 target；fixed 必须有 perAmount + 1..999 的 times + week/month
 *    - d12 / d36 必须有 perAmount；d365 / w52 / w52r 的参数可缺省（读盘会兜底）
 *
 * 为什么不直接调 svSanitizePlan 做校验：清洗函数对非法项是**静默丢弃**，
 * 用它做备份校验会把「文件损坏」变成「少了几条计划」而用户毫不知情。
 * 备份校验的职责是**明确拒绝**，不是悄悄修复。
 */
function bkCheckPlan(p, i) {
  const at = 'savings[' + i + ']';
  if (!p || typeof p !== 'object' || Array.isArray(p)) return at + ' 不是对象';
  if (typeof p.id !== 'string' || !p.id) return at + '.id 缺失';
  /* 长度必须在截断前判断（A1）：svSanitizePlan 会 slice(0, 40)，
   * 先比长度才能发现「两条不同 id 截断后变成同一条」。 */
  if (p.id.length > BK_MAX_ID) {
    return at + '.id 超长（' + p.id.length + ' > ' + BK_MAX_ID
      + '），恢复时会被截断，可能与其他计划撞 id';
  }

  const methods = (typeof SV_METHODS !== 'undefined' && SV_METHODS) ? SV_METHODS : null;
  if (!methods) return at + ' 环境缺少 SV_METHODS，无法校验';
  if (!methods[p.method]) return at + '.method 非法: ' + p.method;
  if (!bkValidYmd(p.startDate)) return at + '.startDate 非法: ' + p.startDate;
  if (p.name !== undefined && p.name !== null && typeof p.name !== 'string') {
    return at + '.name 类型错';
  }
  /* projectId：缺省 / null / 空串 = 未关联；非空必须是字符串 */
  if (p.projectId !== undefined && p.projectId !== null && p.projectId !== '') {
    if (typeof p.projectId !== 'string') return at + '.projectId 类型错';
    /* 超长会被截断成另一个 id → 恢复后指向不存在（或错误）的项目，
     * 属于「静默错误关联」，必须在写入前拒绝（A1）。 */
    if (p.projectId.length > BK_MAX_ID) {
      return at + '.projectId 超长（' + p.projectId.length + ' > ' + BK_MAX_ID
        + '），恢复时会被截断，导致关联到错误或不存在的项目';
    }
  }

  const amt = v => (typeof v === 'number' && Number.isFinite(v) && v > 0);
  if (p.method === 'flex') {
    if (!amt(p.target)) return at + '.target 非法（flex 必须为正数）';
  } else if (p.method === 'fixed') {
    if (!amt(p.perAmount)) return at + '.perAmount 非法';
    if (!Number.isInteger(p.times) || p.times < 1 || p.times > 999) return at + '.times 非法';
    if (p.period !== 'week' && p.period !== 'month') return at + '.period 非法';
  } else if (p.method === 'd12' || p.method === 'd36') {
    if (!amt(p.perAmount)) return at + '.perAmount 非法';
  }

  const deps = p.deposits;
  if (deps !== undefined && deps !== null) {
    if (!Array.isArray(deps)) return at + '.deposits 类型错';
    const seenDep = new Set();
    for (let j = 0; j < deps.length; j++) {
      const d = deps[j], dat = at + '.deposits[' + j + ']';
      if (!d || typeof d !== 'object' || Array.isArray(d)) return dat + ' 不是对象';
      if (typeof d.id !== 'string' || !d.id) return dat + '.id 缺失';
      /* 存入 id 同样会被 slice(0, 40)；截断后撞号会让两笔存入变成同一个 id，
       * 删一笔等于删两笔（A1）。 */
      if (d.id.length > BK_MAX_ID) {
        return dat + '.id 超长（' + d.id.length + ' > ' + BK_MAX_ID
          + '），恢复时会被截断，可能与其他存入撞 id';
      }
      if (seenDep.has(d.id)) return dat + '.id 重复: ' + d.id;
      seenDep.add(d.id);
      if (!bkValidYmd(d.date)) return dat + '.date 非法: ' + d.date;
      if (!amt(d.amount)) return dat + '.amount 非法';
      if (d.seq !== undefined && d.seq !== null && !Number.isInteger(d.seq)) {
        return dat + '.seq 类型错';
      }
    }
  }

  /* ---- 与读盘清洗契约对齐（Phase 9 / F1）----
   * 教训：校验器和清洗器如果是两套规则，就会出现「校验通过、恢复后金额变了」。
   * 这里直接调用产品自己的 svSanitizePlan 做反向验证：
   *   · 计划被清洗掉        → 拒绝
   *   · 存入记录条数变少    → 有期号重复或超出排期，拒绝
   *   · 资金相关字段被改写  → 拒绝（合法缺失的字段不做比较，交给清洗器补默认）
   * 这样规则只有一份，将来 svSanitizePlan 改了这里自动跟随。
   */
  if (typeof svSanitizePlan === 'function') {
    let cleaned = null;
    try { cleaned = svSanitizePlan(JSON.parse(JSON.stringify(p))); }
    catch (e) { cleaned = null; }
    if (!cleaned) return at + ' 无法被读盘清洗接受';

    const rawDeps = Array.isArray(p.deposits) ? p.deposits : [];
    if (cleaned.deposits.length !== rawDeps.length) {
      return at + '.deposits 有 ' + (rawDeps.length - cleaned.deposits.length)
        + ' 笔会被丢弃（期号重复或超出排期）';
    }
    /* 只比较「资金相关」字段。合法缺失（undefined/null）由清洗器补默认，
     * 不算改写 —— 旧备份本来就没有这些字段。 */
    const MONEY_FIELDS = ['target', 'perAmount', 'times', 'base', 'step', 'dir'];
    for (let k = 0; k < MONEY_FIELDS.length; k++) {
      const f = MONEY_FIELDS[k];
      if (p[f] === undefined || p[f] === null) continue;
      if (JSON.stringify(cleaned[f]) !== JSON.stringify(p[f])) {
        return at + '.' + f + ' 会被改写: ' + JSON.stringify(p[f])
          + ' → ' + JSON.stringify(cleaned[f]);
      }
    }
    /* 标识字段也要比对（A1）：长度已在上面拦过，这里再比一次是为了
     * 「将来清洗器换了截断规则（比如 32 位）时自动跟上」，
     * 而不是等撞号事故发生才发现校验没覆盖。 */
    if (cleaned.id !== p.id) {
      return at + '.id 会被改写: ' + p.id + ' → ' + cleaned.id;
    }
    const rawPrj = (typeof p.projectId === 'string' && p.projectId) ? p.projectId : null;
    if (cleaned.projectId !== rawPrj) {
      return at + '.projectId 会被改写: ' + String(rawPrj)
        + ' → ' + String(cleaned.projectId);
    }
    for (let j = 0; j < rawDeps.length; j++) {
      const cd = cleaned.deposits[j];
      if (!cd || cd.id !== rawDeps[j].id) {
        return at + '.deposits[' + j + '].id 会被改写: ' + rawDeps[j].id
          + ' → ' + (cd ? cd.id : '(丢失)');
      }
    }
  }
  return null;
}

/** 'YYYY-MM-DD' 是否是**真实存在的日历日**。
 *
 * ⚠️ 只用正则 `/^\d{4}-\d{2}-\d{2}$/` 会被 `2026-13-45` 骗过去 ——
 *    而 `parseYmd('2026-13-45')` 会被 JS 的 Date 自动进位成 `2027-02-14`，
 *    **用户的记账日期被静默改写**。日期是排序、统计、趋势的唯一依据，
 *    这种篡改必须在校验层就拦住。
 *
 * 判据用「往返一致」而不是逐项范围检查，这样闰年规则
 * （百年不闰、四百年再闰）自动正确：2024-02-29 ✓ / 2025-02-29 ✗ / 2100-02-29 ✗ / 2000-02-29 ✓
 */
function bkValidYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = parseYmd(s);
  if (isNaN(d.getTime())) return false;
  return ymd(d) === s;               // 往返一致 = 真实存在的日历日
}

/**
 * 校验整份备份。
 *
 * **纯函数：不读也不写任何状态。** 全部检查通过才返回 ok。
 * 调用方拿到 ok:false 时必须**什么都不做**。
 *
 * @returns {{ok:boolean, error?:string, detail?:*, summary?:object}}
 */
function bkValidate(raw) {
  // ---- ① JSON.parse ----
  let doc = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return bkErr('empty', null);
    try { doc = JSON.parse(raw); }
    catch (e) { return bkErr('bad-json', e.message); }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return bkErr('not-object', null);
  }

  // ---- ② format / version ----
  if (doc.format !== BACKUP_FORMAT) {
    return bkErr('bad-format', doc.format);
  }
  const v = bkNum(doc.version);
  if (v === null) return bkErr('bad-version', doc.version);
  if (v > BACKUP_VERSION) {
    // 未来版本的备份：不能盲目导入，否则字段含义可能已变
    return bkErr('future-version', v);
  }
  if (v < 1) return bkErr('bad-version', v);

  // ---- ③ 三个数组 + 可选 accounts ----
  if (!Array.isArray(doc.records)) return bkErr('bad-records', typeof doc.records);
  if (!Array.isArray(doc.projects)) return bkErr('bad-projects', typeof doc.projects);
  if (doc.records.length > BK_MAX_RECORDS) {
    return bkErr('too-many-records', doc.records.length);
  }
  /* accounts 是**可选**字段：旧版备份没有它，按空数组处理。
   * 既不报错也不凭空造账户 —— 旧流水该是「未关联」就继续未关联。 */
  const accs = (doc.accounts === undefined || doc.accounts === null) ? [] : doc.accounts;
  if (!Array.isArray(accs)) return bkErr('bad-accounts', typeof doc.accounts);
  /* Wallet 2.0 可选字段：旧版备份没有 → 空数组，不报错、不造钱包 */
  const wals = (doc.wallets === undefined || doc.wallets === null) ? [] : doc.wallets;
  if (!Array.isArray(wals)) return bkErr('bad-wallets', typeof doc.wallets);
  /* 存钱计划（Phase 6-H）可选字段：旧版备份没有 → 空数组，不报错、不造计划 */
  const savs = (doc.savings === undefined || doc.savings === null) ? [] : doc.savings;
  if (!Array.isArray(savs)) return bkErr('bad-savings', typeof doc.savings);

  // ---- ④ 逐条校验 ----
  // ⚠️ 同时查 **id 重复**：`Store.get(id)` 返回第一条匹配，
  //    两条同 id 时另一条**永远编辑不到**（点了没反应 / 改错那条）。
  //    这是数据完整性问题，必须在导入前拦住。
  const seenId = new Set();
  for (let i = 0; i < doc.records.length; i++) {
    const e = bkCheckRecord(doc.records[i], i);
    if (e) return bkErr('bad-record', e);
    const id = doc.records[i].id;
    if (seenId.has(id)) return bkErr('dup-record-id', 'records[' + i + '].id 重复: ' + id);
    seenId.add(id);
  }
  /* 项目：结构 + **id 唯一性**（Phase 9 / F3）。
   * 同 id 两条项目的后果比记录更严重：Store.project() 只命中第一条，
   * 而 removeProject() 会把两条一起删掉 —— 等于静默丢一个项目。
   * 这里与 records / accounts / wallets / savings 保持同一口径。 */
  const prjIds = new Set();
  for (let i = 0; i < doc.projects.length; i++) {
    const e = bkCheckProject(doc.projects[i], i);
    if (e) return bkErr('bad-project', e);
    const pid = doc.projects[i].id;
    if (prjIds.has(pid)) {
      return bkErr('dup-project-id', 'projects[' + i + '].id 重复: ' + pid);
    }
    prjIds.add(pid);
  }
  // 账户：结构 + id 唯一性（同 records 的理由）
  const accIds = new Set();
  for (let i = 0; i < accs.length; i++) {
    const e = bkCheckAccount(accs[i], i);
    if (e) return bkErr('bad-account', e);
    if (accIds.has(accs[i].id)) {
      return bkErr('dup-account-id', 'accounts[' + i + '].id 重复: ' + accs[i].id);
    }
    accIds.add(accs[i].id);
  }
  // 钱包：结构 + id 唯一性
  const walIds = new Set();
  for (let i = 0; i < wals.length; i++) {
    const e = bkCheckWallet(wals[i], i);
    if (e) return bkErr('bad-wallet', e);
    if (walIds.has(wals[i].id)) {
      return bkErr('dup-wallet-id', 'wallets[' + i + '].id 重复: ' + wals[i].id);
    }
    walIds.add(wals[i].id);
  }
  // 存钱计划：结构 + id 唯一性（同 id 时另一条永远编辑不到）
  const savIds = new Set();
  for (let i = 0; i < savs.length; i++) {
    const e = bkCheckPlan(savs[i], i);
    if (e) return bkErr('bad-plan', e);
    if (savIds.has(savs[i].id)) {
      return bkErr('dup-plan-id', 'savings[' + i + '].id 重复: ' + savs[i].id);
    }
    savIds.add(savs[i].id);
  }

  // ---- ⑤ 交叉引用：projectId 必须指向存在的项目 ----
  // 允许指向 'daily'（Store._sanitize 会兜底补齐），但不能指向不存在的 id
  const ids = new Set(doc.projects.map(p => p.id));
  ids.add('daily');
  for (let i = 0; i < doc.records.length; i++) {
    const pid = doc.records[i].projectId;
    if (pid && !ids.has(pid)) {
      return bkErr('dangling-project', 'records[' + i + '].projectId=' + pid);
    }
  }
  /* 存钱计划的 projectId 同理：悬空引用会让「关联项目」永远显示不出来，
   * 项目页也统计不到这条计划 —— 与 records 同等对待，写入前拦下。 */
  for (let i = 0; i < savs.length; i++) {
    const pid = savs[i].projectId;
    if (pid && !ids.has(pid)) {
      return bkErr('dangling-project', 'savings[' + i + '].projectId=' + pid);
    }
  }

  // ---- ⑤b 钱包交叉引用：账户字段必须指向存在的账户 ----
  // 悬空引用会让余额「算到一个不存在的账户上」， silently 丢钱，
  // 所以跟 dangling-project 一样在写入前拦住。
  const ACC_FIELDS = ['accountId', 'fromAccountId', 'toAccountId'];
  for (let i = 0; i < doc.records.length; i++) {
    const r = doc.records[i];
    for (let k = 0; k < ACC_FIELDS.length; k++) {
      const f = ACC_FIELDS[k], val = r[f];
      if (val === undefined || val === null || val === '') continue;
      if (!accIds.has(val)) {
        return bkErr('dangling-account', 'records[' + i + '].' + f + '=' + val);
      }
    }
  }

  // ---- ⑤b-2 Wallet 2.0：walletId 必须指向存在的钱包 ----
  for (let i = 0; i < doc.records.length; i++) {
    const v = doc.records[i].walletId;
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string') return bkErr('bad-wallet-ref', 'records[' + i + '].walletId 类型错');
    if (!walIds.has(v)) return bkErr('dangling-wallet', 'records[' + i + '].walletId=' + v);
  }
  // flow 的 peerId 也尽量校验（悬空 peer 只影响展示，不丢钱，仍拦下保持干净）
  for (let i = 0; i < wals.length; i++) {
    const fl = wals[i].flows || [];
    for (let j = 0; j < fl.length; j++) {
      const peer = fl[j].peerId;
      if (peer && !walIds.has(peer)) return bkErr('dangling-wallet', 'wallets[' + i + '].flows[' + j + '].peerId=' + peer);
    }
  }

  // ---- ⑤c 资金交易的方向与账户类型 ----
  // transfer 只允许 资产→资产；repay 只允许 资产→负债。
  // 方向错了净资产就会算反，必须在导入前拦下来。
  const accById = new Map();
  for (let i = 0; i < accs.length; i++) accById.set(accs[i].id, accs[i]);
  for (let i = 0; i < doc.records.length; i++) {
    const r = doc.records[i];
    if (r.type !== 'transfer' && r.type !== 'repay') continue;
    if (!r.fromAccountId || !r.toAccountId) {
      return bkErr('bad-fund', 'records[' + i + '] 缺少 from/to 账户');
    }
    if (r.fromAccountId === r.toAccountId) {
      return bkErr('bad-fund', 'records[' + i + '] 转出与转入是同一账户');
    }
    const fa = accById.get(r.fromAccountId), ta = accById.get(r.toAccountId);
    if (!fa || !ta) {
      return bkErr('dangling-account', 'records[' + i + '] 资金账户不存在');
    }
    if (r.type === 'transfer' && (fa.kind !== 'asset' || ta.kind !== 'asset')) {
      return bkErr('bad-fund', 'records[' + i + '] 互转只允许资产账户之间');
    }
    if (r.type === 'repay' && (fa.kind !== 'asset' || ta.kind !== 'debt')) {
      return bkErr('bad-fund', 'records[' + i + '] 还款只允许 资产→负债');
    }
  }

  // ---- ⑥ budgets ----
  const bud = doc.budgets;
  if (bud !== undefined && bud !== null) {
    if (typeof bud !== 'object' || Array.isArray(bud)) {
      return bkErr('bad-budgets', typeof bud);
    }
    for (const k of Object.keys(bud)) {
      // updatedAt 这类元字段直接跳过（见 BK_BUDGET_META_KEYS 的注释）
      if (BK_BUDGET_META_KEYS.indexOf(k) >= 0) {
        if (k === 'updatedAt' && bkNum(bud[k]) === null) {
          return bkErr('bad-budget-meta', 'updatedAt=' + bud[k]);
        }
        continue;
      }
      if (BK_PERIODS.indexOf(k) < 0) return bkErr('bad-budget-period', k);
      const slot = bud[k];
      if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
        return bkErr('bad-budget-slot', k);
      }
      if (slot.total !== null && slot.total !== undefined) {
        const tv = bkNum(slot.total);
        if (tv === null) return bkErr('bad-budget-total', k + '.total');
      }
      if (slot.cats !== undefined && slot.cats !== null
          && (typeof slot.cats !== 'object' || Array.isArray(slot.cats))) {
        return bkErr('bad-budget-cats', k + '.cats');
      }
    }
  }

  // ---- ⑦ theme ----
  const th = doc.theme;
  if (th !== undefined && th !== null) {
    if (typeof th !== 'object' || Array.isArray(th)) {
      return bkErr('bad-theme', typeof th);
    }
    if (th.preset !== undefined && typeof th.preset !== 'string') {
      return bkErr('bad-theme-preset', th.preset);
    }
    // ⚠️ 还要查 preset **在不在白名单里**。
    //    `Theme.patch` 对未知 preset 会静默降级成 default ——
    //    也就是说导入一份含非法 preset 的备份，会**把用户主题悄悄重置**，
    //    而界面上看不出任何异常。必须在写入前拦下来并报错。
    //    白名单从 `Theme.presetList()` 读，**不在这里硬编码第二份**，
    //    否则主题预设一改这里就不同步了。
    if (typeof th.preset === 'string' && typeof Theme !== 'undefined'
        && typeof Theme.presetList === 'function') {
      const IDS = Theme.presetList().map(p => p.id);
      if (IDS.indexOf(th.preset) < 0) return bkErr('bad-theme-preset', th.preset);
    }
    if (th.mode !== undefined && ['light', 'dark', 'auto'].indexOf(th.mode) < 0) {
      return bkErr('bad-theme-mode', th.mode);
    }
    // 数值字段必须是有限数（Infinity / NaN 序列化后会变成 null）
    // ⚠️ 这里必须用 for 循环而不是 forEach ——
    // forEach 回调里的 `return` 只跳出回调，**外层函数继续往下执行**，
    // 于是校验被静默跳过（踩过：theme.blur='thick' 没被拒，导入成功）。
    for (const k of ['blur', 'overlay', 'glassOpacity', 'glassStrength']) {
      if (th[k] === undefined || th[k] === null) continue;
      if (bkNum(th[k]) === null) return bkErr('bad-theme-num', k + '=' + th[k]);
    }
  }

  // ---- ⑧ themeImage ----
  if (doc.themeImage !== undefined && doc.themeImage !== null) {
    const im = doc.themeImage;
    if (typeof im !== 'object' || Array.isArray(im)) return bkErr('bad-theme-image', typeof im);
    if (typeof im.dataUrl !== 'string' || !/^data:image\//i.test(im.dataUrl)) {
      return bkErr('bad-theme-image', 'dataUrl 非法');
    }
  }

  // ---- 全部通过 ----
  return {
    ok: true,
    doc,
    summary: bkPreview(doc)
  };
}

/**
 * 从一份**备份文件对象**里抽出预览所需的六项字段。
 *
 * ⚠️ 纯函数，而且只读**传入的对象**：
 *   如果这里去读 localStorage，用户看到的就会是「当前状态」而不是
 *   「文件里的状态」—— 预览就成了误导（真实踩过的设计陷阱方向）。
 *   所以只认传进来的 doc，一个字节都不从当前环境取。
 *
 * ⚠️ 不做任何格式化：日期原样透传，由 UI 层按当前语言渲染。
 *   数据层一旦用 toLocaleString，Node 单测就再也断言不了原值。
 *
 * ⚠️ 任何缺失字段都**安全降级为 0 / null / false**，
 *   绝不拿当前值去补 —— 那等于凭空造出「文件里有这条数据」的假象。
 *
 * @param {object} doc bkValidate 已通过（或至少是对象）的备份
 * @returns {{format,version,exportedAt,records,projects,budgets,hasImage}}
 */
function bkPreview(doc) {
  const d = (doc && typeof doc === 'object' && !Array.isArray(doc)) ? doc : {};
  const meta = (d.meta && typeof d.meta === 'object') ? d.meta : {};
  const bud = (d.budgets && typeof d.budgets === 'object' && !Array.isArray(d.budgets))
    ? d.budgets : {};

  return {
    format: typeof d.format === 'string' ? d.format : '',
    version: bkNum(d.version) === null ? 0 : bkNum(d.version),
    // 原样透传：ISO 字符串或 null/原值，UI 负责本地化与容错
    exportedAt: meta.exportedAt === undefined ? null : meta.exportedAt,
    records: Array.isArray(d.records) ? d.records.length : 0,
    projects: Array.isArray(d.projects) ? d.projects.length : 0,
    /* 旧备份没有 savings 字段 → 0 条。为了区分「文件里是空数组」与
     * 「文件里根本没有这个字段」（两者恢复结果不同：前者清空、后者保留），
     * 额外给出 has* 布尔值，UI 据此写清提示文案。 */
    savings: Array.isArray(d.savings) ? d.savings.length : 0,
    hasSavings: d.savings !== undefined && d.savings !== null,
    /* 名称会被截断的计划条数（P3-1）：>0 时 UI 必须在确认前提示，
     * 否则用户只会发现「恢复后名字短了一截」而不知道为什么。 */
    planNameCut: Array.isArray(d.savings)
      ? d.savings.filter(p => p && typeof p.name === 'string'
          && p.name.trim().length > BK_NAME_MAX).length
      : 0,
    hasAccounts: d.accounts !== undefined && d.accounts !== null,
    hasWallets: d.wallets !== undefined && d.wallets !== null,
    /* themeImage：null / 缺失 都算「没有图」；显式 null 才要求清除背景 */
    hasThemeImage: !!(d.themeImage && typeof d.themeImage === 'object'),
    themeImageCleared: d.themeImage === null,
    budgets: BK_PERIODS.filter(k => bud[k] && bud[k].total !== null
                                    && bud[k].total !== undefined).length,
    hasImage: !!d.themeImage
  };
}

/* =========================================================
   三、提交（只在 validate 通过后调用）
   ========================================================= */

/**
 * 恢复一份**已通过 bkValidate 的**备份。
 *
 * ⚠️ 调用方**必须**先 bkValidate；这里不再重复校验一遍，
 *    是为了让「校验」与「写入」两个职责清晰分开、可分别测试。
 *    为了防误用，这里仍然做一次最轻的结构确认。
 *
 * @returns {{ok:boolean, error?:string, applied?:object}}
 */
function bkImport(doc) {
  // 轻量二次确认 —— 防止调用方跳过 validate 直接喂脏数据进来
  if (!doc || typeof doc !== 'object' || doc.format !== BACKUP_FORMAT) {
    return bkErr('bad-format', doc && doc.format);
  }
  if (!Array.isArray(doc.records) || !Array.isArray(doc.projects)) {
    return bkErr('bad-shape', null);
  }
  if (doc.accounts !== undefined && doc.accounts !== null && !Array.isArray(doc.accounts)) {
    return bkErr('bad-shape', 'accounts');
  }
  if (doc.wallets !== undefined && doc.wallets !== null && !Array.isArray(doc.wallets)) {
    return bkErr('bad-shape', 'wallets');
  }
  if (doc.savings !== undefined && doc.savings !== null && !Array.isArray(doc.savings)) {
    return bkErr('bad-shape', 'savings');
  }

  const applied = {};

  /* =====================================================
   * 准备阶段 —— 所有可能失败的活**全部**在这里干完
   * -----------------------------------------------------
   * 旧实现是「写一步、失败就 return」，于是 projects 写成功而
   * records 失败时，用户数据已经被改了一半，函数只是返回 ok:false。
   * 刷新页面就变成「半个备份 + 半个原数据」—— 无法恢复。
   *
   * 现在：先把新旧字符串都准备好、把旧值读出来用于回滚，
   * 再进入提交阶段；任一步失败就**整体回滚**。
   * ===================================================== */

  let sPrj, sRec, sBud = null, sAcc = null, sWal = null, sSav = null;
  let nSav = 0;
  try {
    sPrj = JSON.stringify(doc.projects);
    sRec = JSON.stringify(doc.records);
    if (doc.budgets && typeof doc.budgets === 'object') sBud = JSON.stringify(doc.budgets);
    /* accounts 是可选字段：旧版备份没有它 → sAcc 保持 null → 不写这个 key，
     * 目标端的账户状态原样保留（旧版备份本就没有账户概念，不该动它）。 */
    if (doc.accounts !== undefined && doc.accounts !== null) {
      if (!Array.isArray(doc.accounts)) return bkErr('bad-shape', 'accounts');
      sAcc = JSON.stringify(doc.accounts);
    }
    /* Wallet 2.0 同理：旧版备份无 wallets → sWal 保持 null → 不写该 key，
     * 目标端钱包原样保留；新版备份有 → 准备好字符串，稍后原子提交。 */
    if (doc.wallets !== undefined && doc.wallets !== null) {
      if (!Array.isArray(doc.wallets)) return bkErr('bad-shape', 'wallets');
      sWal = JSON.stringify(doc.wallets);
    }
    /* 存钱计划（Phase 6-H）：
     *   · 备份里有 savings → 原样写入
     *   · 旧版备份没有 → **不写这个 key**，目标端计划原样保留
     *     （与 accounts / wallets 同一约定：旧备份不含的数据不该被清空）
     *     但若现有计划引用了「本次备份的项目列表里不存在」的项目，
     *     就把这些引用置 null 再写 —— 绝不留下悬空引用。
     *     没有悬空引用时完全不碰这个 key。 */
    if (doc.savings !== undefined && doc.savings !== null) {
      if (!Array.isArray(doc.savings)) return bkErr('bad-shape', 'savings');
      sSav = JSON.stringify(doc.savings);
      nSav = doc.savings.length;
    } else {
      const SV = bkSavings();
      if (SV) {
        let cur = [];
        try {
          const rawSav = localStorage.getItem(SV.KEY);
          cur = rawSav ? JSON.parse(rawSav) : [];
        } catch (e) { cur = []; }
        if (Array.isArray(cur) && cur.length) {
          const pids = new Set(doc.projects.map(p => p.id));
          pids.add('daily');
          let changed = false;
          const pruned = cur.map(p => {
            if (p && typeof p === 'object' && p.projectId && !pids.has(p.projectId)) {
              changed = true;
              return Object.assign({}, p, { projectId: null });
            }
            return p;
          });
          if (changed) { sSav = JSON.stringify(pruned); nSav = pruned.length; }
        }
      }
    }
  } catch (e) {
    // 循环引用 / BigInt 之类会让 stringify 直接抛 —— 必须在写盘之前拦住，
    // 否则会写着写着抛异常，留下半份数据。
    return bkErr('bad-json', String((e && e.message) || e).slice(0, 120));
  }

  const K_PRJ = Store.KEY_PRJ, K_REC = Store.KEY_REC, K_BUD = Budget.KEY;
  const K_ACC = Store.KEY_ACC;
  const K_WAL = Store.KEY_WAL;
  const SV_MOD = bkSavings();
  const K_SAV = SV_MOD ? SV_MOD.KEY : null;
  const K_CFG = Theme.KEY_CFG, K_IMG = Theme.KEY_IMG;

  const readRaw = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const prev = {
    prj: readRaw(K_PRJ), rec: readRaw(K_REC), bud: readRaw(K_BUD),
    acc: readRaw(K_ACC), wal: readRaw(K_WAL), cfg: readRaw(K_CFG), img: readRaw(K_IMG),
    sav: K_SAV ? readRaw(K_SAV) : null
  };

  /* ---- 提交阶段 ----
   * done 记录「已经写成功的 key + 它的旧值」，失败时按逆序回滚。 */
  const done = [];
  const mark = (k, prevRaw) => done.push([k, prevRaw]);

  const write = (k, v, prevRaw) => {
    try { localStorage.setItem(k, v); }
    catch (e) { return 'quota:' + k; }
    mark(k, prevRaw);
    return null;
  };

  let err = null;

  // ① 项目（必须先于流水：流水的 projectId 要指向它们）
  if (!err) err = write(K_PRJ, sPrj, prev.prj);
  if (!err) applied.projects = doc.projects.length;

  // ①b 账户（同样先于流水：流水的 accountId / from / to 要指向它们）
  if (!err && sAcc !== null) {
    err = write(K_ACC, sAcc, prev.acc);
    if (!err) applied.accounts = doc.accounts.length;
  }

  // ①c 钱包（Wallet 2.0，先于流水：流水的 walletId 要指向它们）
  if (!err && sWal !== null) {
    err = write(K_WAL, sWal, prev.wal);
    if (!err) applied.wallets = doc.wallets.length;
  }

  // ② 流水
  if (!err) err = write(K_REC, sRec, prev.rec);
  if (!err) applied.records = doc.records.length;

  // ③ 预算
  if (!err && sBud !== null) {
    err = write(K_BUD, sBud, prev.bud);
    if (!err) applied.budgets = Object.keys(doc.budgets).length;
  }

  // ③b 存钱计划（projectId 只引用项目，故必须排在项目写成功之后）
  if (!err && sSav !== null && K_SAV) {
    err = write(K_SAV, sSav, prev.sav);
    if (!err) applied.savings = nSav;
  }

  // ④ 主题配置（走 Theme.patch，不手写 key）
  //    ⚠️ Theme.patch 写盘失败会返回 **null**（见 theme.js 的信号约定），
  //    成功时返回配置副本。非法值仍是「忽略并保持原值」，不报错。
  if (!err && doc.theme && typeof doc.theme === 'object') {
    const patched = Theme.patch(doc.theme);
    if (!patched) err = 'quota:' + K_CFG;
    else { mark(K_CFG, prev.cfg); applied.theme = true; }
  }

  /* ⑤ 背景图（走 Theme.setImage，失败会自己回滚配置）
   * Phase 9 / F7：三种状态必须区分开 ——
   *   · 有 dataUrl        → 恢复该背景
   *   · 显式 null         → 用户/备份明确要求清除
   *   · 字段不存在（旧备份）→ **保留**目标设备现有背景
   * 旧实现把「缺失」当成「清除」，导致用旧备份恢复会悄悄丢掉自定义背景。
   */
  const hasImg = !!(doc.themeImage && typeof doc.themeImage.dataUrl === 'string');
  const wantsClear = doc.themeImage === null;
  if (!err && hasImg) {
    const im = doc.themeImage;
    const r = Theme.setImage(im.dataUrl, {
      id: im.id || 'bg', mime: im.mime || 'image/jpeg',
      w: im.w || 0, h: im.h || 0
    });
    if (!r.ok) err = 'theme-image:' + r.error;
    else {
      mark(K_IMG, prev.img);
      mark(K_CFG, prev.cfg);
      applied.themeImage = true;
    }
  } else if (!err && wantsClear) {
    const r = Theme.clearBackground();
    if (!r) err = 'quota:' + K_CFG;
    else { mark(K_IMG, prev.img); mark(K_CFG, prev.cfg); }
  }
  /* doc.themeImage === undefined → 什么都不做（保留现有背景） */

  /* ---- 任一处失败：整体回滚 ---- */
  if (err) {
    const rolledBack = bkRollback(done);
    return bkErr(rolledBack ? 'quota' : 'rollback-failed', err);
  }

  // ---- 让内存态与磁盘一致 ----
  Store.init();          // 会重新读 records/projects 并做 _sanitize
  Budget.init();
  Theme.init();
  if (SV_MOD) SV_MOD.init();   // 存钱计划：不 re-init 的话内存还是恢复前的计划

  return { ok: true, applied };
}

/**
 * 把 done 里记录的 key 按**逆序**写回旧值。
 * - 旧值为 null 表示该 key 原本不存在 → removeItem
 * - 回滚本身也可能失败（配额）：**绝不抛出**，只返回是否完全成功
 * - 回滚后必须重新 init，否则内存里还是新数据而磁盘是旧数据（数据分裂）
 */
function bkRollback(done) {
  let ok = true;
  for (let i = done.length - 1; i >= 0; i--) {
    const k = done[i][0], v = done[i][1];
    try {
      if (v === null || v === undefined) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch (e) { ok = false; }
  }
  try {
    Store.init(); Budget.init(); Theme.init();
    const SV = bkSavings();
    if (SV) SV.init();          // 回滚后内存也必须退回旧计划，否则内存与磁盘分裂
  } catch (e) { ok = false; }
  return ok;
}

/**
 * 一步到位：解析 → 校验 → 提交。
 * 校验不过就**什么都不做**，返回错误。
 */
function bkRestore(raw) {
  const v = bkValidate(raw);
  if (!v.ok) return v;                 // ← 关键：失败时零副作用
  const r = bkImport(v.doc);
  if (!r.ok) return r;
  return { ok: true, summary: v.summary, applied: r.applied };
}

/* Node 环境下可require 供单测使用 */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    BACKUP_FORMAT, BACKUP_VERSION, BK_MAX_RECORDS, BK_TYPES,
    bkExport, bkFileName, bkReadImg,
    bkValidate, bkPreview, bkImport, bkRestore, bkValidYmd, bkRollback,
    bkCheckRecord, bkCheckProject, bkCheckAccount, bkCheckWallet, bkCheckPlan
  };
}
