/**
 * Native Canvas share card renderer for BlogWorth.
 * Shared metal card artwork for the preview and exported PNG.
 */

import { drawCoin } from './coin.js';

// Keep long valuations inside the left half in both HTML and PNG.
export function amountSize(amount) {
  return Math.min(112, 960 / amount.length);
}

const PALETTES = {
  copper: {
    bgTop: '#140f0c',
    bgBottom: '#080605',
    border: 'rgba(226, 168, 126, 0.34)',
    text: '#f5efe9',
    muted: '#a19489',
    accentBright: '#ffdbc0',
    accentMid: '#f0a17a',
  },
  silver: {
    bgTop: '#11161c',
    bgBottom: '#07090c',
    border: 'rgba(204, 216, 228, 0.34)',
    text: '#f0f4f8',
    muted: '#8f9ba8',
    accentBright: '#f7fafe',
    accentMid: '#ced8e3',
  },
  gold: {
    bgTop: '#161209',
    bgBottom: '#0a0804',
    border: 'rgba(235, 198, 108, 0.36)',
    text: '#fbf5e6',
    muted: '#a6987c',
    accentBright: '#fff0be',
    accentMid: '#e8c266',
  },
};

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function loadImage(src) {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
    setTimeout(() => resolve(null), 3500);
  });
}

