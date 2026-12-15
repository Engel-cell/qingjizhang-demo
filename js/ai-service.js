/* =========================================================
   js/ai-service.js —— AI 服务接口层（阶段 0）
   ------------------------------------------------------------
   阶段 0 的边界（写死在这里，防止以后误越界）：
     ① 不接入真实大模型、不部署服务器、不产生 API 费用
     ② Mock 模式下**零网络**：本文件不出现 fetch / XMLHttpRequest
     ③ 不写 localStorage、不碰 Store、不改账单 / 预算 / 储蓄数据
     ④ 智能记账只产出**待确认草稿**，写入必须复用现有 Store 与校验

   依赖：analytics.js（anSummary / anByCategory / anTrend / anCompareCategory）
   只复用它的**聚合值**；anSummary 里的 maxExpense 是整条流水，一律丢弃。

   ⚠️ 错误文案目前是中文原文，**尚未接入 i18n** —— 阶段 0 没有 UI，
      没有可读文案；阶段 1 做界面时必须补 EN 词条再接 t()。
   ========================================================= */

const AI_SCHEMA_VERSION = 1;

/* 三类任务：消费分析 / 聊天 / 智能记账 */
const AI_TASKS = ['analyze', 'chat', 'bookkeep'];

/* 阶段 0 只有 mock 与 disabled 两种模式 —— disabled 用于「功能没开」的显式降级 */
const AI_MODES = ['mock', 'disabled'];

/* Mock 场景：成功 / 超时 / 服务错误 / 格式错误 / 空响应 */
const AI_MOCK_SCENARIOS = ['success', 'timeout', 'error', 'malformed', 'empty'];

const AI_TIMEOUT_MS        = 8000;   // 超时兜底：真实服务阶段也不能无限等
const AI_MAX_MESSAGE       = 500;    // 用户主动输入的长度上限
const AI_MAX_CATEGORIES    = 30;
const AI_MAX_TREND_POINTS  = 31;
const AI_MAX_AMOUNT        = 100000000;
const AI_MAX_ADVICE        = 10;
const AI_MAX_DRAFTS        = 20;
const AI_DRAFT_NOTE_MAX    = 30;     // 与 Store 的备注长度约定保持一致
const AI_REPLY_MAX         = 2000;

/* 错误码 → 一句话。函数而不是 const 对象：调用点可能在更靠前的位置，
   const 会撞暂时性死区（TDZ）—— 与 BK_ERR_TEXT() 同一个理由。 */
function AI_ERR_TEXT() {
  return {
    'bad-task':           '任务类型不支持',
    'bad-mode':           '运行模式不支持',
    'bad-month':          '月份格式不对（应为 YYYY-MM）',
    'bad-request':        '请求参数不合法',
    'unknown-field':      '请求里有未知字段',
    'message-too-long':   '输入内容过长',
    'ai-disabled':        'AI 功能未启用',
    'timeout':            '请求超时，请稍后再试',
    'service-error':      'AI 服务出错',
    'empty-response':     'AI 返回为空',
    'bad-response':       'AI 返回格式不对，已丢弃',
    'duplicate-request':  '同一个请求正在处理中',
    'network-blocked':    '阶段 0 禁止访问网络'
  };
}

/* 英文版错误文案（阶段 1.5 / F4：补 EN 词条，供 UI 层 t() 或本模块直接使用）。
   与 AI_ERR_TEXT() 同键、同顺序；中文原文即 EN_DICT 的 key，UI 也可直接 t(中文) 取英文。 */
function AI_ERR_TEXT_EN() {
  return {
    'bad-task':          'Unsupported task type',
    'bad-mode':          'Unsupported mode',
    'bad-month':         'Invalid month format (should be YYYY-MM)',
    'bad-request':       'Invalid request parameters',
    'unknown-field':     'Unknown field in request',
    'message-too-long':  'Input too long',
    'ai-disabled':       'AI is turned off',
    'timeout':           'Request timed out, please try again',
    'service-error':     'AI service error',
    'empty-response':    'AI returned nothing',
    'bad-response':      'AI response format invalid, discarded',
    'duplicate-request': 'The same request is already in progress',
    'network-blocked':   'Network access is blocked in stage 0'
  };
}

