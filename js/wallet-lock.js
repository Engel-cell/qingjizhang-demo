/* =========================================================
   wallet-lock.js —— Wallet 2.0 六位数字密码（PIN）安全数据层
   ---------------------------------------------------------
   零 DOM。只负责：派生、校验、失败计数、锁定状态、元数据存储。

   ### 安全模型（务必如实理解）
   · 6 位数字 PIN 只有约 10^6 种可能，**熵很低**。
   · PBKDF2 只能提高「离线暴力破解」的成本，**不能**等价于强账户密码。
   · 纯前端本地应用：拥有本机文件/调试能力的攻击者可以绕过本机制，
     也可直接读取 localStorage 做离线爆破 → 不宣称「绝对安全」。

   ### 存储（只存元数据，绝不明文存 PIN）
   ledger_v2_wallet_pin = {
     v:1, alg:'PBKDF2-HMAC-SHA-256', iterations:600000,
     salt:<base64 16B 随机>, hash:<base64 32B 派生结果>,
     createdAt, updatedAt
   }
   ledger_v2_wallet_lock = { failCount, lockedUntil }   // 仅失败计数与解锁时间

   ### 解锁态
   **不在此模块持久化**（解锁态只允许存在调用方的内存里）。
   ========================================================= */
(function () {
  'use strict';

  var KEY_PIN = 'ledger_v2_wallet_pin';
  var KEY_LOCK = 'ledger_v2_wallet_lock';

  var DEFAULT_ITERATIONS = 600000;   // ≥ 60 万，符合要求
  var SALT_BYTES = 16;
  var OUT_BITS = 256;                // 32 字节
  var VERSION = 1;
  var ALG = 'PBKDF2-HMAC-SHA-256';

  var LOCK_THRESHOLD = 5;            // 连续错 5 次开始锁定
  var LOCK_BASE_MS = 30 * 1000;      // 首次锁定 30 秒
  var LOCK_MAX_MS = 15 * 60 * 1000;  // 封顶 15 分钟

  /* ---------- 基础工具 ---------- */
  function cryptoOk() {
    return typeof crypto !== 'undefined' && crypto && crypto.subtle &&
      typeof crypto.getRandomValues === 'function';
  }

  function validPin(pin) {
    return typeof pin === 'string' && /^[0-9]{6}$/.test(pin);
  }

  function randBytes(n) {
    var b = new Uint8Array(n);
    crypto.getRandomValues(b);
    return b;
  }

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function bytesToB64(bytes) {
    var out = '', i, l = bytes.length;
    for (i = 0; i < l; i += 3) {
      var b0 = bytes[i], b1 = i + 1 < l ? bytes[i + 1] : 0, b2 = i + 2 < l ? bytes[i + 2] : 0;
      out += B64[b0 >> 2];
      out += B64[((b0 & 3) << 4) | (b1 >> 4)];
      out += (i + 1 < l) ? B64[((b1 & 15) << 2) | (b2 >> 6)] : '=';
      out += (i + 2 < l) ? B64[b2 & 63] : '=';
    }
    return out;
  }
  function b64ToBytes(s) {
    var clean = String(s).replace(/[^A-Za-z0-9+/]/g, '');
    var out = [], buffer = 0, bits = 0, i;
    for (i = 0; i < clean.length; i++) {
      buffer = (buffer << 6) | B64.indexOf(clean[i]);
      bits += 6;
      if (bits >= 8) { bits -= 8; out.push((buffer >> bits) & 0xff); }
    }
    return new Uint8Array(out);
  }

  /** 常量时间比较，避免时序侧信道 */
  function ctEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= (a[i] ^ b[i]);
    return diff === 0;
  }

  /* ---------- 存储 ---------- */
  function readJSON(k, fb) {
    try {
      var raw = localStorage.getItem(k);
      if (!raw) return fb;
      var v = JSON.parse(raw);
      return (v && typeof v === 'object') ? v : fb;
    } catch (e) { return fb; }
  }
  function writeJSON(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (e) { return false; }
  }

  function getMeta() { return readJSON(KEY_PIN, null); }
  function isConfigured() {
    var m = getMeta();
    return !!(m && typeof m.hash === 'string' && typeof m.salt === 'string' && m.hash && m.salt);
  }

  function readLock() {
    var s = readJSON(KEY_LOCK, null) || {};
    return {
      failCount: Number(s.failCount) > 0 ? Math.floor(Number(s.failCount)) : 0,
      lockedUntil: Number(s.lockedUntil) > 0 ? Number(s.lockedUntil) : 0
    };
  }
  function writeLock(s) { return writeJSON(KEY_LOCK, { failCount: s.failCount, lockedUntil: s.lockedUntil }); }
  function clearFailures() { writeLock({ failCount: 0, lockedUntil: 0 }); }

  /** 第 n 次连续失败对应的锁定时长（0 = 尚未需要锁定） */
  function lockoutMs(failCount) {
    if (failCount < LOCK_THRESHOLD) return 0;
    var step = failCount - LOCK_THRESHOLD;      // 0,1,2,...
    var ms = LOCK_BASE_MS * Math.pow(2, step);
    return Math.min(ms, LOCK_MAX_MS);
  }

  function lockState() {
    var s = readLock();
    var now = Date.now();
    var wait = s.lockedUntil > now ? (s.lockedUntil - now) : 0;
    return {
      configured: isConfigured(),
      failCount: s.failCount,
      lockedUntil: s.lockedUntil,
      waitMs: wait,
      remaining: wait > 0 ? 0 : Math.max(0, LOCK_THRESHOLD - s.failCount)
    };
  }

  /* ---------- 派生 ---------- */
  async function deriveBits(pin, saltBytes, iterations) {
    var enc = new TextEncoder();
    var key = await crypto.subtle.importKey(
      'raw', enc.encode(pin), { name: 'PBKDF2' }, false, ['deriveBits']
    );
    var bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: saltBytes, iterations: iterations, hash: 'SHA-256' },
      key, OUT_BITS
    );
    return new Uint8Array(bits);
  }

  /** 内部：用当前算法把一个 PIN 写成元数据（新随机盐）。写盘失败返回 false */
  async function storePin(pin) {
    var salt = randBytes(SALT_BYTES);
    var iterations = WalletLock.ITERATIONS || DEFAULT_ITERATIONS;
    var hash = await deriveBits(pin, salt, iterations);
    var now = Date.now();
    var meta = {
      v: VERSION, alg: ALG, iterations: iterations,
      salt: bytesToB64(salt), hash: bytesToB64(hash),
      createdAt: now, updatedAt: now
    };
    return writeJSON(KEY_PIN, meta);
  }

  /* ---------- 公开 API ---------- */
  var WalletLock = {
    KEY_PIN: KEY_PIN,
    KEY_LOCK: KEY_LOCK,
    ITERATIONS: DEFAULT_ITERATIONS,
    ALG: ALG,
    VERSION: VERSION,
    LOCK_THRESHOLD: LOCK_THRESHOLD,

    cryptoOk: cryptoOk,
    isConfigured: isConfigured,
    getMeta: getMeta,
    lockState: lockState,
    lockoutMs: lockoutMs,
    _bytesToB64: bytesToB64,
    _b64ToBytes: b64ToBytes,
    _ctEqual: ctEqual,
    _validPin: validPin,

    /** 首次设置。已配置则拒绝（必须走 change/reset） */
    async setup(pin) {
      if (!cryptoOk()) return { ok: false, error: 'crypto-unavailable' };
      if (!validPin(pin)) return { ok: false, error: 'invalid-format' };
      if (isConfigured()) return { ok: false, error: 'already-configured' };
      var ok = await storePin(pin);
      if (!ok) return { ok: false, error: 'storage-failed' };
      clearFailures();
      return { ok: true };
    },

    /** 校验。错误计数 + 锁定策略都在这里 */
    async verify(pin) {
      if (!cryptoOk()) return { ok: false, error: 'crypto-unavailable' };
      if (!isConfigured()) return { ok: false, error: 'not-configured' };
      // 格式不对不计入失败（避免用户误触数字键盘造成锁定）
      if (!validPin(pin)) return { ok: false, error: 'invalid-format' };

      var s = readLock();
      var now = Date.now();
      if (s.lockedUntil > now) {
        return { ok: false, error: 'locked', waitMs: s.lockedUntil - now, lockedUntil: s.lockedUntil };
      }
      // 锁定到期后重置「本轮」计数，但保留累计以继续升级？
      // 采用：到期即把 failCount 归零重新计数（避免长期永久惩罚），
      // 但若再次连错 5 次仍按阈值锁定。
      if (s.lockedUntil && s.lockedUntil <= now) { s.failCount = 0; s.lockedUntil = 0; }

      var meta = getMeta();
      var salt = b64ToBytes(meta.salt);
      var expect = b64ToBytes(meta.hash);
      var got;
      try {
        got = await deriveBits(pin, salt, meta.iterations || DEFAULT_ITERATIONS);
      } catch (e) {
        return { ok: false, error: 'crypto-unavailable' };
      }
      if (ctEqual(got, expect)) {
        clearFailures();
        return { ok: true };
      }

      s.failCount = (s.failCount || 0) + 1;
      var ms = lockoutMs(s.failCount);
      if (ms > 0) s.lockedUntil = Date.now() + ms;
      writeLock(s);
      var out = {
        ok: false, error: 'wrong-pin',
        failCount: s.failCount,
        remaining: Math.max(0, LOCK_THRESHOLD - s.failCount)
      };
      if (s.lockedUntil > Date.now()) { out.error = 'locked'; out.waitMs = s.lockedUntil - Date.now(); out.lockedUntil = s.lockedUntil; }
      return out;
    },

    /** 修改：先验旧，再写新（新盐 + 新派生） */
    async change(oldPin, newPin) {
      if (!cryptoOk()) return { ok: false, error: 'crypto-unavailable' };
      if (!isConfigured()) return { ok: false, error: 'not-configured' };
      if (!validPin(newPin)) return { ok: false, error: 'invalid-format' };
      var v = await this.verify(oldPin);
      if (!v.ok) return { ok: false, error: v.error === 'wrong-pin' ? 'old-wrong' : v.error, verify: v };
      var ok = await storePin(newPin);
      if (!ok) return { ok: false, error: 'storage-failed' };
      clearFailures();
      return { ok: true };
    },

    /** 忘记密码后重设：调用方必须已完成「明确二次确认」，本方法只做技术写入 */
    async resetWith(newPin) {
      if (!cryptoOk()) return { ok: false, error: 'crypto-unavailable' };
      if (!validPin(newPin)) return { ok: false, error: 'invalid-format' };
      var ok = await storePin(newPin);
      if (!ok) return { ok: false, error: 'storage-failed' };
      clearFailures();
      return { ok: true };
    },

    clearFailures: clearFailures,

    /** 测试用：指定派生参数做一致性/随机性验证（不改生产默认） */
    async _deriveForTest(pin, saltB64, iterations) {
      return bytesToB64(await deriveBits(pin, b64ToBytes(saltB64), iterations));
    }
  };

  if (typeof window !== 'undefined') window.WalletLock = WalletLock;
  if (typeof module !== 'undefined' && module.exports) module.exports = WalletLock;
})();