function truncateCanvasText(ctx, raw, maxWidth) {
  const text = String(raw || '').trim();
  if (!text || ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function drawAvatarCircle(ctx, img, title, cx, cy, radius, palette) {
  ctx.save();
  const size = radius * 2;
  roundRectPath(ctx, cx - radius, cy - radius, size, size, Math.round(size * 0.22));
  ctx.fillStyle = img ? palette.bgTop : palette.accentMid;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.clip();

  if (img && (img.naturalWidth || img.width)) {
    const isSvg = String(img.src || '').includes('svg');
    const iw = img.naturalWidth || radius * 2;
    const ih = img.naturalHeight || radius * 2;
    if (isSvg || iw === ih) {
      ctx.drawImage(img, cx - radius, cy - radius, radius * 2, radius * 2);
    } else {
      const side = Math.min(iw, ih);
      const sx = (iw - side) / 2;
      const sy = (ih - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, cx - radius, cy - radius, radius * 2, radius * 2);
    }
  } else {
    ctx.fillStyle = palette.bgTop;
    ctx.font = `600 ${Math.round(radius * 0.9)}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((title || 'B').slice(0, 1).toUpperCase(), cx, cy + 1);
  }
  ctx.restore();
}

export function buildSummaryLine(data) {
  const parts = data?.worth?.summaryLineParts || {};
  return [parts.spanText, parts.postsText, parts.wordsText].filter(Boolean).join(' · ');
}

// A late avatar must not overwrite a newer matchup or a solo card.
const pendingRender = new WeakMap();

// A shared 1200 × 630 plate under both the selectable HTML and PNG lettering.
export async function drawCardArt(canvas, finish, backdrop) {
  const render = Symbol();
  pendingRender.set(canvas, render);
  const [mark, silk] = await Promise.all([
    loadImage(`/favicon.svg#${finish}`), loadImage(`/assets/bg-${finish}.jpg`),
  ]);
  if (pendingRender.get(canvas) !== render) return;
  const p = PALETTES[finish];
  canvas.width = 1200;
  canvas.height = 630;
  const c = canvas.getContext('2d');
  drawSilk(c, p, silk);
  if (backdrop) copySilk(backdrop, canvas);

  c.save();
  c.translate(897, 316);
  const glow = c.createRadialGradient(-120, -135, 40, 0, 0, 405);
  glow.addColorStop(0, p.accentBright + '63');
  glow.addColorStop(.6, p.accentMid + '26');
  glow.addColorStop(1, p.accentMid + '00');
  c.fillStyle = glow;
  c.fillRect(-410, -410, 820, 820);
  c.shadowColor = '#000c';
  c.shadowOffsetY = 26;
  c.shadowBlur = 42;
  c.beginPath();
  c.ellipse(0, 0, 208, 272, .76, 0, 2 * Math.PI);
  c.fillStyle = p.bgBottom;
  c.fill();
  c.shadowColor = 'transparent';
  c.scale(290, 290);
  drawCoin(c, finish, .68, .76, -.1);
  c.restore();

  const edge = c.createLinearGradient(0, 0, 1200, 630);
  [ 'b0', '30', '60', 'de', '40' ].forEach((alpha, i) =>
    edge.addColorStop(i / 4, p.accentBright + alpha));
  roundRectPath(c, 1, 1, 1198, 628, 41);
  c.strokeStyle = edge;
  c.lineWidth = 2;
  c.stroke();
  return mark;
}

export async function renderWorthCanvas({data, finish = 'copper', siteDomain = data.config?.siteDomain || 'blog-worth.liudon.xyz'}) {
  const canvas = document.createElement('canvas');
  const [avatar, mark] = await Promise.all([
    loadImage(data.avatar), drawCardArt(canvas, finish),
  ]);
  const c = canvas.getContext('2d');
  const p = PALETTES[finish];
  const title = data.title || data.host;
  drawAvatarCircle(c, avatar, title, 102, 100, 42, p);
  function label(text, x, y, size, weight, color, width) {
    c.font = `${weight} ${size}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    c.fillStyle = color;
    c.textBaseline = 'middle';
    c.fillText(truncateCanvasText(c, text, width), x, y);
  }
  label(title, 164, 82, 34, 550, p.text, 465);
  label(data.host, 164, 122, 23, 400, p.accentBright, 465);
  label('我的博客价值', 60, 211, 40, 500, p.text, 550);
  const metal = c.createLinearGradient(60, 250, 90, 357);
  metal.addColorStop(0, p.accentBright);
  metal.addColorStop(1, p.accentMid);
  const amount = '¥' + Math.round(data.worth.totalWorth).toLocaleString('en-US');
  c.letterSpacing = '-0.045em';
  label(amount, 55, 302, amountSize(amount), 550, metal, 564);
  c.letterSpacing = '0px';
  label(buildSummaryLine(data), 60, 423, 32, 400, p.text, 555);
  if (mark) c.drawImage(mark, 58, 544, 40, 40);
  c.font = '500 27px -apple-system, BlinkMacSystemFont, sans-serif';
  c.fillStyle = p.text;
  c.shadowColor = '#0009';
  c.shadowBlur = 4;
  c.fillText(siteDomain, 108, 565, 500);
  return canvas;
}

export function canvasToBlob(canvas) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

function copySilk(backdrop, source) {
  backdrop.width = source.width;
  backdrop.height = source.height;
  backdrop.getContext('2d').drawImage(source, 0, 0);
}

function drawSilk(c, p, silk) {
  c.fillStyle = p.bgBottom;
  c.fillRect(0, 0, 1200, 630);
  if (silk) {
    // Lead the silk up toward the lit rim, leaving the title in shadow.
    c.save();
    c.translate(0, 630);
    c.scale(1, -1);
    c.filter = 'saturate(1.45) brightness(1.22)';
    c.drawImage(silk, -155, -48, 1355, 762);
    c.globalCompositeOperation = 'screen';
    c.globalAlpha = .72;
    c.filter = 'saturate(2) brightness(1.3)';
    c.drawImage(silk, -498, -8, 1712, 963);
    c.restore();
  }
  const shade = c.createLinearGradient(0, 0, 800, 0);
  shade.addColorStop(0, p.bgBottom + 'e6');
  shade.addColorStop(.56, p.bgBottom + "b5");
  shade.addColorStop(.86, p.bgBottom + '00');
  c.fillStyle = shade;
  c.fillRect(0, 0, 1200, 630);
}

export function compareBlogs(left, right) {
  const gap = left.worth.totalWorth - right.worth.totalWorth;
  const winner = gap === 0 ? null : gap > 0 ? left : right;
  const rows = [
    ['写作跨度', 'writingSpanYears', '年'],
    ['文章数', 'articleCount', '篇'],
    ['篇均字数', 'avgWordCount', '字'],
    ['近一年活跃', 'recent12mActiveMonths', '个月'],
  ].map(([label, key, unit]) => {
    const values = [left, right].map(({metrics}) => {
      if (key === 'avgWordCount' && (!metrics.wordSampleCount || !metrics.avgWordCount)) return null;
      const value = metrics[key];
      if (!Number.isFinite(value)) return null;
      return key === 'writingSpanYears' ? Math.round(value * 10) / 10 : Math.round(value);
    });
    return {
      label,
      values: values.map(v => v === null ? '—' : v.toLocaleString('en-US') + ' ' + unit),
      lead: values.includes(null) || values[0] === values[1] ? -1 : Number(values[1] > values[0]),
    };
  });
  return { winner, gap: Math.abs(gap), rows };
}

export async function drawBattle(canvas, finish, left, right, backdrop) {
  const blogs = [left, right];
  const {winner, gap, rows} = compareBlogs(left, right);
  const amounts = blogs.map(b => '¥' + b.worth.totalWorth.toLocaleString('en-US'));
  const result = winner ? '领先 ¥' + gap.toLocaleString('en-US') : '双方平局';
  const label = [
    ...blogs.map((b,i) => b.host + ' ' + amounts[i]),
    (winner?.host || '') + result,
    ...rows.map(row => row.label + ' ' + row.values.join(' 对 ')),
  ].join('，');
  const render = Symbol();
  pendingRender.set(canvas, render);
  const [silk, logo, ...avatars] = await Promise.all([
    loadImage('/assets/bg-' + finish + '.jpg'), loadImage('/favicon.svg#' + finish),
    ...blogs.map(b => loadImage(b.avatar)),
  ]);
  if (pendingRender.get(canvas) !== render) return;
  canvas.width = 1200;
  canvas.height = 920;
  const c = canvas.getContext('2d');
  const p = PALETTES[finish];
  const mint = '#7aefb1';
  drawSilk(c, p, silk);
  if (backdrop) copySilk(backdrop, canvas);
  const shade = c.createLinearGradient(0, 0, 0, 630);
  shade.addColorStop(0, p.bgBottom + '55');
  shade.addColorStop(.55, p.bgBottom + 'b0');
  shade.addColorStop(1, p.bgBottom);
  c.fillStyle = shade;
  c.fillRect(0, 0, 1200, 920);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  function text(value, x, y, size, color, weight = '500', width = 500) {
    c.font = weight + ' ' + size + 'px -apple-system, "PingFang SC", sans-serif';
    c.fillStyle = color;
    c.fillText(truncateCanvasText(c, value, width), x, y);
  }
  if (logo) c.drawImage(logo, 441, 40, 46, 46);
  text('BlogWorth', 587, 65, 35, p.text, '600');
  text('对战', 725, 65, 34, p.accentMid);
  text('VS', 600, 212, 58, p.accentMid, 'italic 700');
  blogs.forEach((blog, i) => {
    const x = i ? 900 : 300;
    const wins = winner === blog;
    c.save();
    if (wins) {
      c.shadowColor = mint + '88';
      c.shadowBlur = 30;
    }
    roundRectPath(c, x - 77, 211 - 77, 154, 154, 34);
    c.strokeStyle = wins ? mint : p.accentBright;
    c.lineWidth = 4;
    c.stroke();
    c.restore();
    drawAvatarCircle(c, avatars[i], blog.title || blog.host, x, 211, 71, p);
    text(blog.host, x, 338, 36, p.text);
    text(amounts[i], x, 404, Math.min(64, 780 / amounts[i].length), wins ? mint : p.accentBright, '600');
  });
  const tint = winner ? mint : p.accentBright;
  c.font = '600 34px -apple-system, "PingFang SC", sans-serif';
  const verdict = winner ? truncateCanvasText(c, winner.host, 460) + ' ' + result : result;
  const width = c.measureText(verdict).width + 90;
  roundRectPath(c, 600 - width / 2, 477, width, 66, 33);
  c.fillStyle = tint + '10';
  c.fill();
  c.strokeStyle = tint + '66';
  c.stroke();
  text(verdict, 616, 512, 34, tint, '600', 860);
  c.save();
  c.translate(617 - width / 2, 495);
  c.strokeStyle = tint;
  c.lineWidth = 2;
  c.scale(1.25, 1.25);
  c.stroke(new Path2D('M6 3H18V9A6 6 0 0 1 6 9ZM6 5H2Q2 11 6 11M18 5H22Q22 11 18 11M12 15V21M7 21H17'));
  c.restore();
  rows.forEach(({label, values, lead}, i) => {
    const y = 578 + i * 78;
    c.fillStyle = p.text + '38';
    c.fillRect(58, y, 1084, 1.5);
    text(label, 600, y + 40, 34, p.text + 'bd');
    values.forEach((v, j) => text(v, j ? 930 : 270, y + 40, 37, lead === j ? mint : p.text));
  });
  return label;
}
