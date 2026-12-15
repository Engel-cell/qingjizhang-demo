/* =========================================================
   charts.js —— 零依赖图表：环形图 + 柱状图（纯 SVG）
   ========================================================= */

const PALETTE = ['#2f6df6', '#12a971', '#ff7043', '#ab47bc', '#f0b429',
                 '#26a69a', '#ec407a', '#5c6bc0', '#8d6e63', '#90a4ae'];

/**
 * 图表里的文案翻译。
 *
 * charts.js 是纯 SVG 生成器，不该直接依赖 i18n 的全局状态 ——
 * 但 SVG 里的<text> 也必须跟着语言走。
 * 所以：有全局 t() 就用，没有就退回中文原文（Node 单测环境即如此）。
 */
function chText(s) {
  return (typeof t === 'function') ? t(s) : s;
}

/**
 * 环形图
 * @param {Array<{name:string,value:number,color?:string}>} data
 * @param {number} size  直径
 */
function donutChart(data, size = 168) {
  const total = data.reduce((s, d) => s + d.value, 0);
  const R = size / 2, stroke = 26, r = R - stroke / 2 - 2;
  const C = 2 * Math.PI * r;

  if (!total) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${R}" cy="${R}" r="${r}" fill="none" stroke="#eef0f4" stroke-width="${stroke}"/>
      <text x="${R}" y="${R + 5}" text-anchor="middle" font-size="13" fill="#b6bcc4">暂无数据</text>
    </svg>`;
  }

  let acc = 0;
  const segs = data.map((d, i) => {
    const frac = d.value / total;
    const len = frac * C;
    const el = `<circle cx="${R}" cy="${R}" r="${r}" fill="none"
      stroke="${d.color || PALETTE[i % PALETTE.length]}" stroke-width="${stroke}"
      stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}"
      stroke-dashoffset="${(-acc).toFixed(2)}" stroke-linecap="butt"/>`;
    acc += len;
    return el;
  }).join('');

  // 只有环需要旋转，居中文字保持水平
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <g class="donut-rot" transform="rotate(-90 ${R} ${R})">${segs}</g>
    <text x="${R}" y="${R - 3}" text-anchor="middle" font-size="11" fill="#8a9099">${chText('合计')}</text>
    <text x="${R}" y="${R + 16}" text-anchor="middle" font-size="15" font-weight="700" fill="#1c1e21">${Math.round(total).toLocaleString()}</text>
  </svg>`;
}

/**
 * 柱状图
 * @param {Array<{label:string,value:number}>} data
 */
function barChart(data, color = '#2f6df6') {
  const usable = data.filter(d => d.value > 0);
  if (!usable.length) return `<div class="bars__empty">这个月还没有数据</div>`;

  const max = Math.max(...data.map(d => d.value));
  const step = data.length > 20 ? 5 : data.length > 10 ? 2 : 1;   // 标签抽稀，避免挤压
  const bars = data.map((d, i) => {
    const h = max ? Math.max(3, (d.value / max) * 100) : 3;
    const show = (i + 1) % step === 0 || i === 0;
    const dim = d.value > 0 ? '' : 'opacity:.25';
    return `<div class="bar" title="${d.label} · ¥${d.value.toFixed(2)}">
      <div class="bar__fill" style="height:${h}%;background:${color};${dim}"></div>
      <span class="bar__label">${show ? d.label : ''}</span>
    </div>`;
  }).join('');

  return `<div class="bars">${bars}</div>`;
}

/* =========================================================
   趋势图（纯 SVG）
   ------------------------------------------------------------
   与 barChart 的区别：
     · barChart 是「当月每日」，只有竖条，没有连线与数值
     · trendChart 支持 7 点 / 30 点 / 3 点，有折线、面积、峰值标注
   所以另写一个，而不是给 barChart 加参数 ——
   两者的信息密度与视觉语言本来就不同，硬合并会让两边都变差。

   颜色全部走 CSS 变量（深浅色自动跟随），**零硬编码色**。
   ========================================================= */

