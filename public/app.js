import { createCoin } from './coin.js';
import { amountSize, drawBattle, drawCardArt, buildSummaryLine, canvasToBlob, renderWorthCanvas } from './poster.js';

const DEFAULT_SPONSOR_CONTACT = {
  title: '赞助与广告合作',
  description: '欢迎独立产品、开发者工具与社区合作投放广告位。',
  email: '',
  wechat: '',
  url: '',
};

const state = {
  finish: 'copper',
  estimateSeq: 0,
  amountAnimFrame: null,
  currentEstimate: null,
  opponent: null,
  battle: false,
  rankingData: { updatedAt: 0, totalPublic: 0, items: [] },
  config: {
    siteDomain: 'blog-worth.liudon.xyz',
    wrappedUrl: 'https://blog-wrapped.liudon.xyz',
    examples: [],
    sponsors: [],
    sponsorContact: { ...DEFAULT_SPONSOR_CONTACT },
  },
};

const els = {
  heroView: document.getElementById('hero-view'),
  heroCounting: document.getElementById('hero-counting'),
  resultView: document.getElementById('result-view'),
  resultStatus: document.getElementById('result-status'),
  worthCard: document.getElementById('worth-card'),
  estimateForm: document.getElementById('estimate-form'),
  opponent: document.getElementById('opponent'),
  soloMode: document.getElementById('solo-mode'),
  battleMode: document.getElementById('battle-mode'),
  newBattle: document.getElementById('new-battle'),
  blogInput: document.getElementById('blog-input'),
  estimateBtn: document.getElementById('estimate-btn'),
  estimateBtnLabel: document.getElementById('estimate-btn-label'),
  estimateSpinner: document.getElementById('estimate-spinner'),
  formError: document.getElementById('form-error'),
  heroTools: document.querySelector('.hero-tools'),
  sponsors: document.querySelector('.sponsors'),
  finishes: document.querySelector('.finish-row'),
  finishName: document.querySelector('.finish-name'),
  examplesRow: document.getElementById('examples-row'),
  examplesList: document.getElementById('examples-list'),
  coinBtn: document.getElementById('coin-btn'),
  resultFooterTools: document.getElementById('result-footer-tools'),
  resultFinishBar: document.getElementById('result-finish-bar'),
  retryForm: document.getElementById('retry-form'),
  retryInput: document.getElementById('retry-input'),
  retryBtn: document.getElementById('retry-btn'),
  resAvatar: document.getElementById('res-avatar'),
  resTitle: document.getElementById('res-title'),
  resHost: document.getElementById('res-host'),
  resAmount: document.getElementById('res-amount'),
  resSummary: document.getElementById('res-summary'),
  resVisitLink: document.getElementById('res-visit-link'),
  completenessBox: document.getElementById('completeness-box'),
  completenessText: document.getElementById('completeness-text'),
  downloadBtn: document.getElementById('download-btn'),
  copyImgBtn: document.getElementById('copy-img-btn'),
  copyLinkBtn: document.getElementById('copy-link-btn'),
  joinRankingBtn: document.getElementById('join-ranking-btn'),
  joinStatus: document.getElementById('join-status'),
  breakdownList: document.getElementById('breakdown-list'),
  footYear: document.getElementById('foot-year'),
  currentRanking: document.getElementById('current-ranking'),
  publishRank: document.getElementById('publish-rank'),
  rankingSection: document.getElementById('ranking'),
  rankingPodium: document.getElementById('ranking-podium'),
  rankingList: document.getElementById('ranking-list'),
  howBtn: document.getElementById('how-btn'),
  navWrappedLink: document.getElementById('nav-wrapped-link'),
  howDialog: document.getElementById('how-dialog'),
  howCloseBtn: document.getElementById('how-close-btn'),
  sponsorDialog: document.getElementById('sponsor-dialog'),
  sponsorCloseBtn: document.getElementById('sponsor-close-btn'),
  sponsorDialogTitle: document.getElementById('sponsor-dialog-title'),
  sponsorDialogDesc: document.getElementById('sponsor-dialog-desc'),
  sponsorContactList: document.getElementById('sponsor-contact-list'),
  battleLeftLink: document.getElementById('battle-left-link'),
  battleRightLink: document.getElementById('battle-right-link'),
  wrappedLink: document.getElementById('wrapped-link'),
};

