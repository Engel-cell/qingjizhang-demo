/* =========================================================
   js/ai-consent.js —— AI 联网授权状态机（阶段 1.5 / 阶段 2 落地）
   ------------------------------------------------------------
   边界（与阶段 0 一致，且更严）：
     ① 纯数据 + 持久化，**零 DOM**、**零网络**、**不碰 Store / 账单 / 预算 / 储蓄**
     ② 只管「用户有没有同意把汇总数据发出去」，不发起任何请求
     ③ 键 ledger_v2_ai_consent（新增，不动既有 7 个键）
        · 不进备份（bkExport 按模块显式组装，天然不带它）
        · wipeAllData 按 ledger_v2_ 前缀删 → 同意状态一并清掉（回到 off）

   状态：off（无键） / notice_read（看过说明，但未同意） /
         granted（已同意并启用） / revoked（已撤回）

   依赖：无（不依赖 ai-service.js；aiRequest 的 mode 由调用方用 aiConsentMode() 填入）。
   ========================================================= */

const AI_CONSENT_KEY = 'ledger_v2_ai_consent';
const AI_NOTICE_VERSION = '1.0';

/* ---------------- 纯函数：状态判定（不碰 localStorage，便于单测） ---------------- */

/** 把任意输入规整成合法记录；非法 / 缺字段一律返回 null（视为 off）。 */
function aiConsentParse(rec) {
  if (!rec || typeof rec !== 'object') return null;
  const st = rec.state;
  if (st !== 'notice_read' && st !== 'granted' && st !== 'revoked') return null;
  if (rec.v !== 1) return null;
  return {
    v: 1,
    state: st,
    at: (typeof rec.at === 'string') ? rec.at : null,
    noticeVersion: (typeof rec.noticeVersion === 'string') ? rec.noticeVersion : AI_NOTICE_VERSION,
    revokedAt: (typeof rec.revokedAt === 'string') ? rec.revokedAt : null
  };
}

/** 从记录读出状态；null / 非法 → 'off'（默认未同意）。 */
function aiConsentState(rec) {
  const p = aiConsentParse(rec);
  return p ? p.state : 'off';
}

/** 只有 granted 才允许发送 AI 请求（看过说明 ≠ 同意）。 */
function aiConsentAllowsSend(state) {
  return state === 'granted';
}

/** 构造一条合法记录（写入时带时间戳与说明版本）。 */
function aiConsentMakeRecord(state) {
  const at = new Date().toISOString();
  const rec = { v: 1, state: state, at: at, noticeVersion: AI_NOTICE_VERSION };
  if (state === 'revoked') rec.revokedAt = at;
  return rec;
}

/* ---------------- 持久化（浏览器全局 localStorage；Node 测试注入 shim） ---------------- */

function aiConsentRaw() {
  try {
    return (typeof localStorage !== 'undefined') ? localStorage.getItem(AI_CONSENT_KEY) : null;
  } catch (e) { return null; }
}

/** 读取并解析；无键 / 损坏 / 非法 → null。 */
function aiConsentGet() {
  const raw = aiConsentRaw();
  if (!raw) return null;
  try { return aiConsentParse(JSON.parse(raw)); }
  catch (e) { return null; }
}

function aiConsentSave(rec) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(AI_CONSENT_KEY, JSON.stringify(rec));
    return true;
  } catch (e) { return false; }
}

function aiConsentGrant()     { const r = aiConsentMakeRecord('granted');     return aiConsentSave(r) ? r : null; }
function aiConsentNoticeRead(){ const r = aiConsentMakeRecord('notice_read'); return aiConsentSave(r) ? r : null; }
function aiConsentRevoke()    { const r = aiConsentMakeRecord('revoked');     return aiConsentSave(r) ? r : null; }

/* ---------------- 给调用方 / UI 的派生 ---------------- */

/** 把当前同意状态映射到 aiRequest 的 mode：未同意一律 'disabled'。 */
function aiConsentMode() {
  return aiConsentAllowsSend(aiConsentState(aiConsentGet())) ? 'mock' : 'disabled';
}

/** 隐私说明版本升级（P9）：存的比当前版本旧 → 需重新确认。 */
function aiConsentNeedsReconfirm() {
  const rec = aiConsentGet();
  if (!rec) return false;
  return rec.noticeVersion !== AI_NOTICE_VERSION;
}

/** 给 UI 的状态文案 key（交给 t() 翻译），默认「未启用」。 */
function aiConsentStatusKey() {
  switch (aiConsentState(aiConsentGet())) {
    case 'granted': return '已启用';
    case 'revoked': return '已关闭';
    default:        return '未启用';
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    AI_CONSENT_KEY, AI_NOTICE_VERSION,
    aiConsentParse, aiConsentState, aiConsentAllowsSend, aiConsentMakeRecord,
    aiConsentGet, aiConsentSave, aiConsentGrant, aiConsentNoticeRead, aiConsentRevoke,
    aiConsentMode, aiConsentNeedsReconfirm, aiConsentStatusKey
  };
}
