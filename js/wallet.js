/* =========================================================
   wallet.js —— 「我的钱包」纯计算逻辑（零 DOM / 零存储）
   ---------------------------------------------------------
   本模块**只做计算**，不读 localStorage、不碰 DOM、不 import 任何模块。
   所有函数都是纯函数：同样的 (accounts, records) 进来，同样的结果出去。

   ### 符号约定（与 Phase 3 测试矩阵锁定一致，不得微调）
   · `openingBalance` 与返回的余额**一律是正数绝对值**；
     资产 / 负债的语义由账户的 `kind` 决定，不在存储层用负号。
   · 资产总额 = Σ 资产账户余额（正数，表示实际拥有）
   · 负债总额 = Σ 负债账户余额（正数，表示实际欠款）
   · 净资产   = 资产总额 − 负债总额（显式相减，绝不重复取负）

   ### 余额单一来源
   当前余额 = openingBalance + Σ(关联流水的影响)。
   **不维护任何余额快照字段** —— 从根上排除「创建时扣一次、
   显示时再减一次」的双扣，也保证编辑 / 删除流水后余额自动正确。

   ### 流水影响规则
   | type      | 记到 asset 账户        | 记到 debt 账户         |
   |-----------|-----------------------|-----------------------|
   | expense   | 余额 −amount          | 欠款 +amount          |
   | income    | 余额 +amount          | 欠款 −amount          |
   | transfer  | from −amount / to +amount（不按 kind 反转；契约限定 asset↔asset） |
   | repay     | from −amount / to −amount（不按 kind 反转；契约限定 asset→debt） |
   ========================================================= */
(function () {
  'use strict';

  /** 两位小数归一。每步都归一，避免 0.1+0.2 类漂移累积。 */
  function round2(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100) / 100;
  }

  /** 一笔流水对指定账户的影响量（0 = 无关） */
  function deltaOf(rec, accId, isDebt) {
    if (!rec || !accId) return 0;
    const amt = round2(rec.amount);
    if (!amt) return 0;

    if (rec.type === 'expense' || rec.type === 'income') {
      if (rec.accountId !== accId) return 0;
      // 资产：支出减、收入加；负债语义相反（欠款）
      const d = (rec.type === 'income') ? amt : -amt;
      return isDebt ? -d : d;
    }
    if (rec.type === 'transfer') {
      if (rec.fromAccountId === accId) return -amt;
      if (rec.toAccountId === accId) return amt;
      return 0;
    }
    if (rec.type === 'repay') {
      // 现金来源减、负债目标也减（还掉多少欠款就少多少）
      if (rec.fromAccountId === accId) return -amt;
      if (rec.toAccountId === accId) return -amt;
      return 0;
    }
    return 0;
  }

  /**
   * 单个账户的当前余额（正数绝对值）。
   * @param {object} acc  账户对象（至少含 id / kind / openingBalance）
   * @param {Array}  recs 全量流水
   * @returns {number}
   */
  function balanceOf(acc, recs) {
    if (!acc || !acc.id) return 0;
    const isDebt = acc.kind === 'debt';
    let v = round2(acc.openingBalance);
    const list = recs || [];
    for (let i = 0; i < list.length; i++) {
      v = round2(v + deltaOf(list[i], acc.id, isDebt));
    }
    return v;
  }

  /**
   * 汇总：资产总额 / 负债总额 / 净资产。
   *
   * 停用（archived）账户**仍然计入** —— 钱不会因为停用而消失，
   * 只是不再接受新流水；UI 层可自行分组展示。
   *
   * @param {Array} accounts
   * @param {Array} recs
   * @returns {{asset:number, debt:number, net:number}}
   */
  function totals(accounts, recs) {
    let asset = 0, debt = 0;
    const list = accounts || [];
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a || !a.id) continue;
      const v = balanceOf(a, recs);
      if (a.kind === 'debt') debt = round2(debt + v);
      else asset = round2(asset + v);
    }
    return { asset: round2(asset), debt: round2(debt), net: round2(asset - debt) };
  }

  const Wallet = {
    round2: round2,
    deltaOf: deltaOf,
    balanceOf: balanceOf,
    totals: totals
  };

  if (typeof window !== 'undefined') window.Wallet = Wallet;
  if (typeof module !== 'undefined' && module.exports) module.exports = Wallet;
})();