function toShareBlogParam(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    const host = parsed.host.toLowerCase();
    const pathname = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
    return `${host}${pathname}`;
  } catch {
    return s.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  }
}

const CURRENT_YEAR = String(new Date().getFullYear() || 2026);
if (els.footYear) els.footYear.textContent = CURRENT_YEAR;
const coin = createCoin(els.coinBtn);
const cardArt = document.getElementById('card-art');

const backdrop = document.getElementById('result-silk');

let cardReady;
async function paintCard() {
  const {currentEstimate, opponent, finish} = state;
  els.worthCard.removeAttribute('aria-label');
  if (!opponent) return drawCardArt(cardArt, finish, backdrop);
  const label = await drawBattle(cardArt, finish, currentEstimate, opponent, backdrop);
  if (label) els.worthCard.setAttribute('aria-label', label);
}

function formatRmb(n) {
  return `¥${Math.round(Number(n) || 0).toLocaleString('en-US')}`;
}

function renderAvatarInto(container, avatarUrl, title) {
  container.innerHTML = '';
  if (avatarUrl) {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = avatarUrl;
    img.alt = '';
    img.onerror = () => {
      container.textContent = (title || 'B').slice(0, 1).toUpperCase();
    };
    container.append(img);
    return;
  }
  container.textContent = (title || 'B').slice(0, 1).toUpperCase();
}