/* ---------------------------------------------------------
   字段白名单（是「允许什么」，不是「禁止什么」—— 后者迟早漏）
   --------------------------------------------------------- */
const AI_REQ_KEYS = [
  'task', 'month', 'scope', 'records', 'prevRecords', 'budget',
  'refDate', 'trendKind', 'includeCompare', 'message',
  'requestId', 'mode', 'scenario', 'timeoutMs'
];

const AI_PAYLOAD_KEYS = [
  'schemaVersion', 'task', 'month', 'scope', 'period',
  'totals', 'categories', 'budget', 'trend', 'compare', 'message'
];

const AI_PERIOD_KEYS  = ['from', 'to', 'days'];
const AI_TOTALS_KEYS  = ['expense', 'income', 'net', 'expenseCount', 'incomeCount', 'dailyAvgExpense'];
const AI_CATEGORY_KEYS = ['catId', 'name', 'amount', 'count', 'share'];
const AI_BUDGET_KEYS  = ['type', 'amount', 'spent', 'usage', 'remaining'];
const AI_TREND_KEYS   = ['kind', 'from', 'to', 'days', 'points', 'totalExpense', 'totalIncome'];
const AI_POINT_KEYS   = ['key', 'expense', 'income', 'net'];
const AI_COMPARE_KEYS = ['catId', 'name', 'cur', 'prev', 'delta', 'rate', 'change'];
const AI_SCOPE_KEYS   = ['type', 'projectId'];

const AI_RESPONSE_KEYS = {
  analyze:  ['schemaVersion', 'task', 'summary', 'advice', 'highlights'],
  chat:     ['schemaVersion', 'task', 'reply', 'references'],
  bookkeep: ['schemaVersion', 'task', 'drafts', 'confirmRequired']
};

const AI_SUMMARY_KEYS = ['expense', 'income', 'net', 'topCategory', 'dailyAvgExpense'];

/* 草稿字段：只有这些字段能进待确认草稿，且不允许带 id（id 由 Store 生成） */
const AI_DRAFT_KEYS = ['type', 'catId', 'amount', 'date', 'note', 'projectId'];

/* 供单测断言用：输出里绝不能出现的键。
   注意是**完整键名**匹配，不要拿它做子串匹配（'catId' 里也有 'id'）。 */
const AI_FORBIDDEN_KEYS = [
  'note', 'notes', 'merchant', 'merchantName', 'shop', 'payee', 'payer',
  'phone', 'email', 'address', 'identity', 'idcard', 'userName', 'avatar',
  'dataUrl', 'img', 'image', 'backup', 'raw', 'record', 'records',
  'excludeFromTotal', 'createdAt', 'id'
];

/* =========================================================
   零、结果封装与基础校验
   ========================================================= */
function aiOk(data, meta) {
  return meta ? { ok: true, data: data, meta: meta } : { ok: true, data: data };
}
function aiFail(code, extra) {
  const text = AI_ERR_TEXT();
  return { ok: false, error: { code: code, message: text[code] || code, extra: extra } };
}

const aiIsTask = v => AI_TASKS.indexOf(v) >= 0;
const aiIsMode = v => AI_MODES.indexOf(v) >= 0;
const aiIsScenario = v => AI_MOCK_SCENARIOS.indexOf(v) >= 0;

/** 月份：YYYY-MM 且月份真实存在（01..12）。不做日期进位，纯字符串 + 范围校验。 */
function aiValidMonth(v) {
  if (typeof v !== 'string') return false;
  const m = /^(\d{4})-(\d{2})$/.exec(v);
  if (!m) return false;
  const mo = Number(m[2]);
  return mo >= 1 && mo <= 12;
}

/** 日期：YYYY-MM-DD，并用 Date 往返校验，防止 2026-02-31 被静默进位成 3 月 */
function aiValidDate(v) {
  if (typeof v !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

/** 月份区间：用「下个月第 0 天」取当月实际天数，不自己背月份表 */
function aiMonthSpan(month) {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const days = new Date(y, m, 0).getDate();
  const pad = n => String(n).padStart(2, '0');
  return { from: month + '-01', to: month + '-' + pad(days), days: days };
}

/** 金额：正数、有限、不超过上限、保留两位小数；不合法返回 null（不抛错） */
function aiValidAmount(v) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!isFinite(n) || isNaN(n)) return null;
  if (n <= 0 || n > AI_MAX_AMOUNT) return null;
  return Math.round(n * 100) / 100;
}

