/* =========================================================
   wallet2-core.js —— Wallet 2.0 纯计算核心（零 DOM / 零存储 / 零依赖）
   ---------------------------------------------------------
   ⚠️ 与旧 wallet.js 完全无关：旧文件是 Account 资产负债计算器
      （window.Wallet），本文件是真实资产钱包（window.Wallet2）。

   符号约定（与 test/wallet-core.test.js 锁定，不得微调）：
   · currentBalance = openingBalance + Σ(record 联动) + Σ(wallet.flows.amount)
     —— 无余额快照字段；编辑/删除/改绑/解绑后余额自动正确。
   · 总资产 = Σ enabled 钱包余额（不含 Account / Savings / Budget）。
   · 金额两位小数 round2，每步归一，避免 0.1+0.2 漂移。
   ========================================================= */
(function () {
  'use strict';

  function round2(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100) / 100;
  }

  /* ---------- 目录（数据驱动，可扩展，非不可变硬编码） ---------- */
  const WALLET_TYPES = [
    { id: 'wechat', name: '微信', icon: '💬', color: '#12a971' },
    { id: 'alipay', name: '支付宝', icon: '🅰', color: '#2f6df6' },
    { id: 'bank', name: '银行卡', icon: '🏦', color: '#5c6bc0' },
    { id: 'cash', name: '现金', icon: '💵', color: '#12a971' },
    { id: 'campus', name: '校园卡', icon: '🪪', color: '#f0b429' },
    { id: 'digital', name: '数字人民币', icon: '₿', color: '#e5533d' },
    { id: 'other', name: '其他', icon: '👛', color: '#8d6e63' }
  ];

  /* 常见银行目录。provider 只是建议值，用户可自定义 name / provider。 */
  const BANKS = [
    { id: 'icbc',     name: '中国工商银行', short: '工行',   color: '#c62828' },
    { id: 'ccb',      name: '中国建设银行', short: '建行',   color: '#1565c0' },
    { id: 'boc',      name: '中国银行',     short: '中行',   color: '#d32f2f' },
    { id: 'abc',      name: '中国农业银行', short: '农行',   color: '#2e7d32' },
    { id: 'bocom',    name: '交通银行',     short: '交行',   color: '#1565c0' },
    { id: 'cmb',      name: '招商银行',     short: '招行',   color: '#d81b60' },
    { id: 'psbc',     name: '中国邮政储蓄银行', short: '邮储', color: '#2e7d32' },
    { id: 'cib',      name: '兴业银行',     short: '兴业',   color: '#ad1457' },
    { id: 'spdb',     name: '浦发银行',     short: '浦发',   color: '#283593' },
    { id: 'citic',    name: '中信银行',     short: '中信',   color: '#c62828' },
    { id: 'cmbc',     name: '中国民生银行', short: '民生',   color: '#6a1b9a' },
    { id: 'ceb',      name: '光大银行',     short: '光大',   color: '#00838f' },
    { id: 'pab',      name: '平安银行',     short: '平安',   color: '#ef6c00' },
    { id: 'hxb',      name: '华夏银行',     short: '华夏',   color: '#b71c1c' },
    { id: 'gbb',      name: '广发银行',     short: '广发',   color: '#c62828' }
  ];

  function typeInfo(id) {
    return WALLET_TYPES.find(x => x.id === id) || WALLET_TYPES[WALLET_TYPES.length - 1];
  }
  function bankInfo(id) {
    return BANKS.find(x => x.id === id) || null;
  }

  /* ---------- 单项影响 ---------- */
  /** 一笔记账对指定钱包的余额影响；无 walletId 或不匹配 -> 0 */
  function deltaOfRecord(rec, walletId) {
    if (!rec || !walletId || rec.walletId !== walletId) return 0;
    const amt = round2(rec.amount);
    if (!amt) return 0;
    if (rec.type === 'expense') return -amt;
    if (rec.type === 'income') return amt;
    return 0; // transfer / repay / 其他类型不联动钱包
  }

  /** 一条钱包 flow（转账/调整）的余额影响；flow.amount 已是带符号的 delta */
  function deltaOfFlow(flow, walletId) {
    if (!flow || !walletId || flow.walletId !== walletId) return 0;
    return round2(flow.amount);
  }

  /* ---------- 余额 ---------- */
  /** 单个钱包当前余额（无快照字段，现算） */
  function balanceOf(wallet, records) {
    if (!wallet || !wallet.id) return 0;
    let v = round2(wallet.openingBalance);
    const recs = records || [];
    for (let i = 0; i < recs.length; i++) v = round2(v + deltaOfRecord(recs[i], wallet.id));
    const flows = wallet.flows || [];
    for (let j = 0; j < flows.length; j++) v = round2(v + deltaOfFlow(flows[j], wallet.id));
    return v;
  }

  /** 总资产 = Σ 启用钱包余额（不含 Account/Savings/Budget） */
  function totalAssets(wallets, records) {
    let total = 0;
    const list = wallets || [];
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (!w || w.enabled === false) continue;
      total = round2(total + balanceOf(w, records));
    }
    return total;
  }

  /* ---------- Phase4 资金用途分类 ----------
     · 用途（purposeCategory）与账户类型（type）是两个独立维度，不得混用。
     · 默认四类；数据驱动可扩展，不写死枚举到计算逻辑里。
     · 分类余额 = Σ 该用途下启用钱包 balanceOf（实时，无快照）。
     · 恒等式：Σ 分类余额 = Σ 钱包余额 = totalAssets（每个钱包恰属一个用途）。 */
  const PURPOSE_CATEGORIES = [
    { key: '生活费', name: '生活费' },
    { key: '存款', name: '存款' },
    { key: '应急储备', name: '应急储备' },
    { key: '其他', name: '其他' }
  ];

  /** 钱包用途；旧钱包无字段 → 「其他」（读时兜底，不制造资金变更） */
  function purposeOf(wallet) {
    if (!wallet) return '其他';
    const p = wallet.purposeCategory;
    return (typeof p === 'string' && p.trim()) ? p.trim() : '其他';
  }

  /** 按用途汇总余额。返回 [{key,name,balance,ratio,count,wallets:[{wallet,balance}]}]
     只统计 enabled 钱包；空分类不返回（balance=0 的跳过）；ratio=分类余额/总资产。 */
  function purposeTotals(wallets, records) {
    const list = wallets || [];
    const total = totalAssets(list, records);
    const groups = new Map();
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (!w || w.enabled === false) continue;
      const key = purposeOf(w);
      const bal = balanceOf(w, records);
      if (!groups.has(key)) groups.set(key, { key: key, balance: 0, wallets: [] });
      const g = groups.get(key);
      g.balance = round2(g.balance + bal);
      g.wallets.push({ wallet: w, balance: bal });
    }
    const meta = {};
    PURPOSE_CATEGORIES.forEach(c => { meta[c.key] = c.name; });
    const out = [];
    groups.forEach((g, key) => {
      out.push({
        key: key,
        name: meta[key] || key,
        balance: g.balance,
        ratio: total > 0 ? round2(g.balance / total * 10000) / 100 : 0, // 百分比两位小数
        count: g.wallets.length,
        wallets: g.wallets
      });
    });
    // 已知分类排前（按默认顺序），自定义分类排后（按 key 字典序）
    const order = {}; PURPOSE_CATEGORIES.forEach((c, i) => { order[c.key] = i; });
    out.sort((a, b) => {
      const oa = order[a.key] === undefined ? 999 : order[a.key];
      const ob = order[b.key] === undefined ? 999 : order[b.key];
      return oa - ob || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    });
    return out;
  }

  /** 钱包是否仍有绑定（记录或 flow）—— 删除保护用 */
  function hasLinks(wallet, records) {
    if (!wallet) return false;
    if ((wallet.flows || []).length > 0) return true;
    const recs = records || [];
    for (let i = 0; i < recs.length; i++) {
      if (recs[i] && recs[i].walletId === wallet.id) return true;
    }
    return false;
  }

  /** 绑定记录条数（删除提示用） */
  function linkedCount(wallet, records) {
    if (!wallet) return 0;
    let n = 0;
    const recs = records || [];
    for (let i = 0; i < recs.length; i++) if (recs[i] && recs[i].walletId === wallet.id) n++;
    return n;
  }

  /* ---------- 钱包流水（三类来源合并，按时间倒序） ---------- */
  /**
   * @returns {Array<{id,date,createdAt,source,label,delta,peerName}>}
   *   source: 'record' | 'transfer' | 'adjust'
   */
  function statement(wallet, records) {
    if (!wallet) return [];
    const out = [];
    const recs = records || [];
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      if (!r || r.walletId !== wallet.id) continue;
      if (r.type !== 'expense' && r.type !== 'income') continue;
      out.push({
        id: r.id, date: r.date || '', createdAt: r.createdAt || 0,
        source: 'record',
        label: r.note || (r.type === 'income' ? '收入' : '支出'),
        delta: deltaOfRecord(r, wallet.id),
        catId: r.catId || '', type: r.type
      });
    }
    const flows = wallet.flows || [];
    for (let j = 0; j < flows.length; j++) {
      const f = flows[j];
      out.push({
        id: f.id, date: f.date || '', createdAt: f.createdAt || j,
        source: f.kind === 'adjust' ? 'adjust' : 'transfer',
        label: f.kind === 'adjust'
          ? (f.note || '余额调整')
          : ((f.amount >= 0 ? '转入' : '转出') + (f.note ? ' · ' + f.note : '')),
        delta: round2(f.amount),
        transferId: f.transferId || '', peerId: f.peerId || ''
      });
    }
    out.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    return out;
  }

  /** 钱包卡片上的「最近」一行 */
  function lastActivity(wallet, records) {
    const st = statement(wallet, records);
    return st.length ? st[0] : null;
  }

  const Wallet2 = {
    round2, WALLET_TYPES, BANKS, typeInfo, bankInfo,
    deltaOfRecord, deltaOfFlow, balanceOf, totalAssets,
    hasLinks, linkedCount, statement, lastActivity,
    PURPOSE_CATEGORIES, purposeOf, purposeTotals
  };

  if (typeof window !== 'undefined') window.Wallet2 = Wallet2;
  if (typeof module !== 'undefined' && module.exports) module.exports = Wallet2;
})();