function setFinish(finish) {
  if (!['copper', 'silver', 'gold'].includes(finish)) return;
  state.finish = finish;
  coin.setFinish(finish);
  for (const mark of document.querySelectorAll('.brand-mark, #card-mark')) {
    mark.src = `/favicon.svg#${finish}`;
  }
  if (!els.resultView.hidden) cardReady = paintCard();
  document.documentElement.setAttribute('data-finish', finish);
  document.querySelectorAll('[data-finish-btn]').forEach((btn) => {
    const active = btn.dataset.finishBtn === finish;
    if (active) els.finishName.textContent = btn.title;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function animateAmount(el, target) {
  if (state.amountAnimFrame !== null) {
    cancelAnimationFrame(state.amountAnimFrame);
    state.amountAnimFrame = null;
  }
  const end = Math.round(Number(target) || 0);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || end === 0) {
    el.textContent = formatRmb(end);
    return;
  }
  el.textContent = '¥0';
  const start = performance.now();
  const duration = 1100;
  function tick(now) {
    const t = Math.min(1, Math.max(0, now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 4);
    el.textContent = formatRmb(Math.round(end * eased));
    if (t < 1) {
      state.amountAnimFrame = requestAnimationFrame(tick);
    } else {
      state.amountAnimFrame = null;
    }
  }
  state.amountAnimFrame = requestAnimationFrame(tick);
}

const breakdownMetrics = {
  span: {
    icon: 'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 14h1m5 0h1m-7 3h1',
    description: '按最早与最近一篇文章的发布时间间隔计算。',
  },
  stock: {
    icon: 'M6 3h8l5 5v13H6zM14 3v6h5M9 13h7m-7 4h5',
    description: '基于公开 RSS、Sitemap 与归档页发现的文章总数。',
  },
  depth: {
    icon: 'M3 5h18M3 10h13M3 15h18M3 20h9',
    description: '按最近 12 个月公开文章正文平均字数计算。',
  },
  activity: {
    icon: 'M2 12h5l3-9 4 18 3-9h5',
    description: '统计最近 12 个月有更新的活跃月份数（最多计 12 个月）。',
  },
};

function lineIcon(pathData) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', pathData);
  svg.append(path);
  return svg;
}

function renderBreakdown(worth) {
  const rows = worth.breakdown || [];
  els.breakdownList.replaceChildren();
  function span(name, text) {
    const el = document.createElement('span');
    el.className = name;
    el.textContent = text;
    return el;
  }

  for (const row of rows) {
    if (row.key === 'base') continue;
    const metric = breakdownMetrics[row.key];
    const item = document.createElement('details');
    item.name = 'worth-breakdown';
    const trigger = document.createElement('summary');
    const amount = formatRmb(row.amount);
    trigger.append(
      lineIcon(metric?.icon || 'M4 12h16'),
      span('breakdown-label', row.label),
      span('breakdown-val', row.displayValue),
      span('breakdown-amt', amount),
      lineIcon('m6 9 6 6 6-6'),
    );
    const description = document.createElement('p');
    description.textContent = metric?.description || '';
    const formula = document.createElement('p');
    formula.className = 'breakdown-formula';
    formula.textContent = row.formulaText.startsWith('¥')
      ? `${row.formulaText} = ${amount}` : row.formulaText;
    item.append(trigger, description, formula);
    els.breakdownList.append(item);
  }

  const base = rows.find(row => row.key === 'base');
  if (base) {
    const fixed = document.createElement('div');
    fixed.className = 'breakdown-base';
    fixed.append(span('breakdown-label', base.label), span('breakdown-amt', formatRmb(base.amount)));
    els.breakdownList.append(fixed);
  }
}

function syncRankingButton(data) {
  const rank = data.currentRank ?? data.projectedRank;
  const canJoin = !data.isPublic && data.canRank && data.rankingAuth;
  const label = els.joinRankingBtn.querySelector('span');
  els.joinStatus.hidden = true;
  els.joinRankingBtn.hidden = !rank && !canJoin;
  els.currentRanking.hidden = !rank;
  if (!rank) {
    label.textContent = '加入排行榜';
    return;
  }
  const number = '#' + rank.toLocaleString('en-US');
  const caption = data.currentRank ? '排名' : data.isPublic ? '同步中 · 预计' : '参考排名';
  label.textContent = canJoin ? `加入排行榜 · ${number}` : `${caption} ${number}`;
  const highlight = document.createElement('strong');
  highlight.textContent = number;
  document.getElementById('rank-caption').replaceChildren(caption + ' ', highlight);
  document.getElementById('rank-host').textContent = data.host;
  document.getElementById('rank-amount').textContent = formatRmb(data.rankedWorth ?? data.worth.totalWorth);
  els.publishRank.hidden = !canJoin;
}

function mountResult() {
  els.resultFinishBar.append(els.finishes);
  els.joinStatus.before(els.sponsors);
  els.heroView.hidden = true;
  els.resultView.hidden = false;
}

function renderResult(data, opponent = null) {
  state.opponent = opponent;
  els.resultView.classList.toggle('is-battle', !!opponent);
  els.newBattle.hidden = !opponent;
  els.currentRanking.hidden = true;
  state.currentEstimate = data;
  if (data.config) {
    state.config = { ...state.config, ...data.config };
    renderSponsors(state.config.sponsors);
  }

  mountResult();
  cardArt.width = 1200;
  cardReady = paintCard();
  const url = new URL('/', location.origin);
  url.searchParams.set('blog', toShareBlogParam(data.blog || data.host));
  if (opponent) url.searchParams.set('vs', toShareBlogParam(opponent.blog || opponent.host));
  window.history.replaceState({}, '', url);
  els.resultStatus.hidden = true;
  els.worthCard.classList.remove('is-loading');
  els.worthCard.classList.remove('is-entering');
  void els.worthCard.offsetWidth;
  els.worthCard.classList.add('is-entering');

  if (opponent) {
    [
      [els.battleLeftLink, data],
      [els.battleRightLink, opponent],
    ].forEach(([link, player]) => {
      if (!link) return;
      const param = toShareBlogParam(player.blog || player.host);
      link.hidden = false;
      link.href = `/?blog=${encodeURIComponent(param)}`;
      link.dataset.blog = param;
      link.setAttribute('aria-label', `查看 ${player.host} 估价`);
      link.title = `查看 ${player.host} 估价`;
    });
    const notes = [data, opponent].filter(b => b.grade !== 'A' && b.completenessNote);
    els.completenessBox.hidden = !notes.length;
    els.completenessText.textContent = notes.map(b => b.host + ' · ' + b.completenessNote).join('  ');
    return;
  }
  if (els.battleLeftLink) els.battleLeftLink.hidden = true;
  if (els.battleRightLink) els.battleRightLink.hidden = true;
  if (els.wrappedLink) {
    const baseWrapped = (state.config.wrappedUrl || 'https://blog-wrapped.liudon.xyz').replace(/\/+$/, '');
    const param = toShareBlogParam(data.blog || data.host);
    els.wrappedLink.href = `${baseWrapped}/?blog=${encodeURIComponent(param)}&year=${CURRENT_YEAR}`;
  }
  renderAvatarInto(els.resAvatar, data.avatar, data.title || data.host);
  els.resTitle.textContent = data.title || data.host;
  els.resHost.textContent = data.host;
  document.getElementById('card-domain').textContent = state.config.siteDomain;
  els.resVisitLink.textContent = `${data.title || data.host} ↗`;
  els.resVisitLink.href = data.blog || `https://${data.host}`;
  const amount = formatRmb(data.worth?.totalWorth);
  els.resAmount.style.fontSize = amountSize(amount) / 12 + 'cqw';
  animateAmount(els.resAmount, data.worth?.totalWorth || 0);
  els.resSummary.textContent = buildSummaryLine(data);

  if (data.grade !== 'A' && data.completenessNote) {
    els.completenessBox.hidden = false;
    els.completenessText.textContent = data.completenessNote;
  } else {
    els.completenessBox.hidden = true;
  }

  syncRankingButton(data);

  renderBreakdown(data.worth || {});
}

function renderRanking() {
  const {items, config, totalPublic, totalEstimated} = state.rankingData;
  const limit = config?.rankingLimit ?? 500;
  const subtitle = document.getElementById('ranking-subtitle');
  if (subtitle) {
    const pubCount = Math.max(0, Number(totalPublic) || items.length);
    const estCount = Math.max(Number(totalEstimated) || 0, pubCount);
    if (estCount > 0 && pubCount > limit) {
      subtitle.textContent = `已估价 ${estCount.toLocaleString('en-US')} 个博客 · 展示前 ${limit.toLocaleString('en-US')} 名`;
    } else if (estCount > 0 && pubCount > 0) {
      subtitle.textContent = `已估价 ${estCount.toLocaleString('en-US')} 个博客 · ${pubCount.toLocaleString('en-US')} 个公开上榜`;
    } else if (estCount > 0) {
      subtitle.textContent = `已估价 ${estCount.toLocaleString('en-US')} 个博客 · 暂无公开上榜`;
    } else {
      subtitle.textContent = `Top ${limit.toLocaleString('en-US')} · 按公开博客估价排序`;
    }
  }
  els.rankingPodium.replaceChildren();
  els.rankingPodium.hidden = !items.length;
  els.rankingList.textContent = items.length ? '' : '暂无记录';

  function part(name, text) {
    const el = document.createElement('span');
    el.className = name;
    el.textContent = text;
    return el;
  }

  items.forEach((item, index) => {
    const rank = index + 1;
    const winner = rank <= 3;
    const name = item.title || item.host;
    const amount = formatRmb(item.worth);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = winner ? `podium-place rank-${rank}` : 'ranking-row';
    card.title = `${name} · ${item.host} · ${amount}`;
    card.setAttribute('aria-label', `第 ${rank} 名，${card.title}`);
    card.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      runEstimate(item.blog || item.host);
    });

    const avatar = part('mini-avatar', '');
    renderAvatarInto(avatar, item.avatar, name);
    const label = part('rank-name', name);
    if (winner) {
      if (rank === 1) card.append(lineIcon('M2 6l6 4 4-7 4 7 6-4-3 11H5L2 6zm4 15h12'));
      const compact = item.worth >= 10000
        ? `¥${Number((item.worth / 10000).toFixed(2))}万` : amount;
      card.append(avatar, label, part('rank-worth', compact), part('rank-number', rank));
      els.rankingPodium.append(card);
    } else {
      card.append(part('rank-number', '#' + rank), avatar, label,
        part('rank-worth', amount), lineIcon('M6 18 18 6M7 6h11v11'));
      els.rankingList.append(card);
    }
  });
}