const aiIsNum = v => typeof v === 'number' && isFinite(v);
const aiIsStr = v => typeof v === 'string';

/** 未知字段检查：白名单之外的顶层键一律拒绝（防止把新字段偷偷带出去） */
function aiRejectUnknown(obj, allowed) {
  if (!obj || typeof obj !== 'object') return null;
  const bad = Object.keys(obj).filter(k => allowed.indexOf(k) < 0);
  return bad.length ? bad : null;
}

/* =========================================================
   一、本地汇总数据构建器（默认最小披露）
   ------------------------------------------------------------
   只输出：月份区间、总收支、分类汇总、预算使用率、趋势点。
   绝不输出：逐笔账单、备注、商户、项目／用户身份、备份内容。
   ========================================================= */

/** 预算使用率：只认 amount / spent 两个数字，其余字段不进 payload */
function aiBuildBudget(b) {
  if (!b || typeof b !== 'object') return null;
  const amount = aiValidAmount(b.amount);
  if (amount === null) return null;                  // 没设预算 / 金额非法 → 输出 null，不猜
  const spentRaw = aiIsNum(b.spent) ? b.spent : 0;
  const spent = Math.max(0, Math.round(spentRaw * 100) / 100);
  const usage = amount > 0 ? Math.round((spent / amount) * 10000) / 10000 : 0;
  return {
    type: aiIsStr(b.type) ? b.type : 'month',
    amount: amount,
    spent: spent,
    usage: usage,
    remaining: Math.round((amount - spent) * 100) / 100
  };
}

/**
 * 构建请求载荷。
 * @param {object} ctx
 *   task            'analyze' | 'chat' | 'bookkeep'
 *   month           'YYYY-MM'  **用户主动请求的月份**（唯一会输出的月份）
 *   records         该作用域下的流水（调用方负责过滤；本函数还会按 month 再过滤一遍）
 *   prevRecords     上期流水（仅 includeCompare=true 时才会用，默认不输出环比）
 *   budget          {type, amount, spent} 或 null
 *   refDate         趋势基准日，缺省取该月最后一天
 *   trendKind       'last7' | 'last30' | 'last3m'，缺省 last30
 *   includeCompare  是否输出环比（**默认 false**：多输出一个月的信息，需显式同意）
 *   message         chat 任务的用户原文（长度受限）
 *   scope           {type, projectId} 可选
 * @returns {{ok:true,data:object}|{ok:false,error:object}}
 */
