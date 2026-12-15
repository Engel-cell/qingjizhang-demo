/* =========================================================
 * demo-seed-loader.js —— 仅公开演示版使用的数据注入引导
 * ---------------------------------------------------------
 * 职责：首次访问（或 demo-seed.json 指定的演示模式）时，把合成演示
 *       数据写入**当前浏览器 origin 的 localStorage**，不触碰任何
 *       开发工程 / 真实账本 / 远程服务。
 *
 * 设计要点：
 *   ① 同步 XHR 读取 ./data/demo-seed.json，确保在 js/store.js 之前完成；
 *   ② 只在 ledger_v2_records 键不存在时注入 —— 不覆盖访客后续操作；
 *   ③ 写入前清空所有 ledger_v2_* 键，避免与真实数据混用；
 *   ④ 强制 AI 默认关闭（不写 ai_key / ai_consent，保持未配置未授权）；
 *   ⑤ 任何失败都静默降级（不阻断页面加载），并在 window.__demoSeed 留状态。
 *
 * 本文件是演示隔离配置，不属于冻结生产源码。
 * ========================================================= */
(function () {
  'use strict';
  var STATUS = { applied: false, reason: 'pending', keys: 0 };
  try {
    // 已初始化过（无论访客怎么改）就不再注入，保证刷新后数据持久
    if (localStorage.getItem('ledger_v2_records') !== null) {
      STATUS.reason = 'already-initialized';
      window.__demoSeed = STATUS;
      return;
    }
    var xhr = new XMLHttpRequest();
    xhr.open('GET', './data/demo-seed.json', false); // 同步：必须在 store.js 之前
    xhr.send(null);
    if (xhr.status !== 200 && xhr.status !== 0) throw new Error('seed-http-' + xhr.status);
    var payload = JSON.parse(xhr.responseText);
    var seed = payload.localStorage || {};
    // 清空既有 ledger_v2_* 键，确保访客环境与真实数据完全隔离
    var toRemove = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf('ledger_v2_') === 0) toRemove.push(k);
    }
    toRemove.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    // 只写合成数据键；显式不写 ai_key / ai_consent / ai_conn（AI 保持未配置未授权）
    Object.keys(seed).forEach(function (k) {
      if (k.indexOf('ledger_v2_') !== 0) return;
      if (k === 'ledger_v2_ai_key' || k === 'ledger_v2_ai_consent' || k === 'ledger_v2_ai_conn') return;
      try { localStorage.setItem(k, seed[k]); STATUS.keys++; } catch (e) {}
    });
    STATUS.applied = STATUS.keys > 0;
    STATUS.reason = STATUS.applied ? 'seeded' : 'no-keys';
  } catch (e) {
    STATUS.reason = 'error:' + (e && e.message ? e.message : 'unknown');
  }
  window.__demoSeed = STATUS;
})();