async function loadRanking() {
  try {
    const res = await fetch('/api/ranking');
    if (!res.ok) return;
    const data = await res.json();
    state.rankingData = data;
    if (data.config) {
      state.config = { ...state.config, ...data.config };
      const wrappedBase = data.config.wrappedUrl || 'https://blog-wrapped.liudon.xyz';
      if (els.navWrappedLink) els.navWrappedLink.href = wrappedBase;
      renderExamples(data.config.examples || []);
      renderSponsors(state.config.sponsors);
    }
    renderRanking();
    if (state.currentEstimate && !state.opponent && !els.resultView.hidden) {
      syncRankingButton(state.currentEstimate);
    }
  } catch {}
}

function openSponsorDialog() {
  if (!els.sponsorDialog) return;
  const contact = state.config.sponsorContact || DEFAULT_SPONSOR_CONTACT;
  if (els.sponsorDialogTitle) {
    els.sponsorDialogTitle.textContent = contact.title || DEFAULT_SPONSOR_CONTACT.title;
  }
  if (els.sponsorDialogDesc) {
    els.sponsorDialogDesc.textContent = contact.description || DEFAULT_SPONSOR_CONTACT.description;
  }
  if (els.sponsorContactList) {
    const rows = [];
    const addCopyRow = (label, value) => {
      if (!value) return;
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.className = 'sponsor-contact-val';
      const span = document.createElement('span');
      span.textContent = value;
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'sponsor-copy-btn';
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(value);
          copyBtn.textContent = '已复制';
          setTimeout(() => { copyBtn.textContent = '复制'; }, 1500);
        } catch {}
      });
      dd.append(span, copyBtn);
      row.append(dt, dd);
      rows.push(row);
    };

    addCopyRow('邮箱', contact.email);
    addCopyRow('微信', contact.wechat);
    if (contact.url) {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = '链接';
      const dd = document.createElement('dd');
      const a = document.createElement('a');
      a.className = 'sponsor-contact-link';
      a.href = contact.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = `${contact.url.replace(/^https?:\/\//i, '')} ↗`;
      dd.append(a);
      row.append(dt, dd);
      rows.push(row);
    }
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'sponsor-contact-empty';
      empty.textContent = '暂未配置联系方式。';
      rows.push(empty);
    }
    els.sponsorContactList.replaceChildren(...rows);
  }
  els.sponsorDialog.showModal();
}