function aiBuildPayload(ctx) {
  const q = ctx || {};

  /* ① 未知字段：请求里混进不许出现的键就直接拒绝 */
  const unknown = aiRejectUnknown(q, AI_REQ_KEYS);
  if (unknown) return aiFail('unknown-field', unknown);

  /* ② 任务与月份 */
  if (!aiIsTask(q.task)) return aiFail('bad-task', q.task);
  if (!aiValidMonth(q.month)) return aiFail('bad-month', q.month);

  /* ③ 只保留用户请求的这个月（双保险：调用方过滤过，这里再过滤一次） */
  const month = q.month;
  const span = aiMonthSpan(month);
  const inMonth = r => r && typeof r === 'object' && String(r.date || '').slice(0, 7) === month;
  const src = (Array.isArray(q.records) ? q.records : []).filter(inMonth);

  /* ④ 聚合：复用 analytics，但只取聚合值。
        anSummary 的 maxExpense / maxIncome 是**整条流水**，必须丢弃 ——
        那里面带 note、projectId、id，属于不能外发的内容。 */
  const sum = anSummary(src);
  const totals = {
    expense: aiIsNum(sum.expense) ? sum.expense : 0,
    income:  aiIsNum(sum.income)  ? sum.income  : 0,
    net:     aiIsNum(sum.net)     ? sum.net     : 0,
    expenseCount: aiIsNum(sum.expenseCount) ? sum.expenseCount : 0,
    incomeCount:  aiIsNum(sum.incomeCount)  ? sum.incomeCount  : 0,
    dailyAvgExpense: anDailyAvg(sum.expense, span.days)
  };

  /* ⑤ 分类汇总：anByCategory 的 icon / color 对模型没用，去掉 */
  const categories = anByCategory(src, 'expense')
    .slice(0, AI_MAX_CATEGORIES)
    .map(c => ({
      catId: c.catId,
      name: c.name,
      amount: aiIsNum(c.amount) ? c.amount : 0,
      count: aiIsNum(c.count) ? c.count : 0,
      share: aiIsNum(c.share) ? c.share : 0
    }));

  /* ⑥ 趋势：同样只留必要字段，label（排版用）去掉 */
  let trend = null;
  const kind = q.trendKind === 'last7' || q.trendKind === 'last3m' ? q.trendKind : 'last30';
  const refDate = aiValidDate(q.refDate) ? q.refDate : span.to;
  const tr = anTrend({ records: src, kind: kind, refDate: refDate });
  if (tr && Array.isArray(tr.points)) {
    trend = {
      kind: tr.kind,
      from: tr.from,
      to: tr.to,
      days: aiIsNum(tr.days) ? tr.days : 0,
      points: tr.points.slice(0, AI_MAX_TREND_POINTS).map(p => ({
        key: p.key,
        expense: aiIsNum(p.expense) ? p.expense : 0,
        income:  aiIsNum(p.income)  ? p.income  : 0,
        net:     aiIsNum(p.net)     ? p.net     : 0
      })),
      totalExpense: aiIsNum(tr.totalExpense) ? tr.totalExpense : 0,
      totalIncome:  aiIsNum(tr.totalIncome)  ? tr.totalIncome  : 0
    };
  }

  /* ⑦ 环比：默认 null。用户没同意就不多给一个月的信息。 */
  let compare = null;
  if (q.includeCompare === true && Array.isArray(q.prevRecords)) {
    const prev = q.prevRecords;
    compare = anCompareCategory(anByCategory(src, 'expense'), anByCategory(prev, 'expense'))
      .slice(0, AI_MAX_CATEGORIES)
      .map(c => ({
        catId: c.catId,
        name: c.name,
        cur:  aiIsNum(c.cur)  ? c.cur  : 0,
        prev: aiIsNum(c.prev) ? c.prev : 0,
        delta: aiIsNum(c.delta) ? c.delta : 0,
        rate: c.rate === null || aiIsNum(c.rate) ? c.rate : null,
        change: c.change
      }));
  }

  /* ⑧ scope：只在调用方显式给出时输出（projectId 是账本分类，不是身份信息） */
  let scope = null;
  if (q.scope && typeof q.scope === 'object') {
    scope = {
      type: aiIsStr(q.scope.type) ? q.scope.type : 'all',
      projectId: aiIsStr(q.scope.projectId) ? q.scope.projectId : null
    };
  }

  const payload = {
    schemaVersion: AI_SCHEMA_VERSION,
    task: q.task,
    month: month,
    period: span,
    totals: totals,
    categories: categories,
    budget: aiBuildBudget(q.budget),
    trend: trend,
    compare: compare
  };
  if (scope) payload.scope = scope;

  /* chat 任务带用户原文：这是用户主动输入的内容，但要限长 */
  if (q.task === 'chat') {
    if (!aiIsStr(q.message) || !q.message.length) return aiFail('bad-request', 'chat 缺少 message');
    if (q.message.length > AI_MAX_MESSAGE) return aiFail('message-too-long', q.message.length);
    payload.message = q.message;
  } else if (q.message !== undefined) {
    /* 非 chat 任务带 message 视为字段误用 —— 拒绝，不留隐患 */
    return aiFail('unknown-field', ['message']);
  }

  return aiOk(payload);
}

/* =========================================================
   二、请求校验
   ========================================================= */
function aiValidateRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) return aiFail('bad-request', '请求不是对象');

  const unknown = aiRejectUnknown(req, AI_REQ_KEYS);
  if (unknown) return aiFail('unknown-field', unknown);

  if (!aiIsTask(req.task)) return aiFail('bad-task', req.task);

  const mode = req.mode === undefined ? 'mock' : req.mode;
  if (!aiIsMode(mode)) return aiFail('bad-mode', mode);

  if (req.scenario !== undefined && !aiIsScenario(req.scenario)) {
    return aiFail('bad-request', '未知 mock 场景：' + req.scenario);
  }
  if (req.timeoutMs !== undefined && (!aiIsNum(req.timeoutMs) || req.timeoutMs <= 0)) {
    return aiFail('bad-request', 'timeoutMs 不是正数');
  }
  if (req.message !== undefined) {
    if (!aiIsStr(req.message)) return aiFail('bad-request', 'message 不是字符串');
    if (req.message.length > AI_MAX_MESSAGE) return aiFail('message-too-long', req.message.length);
  }
  if (req.records !== undefined && !Array.isArray(req.records)) {
    return aiFail('bad-request', 'records 不是数组');
  }
  if (req.prevRecords !== undefined && !Array.isArray(req.prevRecords)) {
    return aiFail('bad-request', 'prevRecords 不是数组');
  }

  return aiOk({ mode: mode });
}

/* =========================================================
   三、草稿校验（智能记账：只产出草稿，绝不写入）
   ========================================================= */

/**
 * 校验一条待确认草稿。
 * @param {object} draft
 * @param {object} [opts] { catIds:Array<string>, projectIds:Array<string>, defaultProjectId:string }
 * @returns {{ok:true,data:object}|{ok:false,error:object}}
 */
function aiValidateDraft(draft, opts) {
  const o = opts || {};
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    return aiFail('bad-response', '草稿不是对象');
  }
  const unknown = aiRejectUnknown(draft, AI_DRAFT_KEYS);
  if (unknown) return aiFail('unknown-field', unknown);

  /* type */
  if (draft.type !== 'expense' && draft.type !== 'income') {
    return aiFail('bad-response', 'type 不是 expense/income：' + draft.type);
  }

  /* amount */
  const amount = aiValidAmount(draft.amount);
  if (amount === null) return aiFail('bad-response', 'amount 不合法：' + draft.amount);

  /* date：真实日历日，不认 2026-02-31 这种 */
  if (!aiValidDate(draft.date)) return aiFail('bad-response', 'date 不合法：' + draft.date);

  /* catId：给了白名单就必须命中；没给就只做格式检查 */
  const catId = draft.catId;
  if (!aiIsStr(catId) || !catId.length || catId.length > 32) {
    return aiFail('bad-response', 'catId 不合法：' + catId);
  }
  if (Array.isArray(o.catIds) && o.catIds.length && o.catIds.indexOf(catId) < 0) {
    return aiFail('bad-response', 'catId 不在已知分类里：' + catId);
  }

  /* note：可选，限长（沿用 Store 的 30 字约定） */
  const note = draft.note === undefined || draft.note === null ? '' : draft.note;
  if (!aiIsStr(note) || note.length > AI_DRAFT_NOTE_MAX) {
    return aiFail('bad-response', 'note 超长或非字符串');
  }

  /* projectId：可选，给了白名单就必须命中；缺省用 defaultProjectId */
  let projectId = draft.projectId === undefined || draft.projectId === null
    ? (o.defaultProjectId || null)
    : draft.projectId;
  if (projectId !== null) {
    if (!aiIsStr(projectId) || !projectId.length) {
      return aiFail('bad-response', 'projectId 不合法：' + projectId);
    }
    if (Array.isArray(o.projectIds) && o.projectIds.length && o.projectIds.indexOf(projectId) < 0) {
      return aiFail('bad-response', 'projectId 不在已知项目里：' + projectId);
    }
  }

  return aiOk({
    type: draft.type,
    catId: catId,
    amount: amount,
    date: draft.date,
    note: note,
    projectId: projectId
  });
}

/* =========================================================
   四、响应校验（成功 / 格式错误 / 空响应都要能判）
   ========================================================= */
