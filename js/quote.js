/* =========================================================
   quote.js —— 每日名言 / 经典句子（首页左上角跑马灯）
   ---------------------------------------------------------
   定位：一条紧凑的**单行**跑马灯，装饰性元素（引号 + 书签），
        不是卡片，不占据额外视觉重量。

   严格约束（与本次变更要求一一对应）：
     · **不写 localStorage**：暂停状态只存在内存里，刷新后回到自动滚动。
       （要求「不新增 localStorage key」，所以这里故意不做持久化。）
     · **不碰记账数据结构**：不 import / 不调用 Store，不读不写任何业务 key，
       因此备份格式、导出结构完全不受影响。
     · 不联网、不用外部字体、不引第三方包（零依赖，纯原生 JS + CSS 动画）。
     · 选句以**设备本地日期**为准：同一天刷新/重开恒定，跨天自动切换。

   对外只挂一个全局 Quote，方法均为**纯函数**便于单测。
   ========================================================= */
(function () {
  'use strict';

  /* =======================================================
     1. 句子数据
     -------------------------------------------------------
     ⚠️ 出处纪律：凡**不能确证**作者/出处的，一律写「佚名」，
        绝不为了「看起来有名」而编造作者。
        下面每条都按「可核验」标准收录：古籍名篇取其通行篇名。
     ======================================================= */
  const QUOTES = [
    /* ---- 哲思 ---- */
    { t: '路漫漫其修远兮，吾将上下而求索。', a: '屈原《离骚》' },
    { t: '不积跬步，无以至千里；不积小流，无以成江海。', a: '荀子《劝学》' },
    { t: '锲而不舍，金石可镂。', a: '荀子《劝学》' },
    { t: '千里之行，始于足下。', a: '老子《道德经》' },
    { t: '上善若水，水善利万物而不争。', a: '老子《道德经》' },
    { t: '天行健，君子以自强不息。', a: '《周易·乾卦》' },
    { t: '生于忧患，死于安乐。', a: '孟子《告子下》' },
    { t: '穷则独善其身，达则兼济天下。', a: '孟子《尽心上》' },
    { t: '行百里者半九十。', a: '《战国策·秦策五》' },
    { t: '非淡泊无以明志，非宁静无以致远。', a: '诸葛亮《诫子书》' },
    { t: '苟日新，日日新，又日新。', a: '《礼记·大学》引汤之盘铭' },

    /* ---- 文学经典句子 ---- */
    { t: '山重水复疑无路，柳暗花明又一村。', a: '陆游《游山西村》' },
    { t: '会当凌绝顶，一览众山小。', a: '杜甫《望岳》' },
    { t: '长风破浪会有时，直挂云帆济沧海。', a: '李白《行路难》' },
    { t: '先天下之忧而忧，后天下之乐而乐。', a: '范仲淹《岳阳楼记》' },
    { t: '读书破万卷，下笔如有神。', a: '杜甫《奉赠韦左丞丈二十二韵》' },
    { t: '落红不是无情物，化作春泥更护花。', a: '龚自珍《己亥杂诗》' },
    { t: '落霞与孤鹜齐飞，秋水共长天一色。', a: '王勃《滕王阁序》' },
    { t: '疏影横斜水清浅，暗香浮动月黄昏。', a: '林逋《山园小梅》' },
    { t: '人生若只如初见，何事秋风悲画扇。', a: '纳兰性德《木兰花·拟古决绝词柬友》' },
    { t: '莫愁前路无知己，天下谁人不识君。', a: '高适《别董大》' },
    { t: '老骥伏枥，志在千里；烈士暮年，壮心不已。', a: '曹操《龟虽寿》' },

    /* ---- 论语（学习 / 修身） ---- */
    { t: '学而不思则罔，思而不学则殆。', a: '《论语·为政》' },
    { t: '知之者不如好之者，好之者不如乐之者。', a: '《论语·雍也》' },
    { t: '三人行，必有我师焉。', a: '《论语·述而》' },
    { t: '学而不厌，诲人不倦。', a: '《论语·述而》' },
    { t: '温故而知新，可以为师矣。', a: '《论语·为政》' },
    { t: '知之为知之，不知为不知，是知也。', a: '《论语·为政》' },
    { t: '欲速则不达，见小利则大事不成。', a: '《论语·子路》' },
    { t: '岁寒，然后知松柏之后凋也。', a: '《论语·子罕》' },
    { t: '不义而富且贵，于我如浮云。', a: '《论语·述而》' },

    /* ---- 学习成长 / 传统谚语（作者不可考） ---- */
    { t: '玉不琢，不成器；人不学，不知道。', a: '《礼记·学记》' },
    { t: '少壮不努力，老大徒伤悲。', a: '汉乐府《长歌行》' },
    { t: '纸上得来终觉浅，绝知此事要躬行。', a: '陆游《冬夜读书示子聿》' },
    { t: '问渠那得清如许？为有源头活水来。', a: '朱熹《观书有感》' },
    { t: '宝剑锋从磨砺出，梅花香自苦寒来。', a: '佚名（出处待考）' },
    { t: '一寸光阴一寸金，寸金难买寸光阴。', a: '佚名（出处待考）' },
    /* ---- 当代 · 雷军（年度演讲 / 公开访谈，出处均已核实） ---- */
    { t: '永远相信美好的事情即将发生。', a: '雷军 · 2022年度演讲' },
    { t: '人因梦想而伟大，又因坚持梦想而成长。', a: '雷军 · 2023年度演讲《成长》' },
    { t: '只有脚踏实地的成长，才有足够的自信、勇气与决心，去迎接所有未知的挑战。', a: '雷军 · 2023年度演讲《成长》' },
    { t: '人生是一场马拉松，一时的成败得失都不是那么重要；所有的人生难题，都将在成长中找到答案。', a: '雷军 · 2023年度演讲《成长》' },
    { t: '99%的问题，都有标准答案，找个懂的人问问。', a: '雷军 · 2023年度演讲《成长》' },
    { t: '知识不全是线性的，大部分是网状的。前面看不懂，跳过去没关系；等后面看懂了，反过来可能就能看懂前面的。', a: '雷军 · 2023年度演讲《成长》' },
    { t: '一个人可能走得更快，但一群人走，才能走得更远。', a: '金山谚语 · 雷军 2023年度演讲引述' },
    { t: '勇气，并非没有恐惧，而是面对恐惧，依然坚定不移。', a: '雷军 · 2024年度演讲《勇气》' },
    { t: '任何人成功，在任何领域都需要一万个小时的苦练。', a: '雷军 · 2015年潘谈会' },
    { t: '你经历的所有的挫折和失败，甚至那些看似毫无意义、消磨时间的事情，都将成为你最宝贵的财富。', a: '雷军 · 2022年度演讲' },
    /* ---- 当代 · 稻盛和夫 / 乔布斯 / 芒格（出处均已核实） ---- */
    { t: '人生·工作的结果 = 思维方式 × 热情 × 能力。', a: '稻盛和夫《活法》' },
    { t: '心想才能事成。', a: '稻盛和夫' },
    { t: '求知若饥，虚心若愚。', a: '《全球概览》停刊号 · 乔布斯 2005 演讲引述' },
    { t: '你无法向前连点成线，只能向后连。', a: '乔布斯 · 2005斯坦福演讲' },
    { t: '最重要的是，要有勇气追随你的内心和直觉。', a: '乔布斯 · 2005斯坦福演讲' },
    { t: '反过来想，总是反过来想。', a: '雅可比 · 芒格 1986哈佛演讲引述' }
  ];

  /* =======================================================
     2. 日期工具（全部基于**本地**日历日期）
     ======================================================= */
  function pad2(n) { return String(n).padStart(2, '0'); }

  /** 本地日期键 'YYYY-MM-DD' */
  function dateKey(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /** 本地日期 → 距 1970-01-01 的整数天数。
      用 Date.UTC(本地Y,本地M,本地D) 计算 → 与设备时区无关地得到稳定天数，
      避免直接除本地时间戳时因夏令时/时区偏移产生 ±1 天漂移。 */
  function dayNumber(d) {
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
  }

  /* =======================================================
     3. 每日选句（确定性）
     ======================================================= */
  /** 该日期落在第几句上；空数据返回 -1 */
  function indexOf(d) {
    const n = QUOTES.length;
    if (!n) return -1;
    const i = dayNumber(d) % n;
    return i < 0 ? i + n : i;          // 兼容 1970 年之前的负数
  }

  /** 取某天的句子（默认今天） */
  function pick(d) {
    const dt = d || new Date();
    const i = indexOf(dt);
    if (i < 0) return null;
    const q = QUOTES[i];
    return { index: i, text: q.t, author: q.a, total: QUOTES.length, key: dateKey(dt) };
  }

  /** 渲染用整句：无作者时只给正文（边界情况） */
  function format(q) {
    if (!q) return '';
    const body = '「' + q.text + '」';
    return q.author ? body + '——' + q.author : body;
  }

  /* =======================================================
     4. DOM 渲染 + 动画控制
     -------------------------------------------------------
     关键设计：
       · 只有**溢出**时才克隆一份文本做无缝循环（克隆件 aria-hidden，
         屏幕阅读器仍只读一次）。
       · 幂等：同一天且文本未变则不动 DOM，避免每次回首页动画重启。
       · prefers-reduced-motion：不仅 CSS 层面停动画，
         还要**去掉克隆件 + 允许换行**，保证整句完整可读（见 CSS 区块）。
     ======================================================= */

  const SPEED = 42;   // 滚动速度 px/s
  const GAP   = 46;   // 两份文本之间的空隙 px

  let userPaused = false;   // 手动暂停（点击，仅内存）
  let pageHidden = false;   // 页面在后台
  let focusHeld  = false;   // 键盘焦点停在跑马灯上
  let hoverHeld  = false;   // 鼠标悬停（peek：移上来先让人读完）
  let timer = null;

  function reduced() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return false; }
  }

  function els() {
    return {
      bar:   document.getElementById('quoteBar'),
      vp:    document.getElementById('quoteViewport'),
      track: document.getElementById('quoteTrack'),
      text:  document.getElementById('quoteText')
    };
  }

  /** 只保留首个文本节点，清掉克隆件 */
  function clearDup(track) {
    while (track.children.length > 1) track.removeChild(track.lastChild);
  }

  /** 量一次宽度，决定是否滚动 */
  function measure(e) {
    clearDup(e.track);
    e.track.style.removeProperty('--qbar-dist');
    e.track.style.removeProperty('--qbar-dur');
    e.track.classList.remove('is-scrolling');

    requestAnimationFrame(function () {
      const tw = e.text.getBoundingClientRect().width;
      const vw = e.vp.clientWidth;
      if (!(tw > vw + 1)) return;                 // 短句：不滚也能读完

      // 克隆件用 cloneNode 深拷贝，保留「正文 / 作者」两段的样式区分；
      // 必须去掉 id，否则 DOM 里会出现两个 #quoteText。
      const dup = e.text.cloneNode(true);
      dup.removeAttribute('id');
      dup.classList.add('qbar__text--dup');
      dup.setAttribute('aria-hidden', 'true');     // 阅读器不重复
      e.track.appendChild(dup);

      const dist = tw + GAP;
      const dur  = Math.max(8, dist / SPEED);      // 长句更久，但恒定速度
      e.track.style.setProperty('--qbar-dist', (-dist) + 'px');
      e.track.style.setProperty('--qbar-dur', dur.toFixed(2) + 's');
      if (!reduced()) e.track.classList.add('is-scrolling');
    });
  }

  /** 渲染（幂等）。返回当天的句子对象。 */
  function render() {
    const e = els();
    if (!e.bar || !e.vp || !e.track || !e.text) return null;
    const q = pick(new Date());
    if (!q) { e.bar.hidden = true; return null; }

    const s = format(q);
    // 幂等守护：同日同文 → 不重排、不重启动画
    if (e.track.dataset.key === q.key && e.text.textContent === s) return q;

    // 正文与作者拆成两个 span，作者走 --theme-text-muted 弱化。
    // textContent 仍与 format() 完全一致 ⇒ 既有断言、可访问名都不受影响。
    e.text.textContent = '';
    const body = document.createElement('span');
    body.className = 'qbar__body';
    body.textContent = '「' + q.text + '」';
    e.text.appendChild(body);
    if (q.author) {
      const src = document.createElement('span');
      src.className = 'qbar__src';
      src.textContent = '——' + q.author;
      e.text.appendChild(src);
    }
    e.track.dataset.key = q.key;
    e.bar.hidden = false;
    measure(e);
    return q;
  }

  /** 暂停状态 = 手动暂停 | 页面在后台 | 键盘焦点停留 | 鼠标悬停 | 系统要求减少动效
   *  ---------------------------------------------------------------------------
   *  ⚠️ 真实缺陷修复（2026-10-26 Phase 4.5B / Bug B-1、B-2）：
   *     悬停此前写在 CSS 里（.qbar:hover），焦点与此处的 userPaused 并列 OR。
   *     结果「点了继续」之后：① 这一次点击本身让按钮拿到焦点 → focusHeld 一直是
   *     true 且再不解除；② CSS 的 :hover 也一直压着（触屏是 sticky hover，永远不
   *     解除）。两者联手把跑马灯死死按在暂停态 ⇒ **点了继续其实还在暂停**。
   *     现在 hover / focus 全部收归 JS 状态，由 setPaused() 在用户显式「继续」
   *     时一并清零 —— 用户意图是唯一真值，临时原因不得盖过它。
   */
  function applyPause() {
    const e = els();
    if (!e.track) return;
    if (userPaused || pageHidden || focusHeld || hoverHeld || reduced()) e.track.classList.add('is-paused');
    else e.track.classList.remove('is-paused');
  }

  function setPaused(v) {
    userPaused = !!v;
    // 用户显式按下「继续」：这一次交互带来的悬停 / 焦点停留必须同时作废，
    // 否则刚解除 userPaused 就被它们压回暂停（Bug B-1 / B-2 的根治点）。
    // 之后鼠标移开再移回来仍会暂停 —— peek 功能完整保留，没有砍。
    if (!userPaused) { hoverHeld = false; focusHeld = false; }
    const btn = document.getElementById('quoteBarBtn');
    if (btn) {
      btn.setAttribute('aria-pressed', userPaused ? 'true' : 'false');
      btn.setAttribute('title', userPaused ? '已暂停 · 点击继续滚动' : '每日名言 · 点击暂停 / 继续');
    }
    // 字形跟随状态：未暂停显示「可暂停」，已暂停显示「可继续」。
    // （此前字形是 HTML 里写死的 ⏸，暂停后也不变，辨识度无从谈起。）
    const st = document.getElementById('quoteState');
    if (st) st.textContent = userPaused ? '▶' : '⏸';
    applyPause();
  }

  function toggle() { setPaused(!userPaused); }

  /** 绑定事件（只跑一次） */
  let bound = false;
  function bind() {
    if (bound) return;
    const e = els();
    if (!e.bar) return;
    bound = true;

    // 点击跑马灯本体 = 暂停 / 继续
    e.bar.addEventListener('click', function (ev) { ev.preventDefault(); toggle(); });

    // 键盘：空格 / 回车 原生 button 自带 click；这里额外保证焦点停留时暂停
    e.bar.addEventListener('focusin', function () { focusHeld = true; applyPause(); });
    e.bar.addEventListener('focusout', function () { focusHeld = false; applyPause(); });

    // 悬停暂停（peek）改由 JS 托管 —— 见 applyPause() 里的缺陷说明：
    // 留在 CSS 里就无法被「点击继续」覆盖，触屏上会永久卡住。
    //
    // ⚠️ 真实缺陷修复（2026-10-26 / Bug B-5，用户实测「点暂停 / 继续没反应」）：
    //     **必须用 pointerenter + pointerType，不能用 mouseenter。**
    //     触屏设备根本没有「悬停」这个概念，浏览器在 touchend 之后会**伪造**一整套
    //     鼠标事件（mouseover → mouseenter → … → click），而 mouseenter 与 click 的
    //     先后顺序并不保证。一旦伪造的 mouseenter 落在 click 之后：
    //        第 2 次 tap → click 里 setPaused(false) 清掉 hoverHeld、恢复滚动
    //                    → 紧接着伪造的 mouseenter 又把 hoverHeld 置回 true
    //                    → 动画立刻被压回 paused
    //     表象就是「符号已经变成 ▶、aria-pressed 也已是 false，可它就是不动」——
    //     用户唯一能察觉的，就是「继续」失灵（第 1 次 tap 暂停无论顺序都成立）。
    //     pointerType 能分辨真实指针来源：'mouse' 是鼠标，'touch' / 'pen' 是触屏与手写笔。
    //     只有 'mouse' 才允许 peek；触屏点按交给 click 处理，不参与悬停判定。
    if (typeof window.PointerEvent === 'function') {
      e.bar.addEventListener('pointerenter', function (ev) {
        if (ev.pointerType && ev.pointerType !== 'mouse') return;   // 触屏/手写笔：无悬停语义
        hoverHeld = true; applyPause();
      });
      e.bar.addEventListener('pointerleave', function (ev) {
        if (ev.pointerType && ev.pointerType !== 'mouse') return;
        hoverHeld = false; applyPause();
      });
    } else {
      // 老 WebView 兜底：没有 PointerEvent 时才退回 mouse 事件
      e.bar.addEventListener('mouseenter', function () { hoverHeld = true; applyPause(); });
      e.bar.addEventListener('mouseleave', function () { hoverHeld = false; applyPause(); });
    }

    // 页面切后台 → 停；回到前台 → 补一次渲染（可能已跨天）
    document.addEventListener('visibilitychange', function () {
      pageHidden = !!document.hidden;
      if (!pageHidden) render();
      applyPause();
    });

    // 系统「减少动效」偏好变化 → 重新量一次
    try {
      if (window.matchMedia) {
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        const onChange = function () { render(); applyPause(); };
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else if (mq.addListener) mq.addListener(onChange);
      }
    } catch (e) { /* 老浏览器忽略 */ }

    // 每分钟对一次日期：处理「开着页面过午夜」
    timer = setInterval(render, 60000);

    // 视口变化（分屏 / 横竖屏旋转 / 桌面窗口缩放）→ 重新量宽度。
    // ⚠️ 真实缺陷（2026-10-23 UI 回归抓到）：此前只在地球日/分钟 tick 时量，
    //    窄句在宽视口不溢出 → 切窄后**滚动状态停留在旧宽度**，长句被裁掉读不全。
    //    render() 幂等不会重排，所以这里直接走 measure()。
    let resizeTimer = null;
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('resize', function () {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () {
          const e2 = els();
          if (e2.bar && !e2.bar.hidden) measure(e2);
        }, 150);
      });
    }
  }

  /** 挂载：渲染 + 绑定。app.js 里调一次即可。 */
  function mount() {
    const r = render();
    bind();
    return r;
  }

  const Quote = {
    QUOTES: QUOTES,
    pad2: pad2,
    dateKey: dateKey,
    dayNumber: dayNumber,
    indexOf: indexOf,
    pick: pick,
    format: format,
    render: render,
    mount: mount,
    setPaused: setPaused,
    toggle: toggle,
    isPaused: function () { return userPaused; }
  };

  if (typeof window !== 'undefined') window.Quote = Quote;
  if (typeof module !== 'undefined' && module.exports) module.exports = Quote;
})();