function renderSponsors(sponsors = []) {
  if (!els.sponsors) return;
  const list = Array.isArray(sponsors) ? sponsors : [];
  const label = document.createElement('span');
  label.className = 'sponsor-label';
  label.textContent = '赞助商';
  const nodes = [label];
  let shownRentLabel = false;

  for (let i = 0; i < 3; i += 1) {
    const item = list[i];
    if (item && (item.title || item.description || item.logo || item.url)) {
      const el = document.createElement(item.url ? 'a' : 'button');
      if (item.url) {
        el.href = item.url;
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
      } else {
        el.type = 'button';
        el.addEventListener('click', openSponsorDialog);
      }
      el.className = 'sponsor-slot is-configured';
      const tip = [item.title, item.description].filter(Boolean).join(' · ');
      if (tip) {
        el.setAttribute('aria-label', tip);
      }
      if (item.logo) {
        const img = document.createElement('img');
        img.className = 'sponsor-logo';
        img.src = item.logo;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        el.append(img);
      }
      if (item.title || item.description) {
        const copy = document.createElement('span');
        copy.className = 'sponsor-copy';
        if (item.title) {
          const title = document.createElement('span');
          title.className = 'sponsor-title';
          title.textContent = item.title;
          if (item.url) {
            const arrow = document.createElement('span');
            arrow.className = 'sponsor-arrow';
            arrow.setAttribute('aria-hidden', 'true');
            arrow.textContent = '↗';
            title.append(arrow);
          }
          copy.append(title);
        }
        if (item.description) {
          const desc = document.createElement('span');
          desc.className = 'sponsor-desc';
          desc.textContent = item.description;
          copy.append(desc);
        }
        el.append(copy);
      }
      nodes.push(el);
    } else {
      const btn = document.createElement('button');
      btn.type = 'button';
      if (!shownRentLabel) {
        shownRentLabel = true;
        btn.className = 'sponsor-slot is-placeholder is-next-slot';
        btn.textContent = '广告位招租';
      } else {
        btn.className = 'sponsor-slot is-placeholder is-plus';
        btn.textContent = '＋';
        btn.setAttribute('aria-label', '广告位招租');
        btn.title = '广告位招租';
      }
      btn.addEventListener('click', openSponsorDialog);
      nodes.push(btn);
    }
  }
  els.sponsors.replaceChildren(...nodes);
}