function aiValidateResponse(body, task) {
  /* 空响应：null / undefined / 空串 / 空白串都算「没内容」 */
  if (body === null || body === undefined) return aiFail('empty-response');
  if (aiIsStr(body) && !body.trim().length) return aiFail('empty-response');
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return aiFail('bad-response', '响应不是对象');
  }
  if (!aiIsTask(task)) return aiFail('bad-task', task);

  const allowed = AI_RESPONSE_KEYS[task];
  const unknown = aiRejectUnknown(body, allowed);
  if (unknown) return aiFail('unknown-field', unknown);

  if (body.schemaVersion !== AI_SCHEMA_VERSION) {
    return aiFail('bad-response', 'schemaVersion 不是 ' + AI_SCHEMA_VERSION);
  }
  if (body.task !== task) return aiFail('bad-response', 'task 与请求不一致：' + body.task);

  if (task === 'analyze') {
    const s = body.summary;
    if (!s || typeof s !== 'object' || Array.isArray(s)) return aiFail('bad-response', 'summary 不是对象');
    const bad = aiRejectUnknown(s, AI_SUMMARY_KEYS);
    if (bad) return aiFail('unknown-field', bad);
    if (!aiIsNum(s.expense) || !aiIsNum(s.income)) return aiFail('bad-response', 'summary 收支不是数字');
    if (body.advice !== undefined) {
      if (!Array.isArray(body.advice)) return aiFail('bad-response', 'advice 不是数组');
      if (body.advice.length > AI_MAX_ADVICE) return aiFail('bad-response', 'advice 过多');
      if (body.advice.some(x => !aiIsStr(x))) return aiFail('bad-response', 'advice 含非字符串');
    }
    if (body.highlights !== undefined && !Array.isArray(body.highlights)) {
      return aiFail('bad-response', 'highlights 不是数组');
    }
    return aiOk(body);
  }

  if (task === 'chat') {
    if (!aiIsStr(body.reply) || !body.reply.length) return aiFail('bad-response', 'reply 不是非空字符串');
    if (body.reply.length > AI_REPLY_MAX) return aiFail('bad-response', 'reply 过长');
    if (body.references !== undefined && !Array.isArray(body.references)) {
      return aiFail('bad-response', 'references 不是数组');
    }
    return aiOk(body);
  }

  /* bookkeep：草稿必须逐条过校验，且必须声明「需要确认」 */
  if (!Array.isArray(body.drafts)) return aiFail('bad-response', 'drafts 不是数组');
  if (body.drafts.length > AI_MAX_DRAFTS) return aiFail('bad-response', 'drafts 过多');
  if (body.confirmRequired !== true) return aiFail('bad-response', 'confirmRequired 必须为 true');
  const drafts = [];
  for (let i = 0; i < body.drafts.length; i++) {
    const r = aiValidateDraft(body.drafts[i]);
    if (!r.ok) return aiFail('bad-response', 'drafts[' + i + '] ' + r.error.message);
    drafts.push(r.data);
  }
  return aiOk({ schemaVersion: body.schemaVersion, task: task, drafts: drafts, confirmRequired: true });
}

/* =========================================================
   五、Mock 传输层（零网络、确定性输出）
   ------------------------------------------------------------
   success    → 按任务返回合法响应
   timeout    → 永不 settle，由 aiWithTimeout 兜底成 timeout
   error      → reject（服务错误）
   malformed  → 返回缺字段 / 类型错的响应，交给响应校验拦下
   empty      → 返回空串，交给空响应校验拦下
   ========================================================= */
function aiMockBody(task, payload) {
  const month = payload && payload.month ? payload.month : '';
  if (task === 'analyze') {
    const top = payload && payload.categories && payload.categories[0];
    return {
      schemaVersion: AI_SCHEMA_VERSION,
      task: 'analyze',
      summary: {
        expense: payload && payload.totals ? payload.totals.expense : 0,
        income:  payload && payload.totals ? payload.totals.income  : 0,
        net:     payload && payload.totals ? payload.totals.net     : 0,
        topCategory: top ? top.name : null,
        dailyAvgExpense: payload && payload.totals ? payload.totals.dailyAvgExpense : 0
      },
      /* advice 只做「演示文案」+「基于本次载荷的真实归类」两件事：
         不做任何账本里没有的推算（尤其不伪造环比/同比）。 */
      advice: [
        '（模拟演示文案，非真实模型结论）',
        top ? ('本月支出最多的类别是「' + top.name + '」')
            : '本月暂无支出分类数据'
      ],
      highlights: [month + ' 共 ' + (payload && payload.totals ? payload.totals.expenseCount : 0) + ' 笔支出']
    };
  }
  if (task === 'chat') {
    return {
      schemaVersion: AI_SCHEMA_VERSION,
      task: 'chat',
      /* 明确标注为模拟，避免被误认为已连接真实 AI；保留「收到你的问题」以便回归断言。 */
      reply: '（模拟回复，未连接真实 AI）收到你的问题，这是演示响应。',
      references: [month]
    };
  }
  /* bookkeep：只给草稿 + 必须确认标志 */
  return {
    schemaVersion: AI_SCHEMA_VERSION,
    task: 'bookkeep',
    drafts: [{
      type: 'expense',
      catId: 'food',
      amount: 25,
      date: month ? month + '-01' : '1970-01-01',
      note: '午餐'
    }],
    confirmRequired: true
  };
}