/**
 * 折线趋势图。
 *
 * @param {Array<{key,label,expense,income,net}>} points  anTrend 的 points
 * @param {object} [opt]
 *   side    'expense'（默认）| 'income'  画哪一侧
 *   width   viewBox 宽（默认 320，小屏靠 CSS 缩放）
 *   height  viewBox 高（默认 132）
 * @returns {string} SVG 字符串（空数据返回空态块）
 */
function trendChart(points, opt) {
  const o = opt || {};
  const side = o.side === 'income' ? 'income' : 'expense';
  const W = o.width || 320, H = o.height || 132;
  const PAD_T = 16, PAD_B = 22, PAD_X = 10;

  const list = (Array.isArray(points) ? points : []).filter(
    p => p && typeof p === 'object' && Number.isFinite(Number(p[side]))
  );
  const vals = list.map(p => Math.max(0, Number(p[side]) || 0));

  // 空态 / 全 0：画一条平线只会误导，所以明确说「没有数据」
  if (!list.length || Math.max(...vals) <= 0) {
    return `<div class="bars__empty">${chText('暂无数据')}</div>`;
  }

  const max = Math.max(...vals);
  const innerW = W - PAD_X * 2;
  const innerH = H - PAD_T - PAD_B;
  const n = list.length;
  // 单点时分母为 0 会得到 NaN 坐标 —— 单独给它一个居中位置
  const xAt = i => (n === 1 ? PAD_X + innerW / 2 : PAD_X + (innerW * i) / (n - 1));
  const yAt = v => PAD_T + innerH - (innerH * v) / max;

  const pts = list.map((p, i) => [xAt(i), yAt(vals[i])]);
  const line = pts.map((q, i) => (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join(' ');
  const area = line + ` L${pts[pts.length - 1][0].toFixed(1)} ${(PAD_T + innerH).toFixed(1)}`
              + ` L${pts[0][0].toFixed(1)} ${(PAD_T + innerH).toFixed(1)} Z`;

  const peak = vals.indexOf(max);

  // 标签抽稀：≤10 点全标，≤20 标 2 的倍数，>20 标 5 的倍数
  const step = n > 20 ? 5 : n > 10 ? 2 : 1;
  const labels = list.map((p, i) => {
    const show = (i + 1) % step === 0 || i === 0;
    if (!show) return '';
    const anchor = i === 0 ? 'start' : (i === n - 1 ? 'end' : 'middle');
    return `<text x="${xAt(i).toFixed(1)}" y="${H - 6}" text-anchor="${anchor}"
      font-size="9.5" class="trend__tick">${p.label}</text>`;
  }).join('');

  // 峰值点 + 数值（超过 20 点时只标峰值，避免密密麻麻）
  const dots = list.map((p, i) => {
    const isPeak = i === peak;
    return `<circle cx="${xAt(i).toFixed(1)}" cy="${pts[i][1].toFixed(1)}" r="${isPeak ? 3.4 : 2}"
      class="${isPeak ? 'trend__peak' : 'trend__dot'}"/>`;
  }).join('');
  const mark = n <= 20
    ? `<text x="${pts[peak][0].toFixed(1)}" y="${Math.max(10, pts[peak][1] - 7).toFixed(1)}"
         text-anchor="${peak === 0 ? 'start' : (peak === n - 1 ? 'end' : 'middle')}"
         font-size="10" font-weight="700" class="trend__val">${Math.round(max).toLocaleString()}</text>`
    : '';

  const areaId = 'trendarea';
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}"
    preserveAspectRatio="none" role="img"
    aria-label="${chText(side === 'income' ? '收入趋势' : '支出趋势')}">
    <defs>
      <linearGradient id="${areaId}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" class="trend__gstop"/>
        <stop offset="100%" class="trend__gstop trend__gstop--low"/>
      </linearGradient>
    </defs>
    <line x1="${PAD_X}" y1="${PAD_T + innerH}" x2="${W - PAD_X}" y2="${PAD_T + innerH}" class="trend__axis"/>
    <path d="${area}" class="trend__area"/>
    <path d="${line}" class="trend__line"/>
    ${dots}${mark}${labels}
  </svg>`;
}

/* Node 环境下可 require 供单测使用（浏览器里这个分支永不进入） */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PALETTE, chText, donutChart, barChart, trendChart
  };
}