function renderExamples(examples = []) {
  els.examplesList.innerHTML = '';
  function appendBlog(btn, ex) {
    const site = state.rankingData.items?.find(item => item.host === ex.host);
    const avatar = document.createElement('span');
    avatar.className = 'mini-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    renderAvatarInto(avatar, site?.avatar, ex.label || site?.title || ex.host);
    btn.append(avatar, ex.label || ex.host);
  }

  function addExample(first, second) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'example-chip';
    appendBlog(btn, first);
    if (second) {
      btn.classList.add('battle-example');
      const vs = document.createElement('span');
      vs.className = 'example-vs';
      vs.textContent = 'vs';
      btn.append(vs);
      appendBlog(btn, second);
    }
    btn.addEventListener('click', () => runEstimate(first.blog, {
      vs: second?.blog || second?.host,
    }));
    els.examplesList.append(btn);
  }

  if (state.battle) {
    const ranked = Array.isArray(state.rankingData.items) ? state.rankingData.items : [];
    const pair = ranked.length >= 2
      ? [ranked[0], ranked[1]]
      : examples.length >= 2
        ? [examples[0], examples[1]]
        : null;
    if (!pair) {
      els.examplesRow.hidden = true;
      return;
    }
    els.examplesRow.hidden = false;
    addExample(pair[0], pair[1]);
  } else {
    if (!examples.length) {
      els.examplesRow.hidden = true;
      return;
    }
    els.examplesRow.hidden = false;
    for (const ex of examples) addExample(ex);
  }
}

function enterCountingStage(comparing) {
  els.heroTools.append(els.sponsors, els.finishes);
  els.resultView.hidden = true;
  if (els.rankingSection) els.rankingSection.hidden = true;
  els.heroView.hidden = false;
  els.heroView.classList.add('is-counting');
  els.heroView.classList.toggle('is-comparing', comparing);
  document.getElementById('counting-action').textContent = comparing ? '正在对比' : '正在计算';
  els.heroCounting.hidden = false;
  coin.setLoading(true);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function exitCountingStage() {
  coin.setLoading(false);
  els.heroView.classList.remove('is-counting', 'is-comparing');
  els.heroCounting.hidden = true;
  if (els.rankingSection) els.rankingSection.hidden = false;
}

async function fetchEstimate(target, force, reqId) {
  const res = await fetch('/api/estimate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blog: target, force: Boolean(force) }),
  });
  let data = await res.json();
  if (reqId !== state.estimateSeq) return;
  if (!res.ok) {
    throw new Error(data?.error || '估价失败，请重试');
  }

  // Redirects and shell retries can leave a partial batch. Continue only while the signed queue shrinks.
  let previousRemaining = Infinity;
  while (data?.hydration?.payload && data?.hydration?.sig && data.hydration.remainingCount < previousRemaining) {
    previousRemaining = data.hydration.remainingCount;
    try {
      const batchRes = await fetch('/api/articles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: data.hydration.payload,
          sig: data.hydration.sig,
        }),
      });
      if (reqId !== state.estimateSeq) return;
      if (!batchRes.ok) break;
      const nextData = await batchRes.json();
      if (reqId !== state.estimateSeq) return;
      data = nextData;
    } catch {
      break;
    }
  }
  return data;
}