function aiMockTransport(o) {
  const q = o || {};
  const scenario = aiIsScenario(q.scenario) ? q.scenario : 'success';
  return new Promise((resolve, reject) => {
    switch (scenario) {
      case 'timeout':
        return;                                   // 故意不 settle —— 让超时兜底生效
      case 'error':
        return reject(new Error('mock service error'));
      case 'empty':
        return resolve('');
      case 'malformed':
        /* 缺 task、类型也错：响应校验必须拦下 */
        return resolve({ schemaVersion: AI_SCHEMA_VERSION, summary: '不是数字' });
      default:
        return resolve(aiMockBody(q.task, q.payload));
    }
  });
}

/* =========================================================
   六、统一入口：请求 → 超时兜底 → 响应校验
   ========================================================= */

/** 并发去重：同一个 requestId 在途时拒绝重复提交（阶段 0 只防重复，不做缓存） */
const aiInFlight = new Set();

function aiWithTimeout(promise, ms) {
  let timer = null;
  const guard = new Promise(resolve => {
    timer = setTimeout(() => resolve({ __timeout: true }), ms);
  });
  return Promise.race([promise.then(v => ({ value: v })), guard])
    .then(r => {
      if (r && r.__timeout) return aiFail('timeout');
      return { ok: true, body: r.value };
    })
    .catch(e => aiFail('service-error', String((e && e.message) || e)))
    .then(r => { if (timer) clearTimeout(timer); return r; });
}

/* ---------------------------------------------------------
   授权门禁（阶段 D）：由宿主注入「当前是否允许发送」的判定函数。
   ai-service 仍是**纯数据层**：不碰 localStorage / DOM，只调用注入的函数；
   未注入时门禁放行（保持既有行为与单测不变）。
   这样即便某个调用方把 mode 传成 'mock'，也无法绕过用户授权。
   --------------------------------------------------------- */
let aiConsentProvider = null;
function aiSetConsentProvider(fn) { aiConsentProvider = (typeof fn === 'function') ? fn : null; }
function aiConsentAllows() {
  if (!aiConsentProvider) return true;
  try { return aiConsentProvider() === true; } catch (e) { return false; }
}

/* ---------------------------------------------------------
   调试钩子（阶段 A+ 统一管理中心）：宿主注入一个记录函数，
   aiRequest 在**每次请求结束时**回调一次，只传：
     { task, mode, ok, code, ms }
   —— 绝不传账本明细 / 用户原文 / 密钥（由宿主侧白名单再次收口）。
   未注入则零开销；注入函数抛错也不影响请求流程。
   注意：钩子挂在门禁**之后**，不改变任何判定，不能绕过授权。
   --------------------------------------------------------- */
let aiDebugHook = null;
function aiSetDebugHook(fn) { aiDebugHook = (typeof fn === 'function') ? fn : null; }
function aiEmitDebug(e) {
  if (!aiDebugHook) return;
  try { aiDebugHook(e); } catch (err) { /* 记录失败不得影响主流程 */ }
}

/**
 * 唯一的对外入口。**永不抛错**，一律返回 {ok:true,...} / {ok:false,error:{code,message}}。
 * @param {object} req 见 AI_REQ_KEYS；mode 缺省 'mock'，scenario 缺省 'success'
 */
