/* =========================================================
   js/ai-debug.js —— AI 调试日志（阶段 A+ 统一管理中心）
   ------------------------------------------------------------
   边界（与其它数据层一致，且更严）：
     ① 纯数据：**零 DOM / 零 localStorage / 零网络**
     ② 只存**内存环形缓冲**（默认上限 100 条），刷新即清空；
        不进备份、不落盘、不 console 输出
     ③ 字段白名单：seq / at / task / mode / ok / code / ms
        —— **绝不含** API 密钥、账本明细、用户原文、备份内容
     ④ 默认开启（只记最小字段）；宿主可用 aiDebugSetEnabled() 关闭
     ⑤ 记录本身不受授权影响（被拒绝的请求也要能被诊断），
        但它**不能**绕过授权门禁 —— 门禁在 ai-service 内部，先于记录
   ========================================================= */

const AI_DEBUG_MAX = 100;

/* 允许写进日志的键（白名单：是「允许什么」，不是「禁止什么」） */
const AI_DEBUG_FIELDS = ['seq', 'at', 'task', 'mode', 'ok', 'code', 'ms'];

/* 供单测断言：这些键**永远不能**出现在日志条目里（完整键名匹配） */
const AI_DEBUG_FORBIDDEN = [
  'key', 'apiKey', 'api_key', 'token', 'authorization', 'secret', 'password',
  'note', 'notes', 'amount', 'records', 'record', 'message', 'reply',
  'payload', 'raw', 'backup', 'id', 'catId', 'projectId', 'userName'
];

let _aiDebugBuf = [];
let _aiDebugSeq = 0;
let _aiDebugOn = true;

function aiDebugEnabled() { return _aiDebugOn; }
function aiDebugSetEnabled(on) { _aiDebugOn = !!on; return _aiDebugOn; }
function aiDebugClear() { _aiDebugBuf = []; return true; }

/** 错误码 → 分类（授权 / 参数 / 超时 / 服务 / 解析 / 重复 / 其他） */
function aiDebugErrorClass(code) {
  const c = String(code || '');
  if (c === 'ai-disabled') return 'auth';
  if (c === 'timeout') return 'timeout';
  if (c === 'service-error' || c === 'network-blocked') return 'service';
  if (c === 'bad-response' || c === 'empty-response') return 'parse';
  if (c === 'duplicate-request') return 'duplicate';
  if (c === 'bad-task' || c === 'bad-mode' || c === 'bad-month' || c === 'bad-request' ||
      c === 'unknown-field' || c === 'message-too-long') return 'request';
  return 'other';
}

/** 单个字段的安全化：白名单外的键一律丢弃；字符串截断，避免夹带长文本 */
function aiDebugSafe(k, v) {
  if (AI_DEBUG_FORBIDDEN.indexOf(k) >= 0) return undefined;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return isFinite(v) ? v : undefined;
  if (typeof v === 'string') return v.length > 40 ? v.slice(0, 40) : v;
  return undefined;
}

/**
 * 记录一条调试条目。返回落库后的条目（未开启 / 非法输入返回 null）。
 * 只有 AI_DEBUG_FIELDS 里的键会被写入；其余键（含密钥/明细）直接丢弃。
 */
function aiDebugRecord(entry) {
  if (!_aiDebugOn) return null;
  const src = (entry && typeof entry === 'object' && !Array.isArray(entry)) ? entry : {};
  const out = { seq: ++_aiDebugSeq, at: Date.now() };
  for (let i = 0; i < AI_DEBUG_FIELDS.length; i++) {
    const k = AI_DEBUG_FIELDS[i];
    if (k === 'seq' || k === 'at') continue;
    if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
    const v = aiDebugSafe(k, src[k]);
    if (v !== undefined) out[k] = v;
  }
  _aiDebugBuf.push(out);
  if (_aiDebugBuf.length > AI_DEBUG_MAX) {
    _aiDebugBuf.splice(0, _aiDebugBuf.length - AI_DEBUG_MAX);
  }
  return out;
}

/** 返回副本（调用方改它不影响内部缓冲） */
function aiDebugList() { return _aiDebugBuf.slice(); }

function aiDebugStats() {
  let ok = 0, err = 0, slow = 0, maxMs = 0;
  for (let i = 0; i < _aiDebugBuf.length; i++) {
    const e = _aiDebugBuf[i];
    if (e.ok === true) ok++; else if (e.ok === false) err++;
    const ms = Number(e.ms) || 0;
    if (ms >= 3000) slow++;
    if (ms > maxMs) maxMs = ms;
  }
  return { total: _aiDebugBuf.length, ok: ok, err: err, slow: slow, maxMs: maxMs, max: AI_DEBUG_MAX };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    AI_DEBUG_MAX, AI_DEBUG_FIELDS, AI_DEBUG_FORBIDDEN,
    aiDebugEnabled, aiDebugSetEnabled, aiDebugClear,
    aiDebugErrorClass, aiDebugRecord, aiDebugList, aiDebugStats
  };
}