async function runEstimate(blog, { force = false, vs = null } = {}) {
  const target = String(blog || '').trim();
  vs = vs?.trim() ?? null;
  if (!target || vs === '' || target === vs) {
    const error = els.resultView.hidden ? els.formError : els.resultStatus;
    error.textContent = !target ? '请输入博客网址' : !vs ? '请输入对手网址' : '请选择两个不同的博客';
    error.hidden = false;
    return;
  }
  const reqId = ++state.estimateSeq;
  const inResultView = !els.resultView.hidden;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  els.blogInput.value = target;
  if (vs) els.opponent.value = vs;
  els.soloMode.disabled = els.battleMode.disabled = true;
  els.formError.hidden = true;
  els.estimateBtn.disabled = true;
  els.estimateBtnLabel.textContent = vs ? '对比中' : '估价中';
  if (els.estimateSpinner) els.estimateSpinner.hidden = false;
  if (els.retryBtn) els.retryBtn.disabled = true;

  let countingStartedAt = 0;
  let stageTimer = null;

  const startCounting = () => {
    if (reqId !== state.estimateSeq) return;
    countingStartedAt = performance.now();
    enterCountingStage(Boolean(vs));
  };
  if (inResultView || reduced) {
    startCounting();
  } else {
    stageTimer = setTimeout(startCounting, vs ? 130 : 220);
  }

  try {
    const [data, opponent] = await Promise.all([target, ...(vs ? [vs] : [])].map(async (blog, i) => {
      try {
        return await fetchEstimate(blog, force, reqId);
      } catch (err) {
        if (!vs) throw err;
        throw new Error((i ? '对手博客' : '第一个博客') + ' · ' + err.message);
      }
    }));
    if (reqId !== state.estimateSeq) return;
    if (opponent && data.siteId === opponent.siteId) throw new Error('请选择两个不同的博客');
    // Cached battles still show the comparison before revealing the winner.
    if (opponent && !countingStartedAt) {
      clearTimeout(stageTimer);
      startCounting();
    }
    if (stageTimer) {
      clearTimeout(stageTimer);
      stageTimer = null;
    }
    if (countingStartedAt && !reduced) {
      const elapsed = performance.now() - countingStartedAt;
      const minimum = opponent ? 360 : 700;
      if (elapsed < minimum) {
        await new Promise((resolve) => setTimeout(resolve, minimum - elapsed));
        if (reqId !== state.estimateSeq) return;
      }
    }
    exitCountingStage();
    renderResult(data, opponent);
    if (!data.fromCache || (opponent && !opponent.fromCache)) {
      loadRanking();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    if (stageTimer) {
      clearTimeout(stageTimer);
      stageTimer = null;
    }
    if (reqId !== state.estimateSeq) return;
    const msg = err?.message || '估价失败，请重试';
    exitCountingStage();
    els.worthCard.classList.remove('is-loading');
    if (inResultView) {
      mountResult();
      els.resultStatus.hidden = false;
      els.resultStatus.classList.add('is-error');
      els.resultStatus.textContent = msg;
    } else {
      els.formError.textContent = msg;
      els.formError.hidden = false;
    }
  } finally {
    if (reqId === state.estimateSeq) {
      els.estimateBtn.disabled = false;
      els.soloMode.disabled = els.battleMode.disabled = false;
      els.estimateBtnLabel.textContent = state.battle ? '开始对战' : '开始估价';
      if (els.estimateSpinner) els.estimateSpinner.hidden = true;
      if (els.retryBtn) els.retryBtn.disabled = false;
    }
  }
}

async function exportCard() {
  if (!state.opponent) return renderWorthCanvas({
    data: state.currentEstimate,
    finish: state.finish,
    siteDomain: state.config.siteDomain,
  });
  await cardReady;
  return cardArt;
}

async function handleDownloadImage() {
  if (!state.currentEstimate) return;
  const canvas = await exportCard();
  const blob = await canvasToBlob(canvas);
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.currentEstimate.host.replace(/[^a-z0-9.-]/gi, '_')}-${state.opponent ? 'battle' : 'worth'}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function handleCopyImage() {
  if (!state.currentEstimate) return;
  const copyLabel = els.copyImgBtn.querySelector('span');
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    await handleDownloadImage();
    if (copyLabel) {
      copyLabel.textContent = '已改为下载';
      setTimeout(() => {
        copyLabel.textContent = '复制图片';
      }, 1800);
    }
    return;
  }
  const canvas = await exportCard();
  const blob = await canvasToBlob(canvas);
  if (!blob) return;
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    if (copyLabel) copyLabel.textContent = '已复制';
    setTimeout(() => {
      if (copyLabel) copyLabel.textContent = '复制图片';
    }, 1600);
  } catch {
    await handleDownloadImage();
    if (copyLabel) {
      copyLabel.textContent = '已改为下载';
      setTimeout(() => {
        copyLabel.textContent = '复制图片';
      }, 1800);
    }
  }
}

async function handleCopyLink(event) {
  const button = event.currentTarget;
  const label = button.querySelector('span');
  const challenge = button.id === 'challenge';
  const url = new URL(location.href);
  url.hash = '';
  if (challenge) {
    url.search = '';
    url.searchParams.set('challenge', toShareBlogParam(state.currentEstimate.blog || state.currentEstimate.host));
  }
  try {
    await navigator.clipboard.writeText(url.href);
    label.textContent = '已复制';
  } catch {
    window.prompt('复制链接', url.href);
  }
  setTimeout(() => { label.textContent = challenge ? '复制挑战链接' : '复制链接'; }, 1600);
}