function aiRequest(req) {
  const t0 = Date.now();
  const q0 = req || {};
  const rawTask = (typeof q0.task === 'string') ? q0.task : null;
  const rawMode = (typeof q0.mode === 'string') ? q0.mode : null;
  /* 每次请求结束回调一次调试钩子：只给任务/模式/结果/错误码/耗时 —— 不含任何明细 */
  const done = (ok, code, mode) => aiEmitDebug({
    task: rawTask,
    mode: (mode === undefined ? rawMode : mode),
    ok: !!ok,
    code: code || null,
    ms: Date.now() - t0
  });

  const v = aiValidateRequest(req);
  if (!v.ok) { done(false, v.error && v.error.code); return Promise.resolve(v); }

  const q = req || {};
  const mode = v.data.mode;
  const task = q.task;

  if (mode === 'disabled') { done(false, 'ai-disabled', 'disabled'); return Promise.resolve(aiFail('ai-disabled')); }
  /* ⓪ 授权门禁：优先于一切模式判断 —— 未同意直接拒绝，不看调用方传了什么 mode */
  if (!aiConsentAllows()) { done(false, 'ai-disabled', mode); return Promise.resolve(aiFail('ai-disabled')); }

  /* ① 先构建载荷：这一步就能拦下月份/未知字段/message 问题 */
  const built = aiBuildPayload(q);
  if (!built.ok) { done(false, built.error && built.error.code, mode); return Promise.resolve(built); }
  const payload = built.data;

  /* ② 重复提交：给了 requestId 就做在途去重 */
  const id = aiIsStr(q.requestId) && q.requestId.length ? q.requestId : null;
  if (id) {
    if (aiInFlight.has(id)) { done(false, 'duplicate-request', mode); return Promise.resolve(aiFail('duplicate-request', id)); }
    aiInFlight.add(id);
  }

  const timeoutMs = aiIsNum(q.timeoutMs) ? q.timeoutMs : AI_TIMEOUT_MS;

  return aiWithTimeout(
    aiMockTransport({ task: task, payload: payload, scenario: q.scenario }),
    timeoutMs
  ).then(r => {
    if (!r.ok) return r;                                  // timeout / service-error
    const vr = aiValidateResponse(r.body, task);
    return vr;
  }).then(r => {
    /* meta 带上任务/月份/模式，方便调用方核对「服务的是哪个请求」，不夹带任何数据 */
    return r.ok ? aiOk(r.data, { task: task, requestId: id, mode: mode, month: payload.month }) : r;
  }).then(r => {
    /* 调试钩子：记录最终结果（成功/失败 + 错误码 + 耗时） */
    done(r.ok === true, r.ok ? null : (r.error && r.error.code), (r.meta && r.meta.mode) || mode);
    return r;
  }).finally(() => {
    if (id) aiInFlight.delete(id);
  });
}

/* =========================================================
   导出（与其它数据层模块同一套写法）
   ========================================================= */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    AI_SCHEMA_VERSION, AI_TASKS, AI_MODES, AI_MOCK_SCENARIOS,
    AI_TIMEOUT_MS, AI_MAX_MESSAGE, AI_MAX_CATEGORIES, AI_MAX_TREND_POINTS,
    AI_MAX_AMOUNT, AI_MAX_ADVICE, AI_MAX_DRAFTS, AI_DRAFT_NOTE_MAX, AI_REPLY_MAX,
    AI_REQ_KEYS, AI_PAYLOAD_KEYS, AI_PERIOD_KEYS, AI_TOTALS_KEYS, AI_CATEGORY_KEYS,
    AI_BUDGET_KEYS, AI_TREND_KEYS, AI_POINT_KEYS, AI_COMPARE_KEYS, AI_SCOPE_KEYS,
    AI_RESPONSE_KEYS, AI_SUMMARY_KEYS, AI_DRAFT_KEYS, AI_FORBIDDEN_KEYS,
    AI_ERR_TEXT, AI_ERR_TEXT_EN, aiOk, aiFail,
    aiIsTask, aiIsMode, aiIsScenario,
    aiValidMonth, aiValidDate, aiMonthSpan, aiValidAmount,
    aiRejectUnknown,
    aiBuildBudget, aiBuildPayload,
    aiValidateRequest, aiValidateDraft, aiValidateResponse,
    aiMockBody, aiMockTransport, aiWithTimeout, aiRequest,
    aiSetConsentProvider, aiConsentAllows,
    aiSetDebugHook, aiEmitDebug
  };
}