async function submitJoinRanking() {
  const auth = state.currentEstimate?.rankingAuth;
  if (!auth || els.joinRankingBtn.disabled) return;
  els.joinRankingBtn.disabled = true;
  if (els.publishRank) els.publishRank.disabled = true;
  try {
    const res = await fetch('/api/ranking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(auth),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || '提交失败，请重试');
    state.currentEstimate.isPublic = true;
    state.currentEstimate.currentRank = data.rank || data.projectedRank || null;
    state.currentEstimate.projectedRank = state.currentEstimate.currentRank;
    state.optimisticEntry = null;
    syncRankingButton(state.currentEstimate);
    if (els.publishRank) els.publishRank.hidden = true;
    await loadRanking();
    els.rankingSection?.scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    els.joinStatus.hidden = false;
    els.joinStatus.textContent = err?.message || '提交失败，请重试';
  } finally {
    els.joinRankingBtn.disabled = false;
    if (els.publishRank) els.publishRank.disabled = false;
  }
}

document.querySelectorAll('[data-finish-btn]').forEach((btn) => {
  btn.addEventListener('click', () => setFinish(btn.dataset.finishBtn));
});

els.estimateForm.addEventListener('submit', (e) => {
  e.preventDefault();
  runEstimate(els.blogInput.value, { force: true, vs: state.battle ? els.opponent.value : null });
});

els.retryForm.addEventListener('submit', (e) => {
  e.preventDefault();
  runEstimate(els.retryInput.value, { force: true });
});

els.downloadBtn.addEventListener('click', handleDownloadImage);
els.copyImgBtn.addEventListener('click', handleCopyImage);
els.copyLinkBtn.addEventListener('click', handleCopyLink);
els.joinRankingBtn.addEventListener('click', () => {
  if (!state.currentEstimate?.isPublic && state.currentEstimate?.canRank && state.currentEstimate?.rankingAuth) {
    submitJoinRanking();
    return;
  }
  if (!els.currentRanking.hidden) {
    els.rankingSection?.scrollIntoView({ behavior: 'smooth' });
  }
});
els.publishRank?.addEventListener('click', submitJoinRanking);
els.howBtn?.addEventListener('click', () => els.howDialog?.showModal());
els.howCloseBtn?.addEventListener('click', () => els.howDialog?.close());
els.howDialog?.addEventListener('click', (e) => {
  if (e.target === els.howDialog) els.howDialog.close();
});
els.sponsorCloseBtn?.addEventListener('click', () => els.sponsorDialog?.close());
els.sponsorDialog?.addEventListener('click', (e) => {
  if (e.target === els.sponsorDialog) els.sponsorDialog.close();
});
renderSponsors([]);

function setMode(battle) {
  state.battle = battle;
  els.soloMode.setAttribute('aria-pressed', String(!battle));
  els.battleMode.setAttribute('aria-pressed', String(battle));
  els.opponent.disabled = els.opponent.hidden = document.querySelector('.versus').hidden = !battle;
  els.blogInput.placeholder = battle ? '你的博客' : '输入博客网址';
  els.estimateBtnLabel.textContent = battle ? '开始对战' : '开始估价';
  const heading = els.heroView.querySelector('h1');
  heading.firstChild.textContent = battle ? '谁的博客' : '你的博客';
  heading.querySelector('span').textContent = battle ? '更值钱？' : '值多少钱？';
  els.formError.hidden = true;
  renderExamples(state.config.examples);
}

function openBattle(blog = '') {
  els.currentRanking.hidden = true;
  els.heroTools.append(els.sponsors, els.finishes);
  els.resultView.hidden = true;
  els.heroView.hidden = false;
  setMode(true);
  els.blogInput.value = blog;
  els.opponent.value = '';
  const url = new URL('/', location.origin);
  if (blog) url.searchParams.set('challenge', toShareBlogParam(blog));
  window.history.replaceState({}, '', url);
  window.scrollTo(0, 0);
  (blog ? els.opponent : els.blogInput).focus({preventScroll: true});
}

els.soloMode.onclick = () => setMode(false);
els.battleMode.onclick = () => setMode(true);
els.newBattle.onclick = () => openBattle();
document.getElementById('challenge').onclick = handleCopyLink;
document.getElementById('compare').onclick = () => openBattle(state.currentEstimate.blog);
[els.battleLeftLink, els.battleRightLink].forEach((link) => {
  if (!link) return;
  link.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    const target = link.dataset.blog;
    if (!target) return;
    e.preventDefault();
    setMode(false);
    runEstimate(target);
  });
});

loadRanking();
const params = new URL(location.href).searchParams;
if (params.get('challenge')) {
  openBattle(params.get('challenge'));
} else if (params.get('blog')) {
  const vs = params.get('vs');
  setMode(!!vs);
  runEstimate(params.get('blog'), {vs});
}
