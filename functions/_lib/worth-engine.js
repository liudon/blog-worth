/**
 * Pure five-dimension blog valuation engine (`v1`).
 * Zero side effects or network dependencies — deterministic given the same evidence.
 */

export const FORMULA_VERSION = 'v2';

export const VALUATION_LIMITS = Object.freeze({
  baseValue: 3000,
  spanCoeff: 8000,
  stockCoeff: 3600,
  depthCoeff: 1000,
  depthMinSamples: 1,
  activityMaxMonths: 12,
  activityRateMonth: 3500,
});

function formatInt(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

function formatWanWords(words) {
  const w = Math.max(0, Math.round(Number(words) || 0));
  if (w >= 10_000) {
    return `${(w / 10_000).toFixed(1)} 万字`;
  }
  return `${formatInt(w)} 字`;
}

export function calculateWorth(evidence = {}) {
  const rawSpanYears = Math.max(0, Number(evidence.writingSpanYears) || 0);
  const spanYears = Math.round(rawSpanYears * 10) / 10;
  const articleCount = Math.max(0, Math.round(Number(evidence.articleCount) || 0));
  const avgWordCount = Math.max(0, Math.round(Number(evidence.avgWordCount) || 0));
  const wordSampleCount = Math.max(0, Math.round(Number(evidence.wordSampleCount) || 0));
  const recent12mActiveMonths = Math.min(
    VALUATION_LIMITS.activityMaxMonths,
    Math.max(0, Math.round(Number(evidence.recent12mActiveMonths) || 0)),
  );
  const recent12mPosts = Math.max(0, Math.round(Number(evidence.recent12mPosts) || 0));

  // 1. 起步价
  const baseAmount = VALUATION_LIMITS.baseValue;

  // 2. 写作跨度（¥8,000 × √年）
  const spanAmount = Math.round(VALUATION_LIMITS.spanCoeff * Math.sqrt(spanYears));
  const spanFormula = `¥8,000 × √${spanYears.toFixed(1)}`;

  // 3. 文章数（¥3,600 × √篇数）
  const stockAmount = Math.round(VALUATION_LIMITS.stockCoeff * Math.sqrt(articleCount));
  const stockFormula = `¥3,600 × √${formatInt(articleCount)}`;

  // 4. 篇均字数（¥1,000 × √字数，按最近 12 个月实际发文计算）
  const hasDepth = wordSampleCount >= VALUATION_LIMITS.depthMinSamples && avgWordCount > 0;
  const depthAmount = hasDepth
    ? Math.round(VALUATION_LIMITS.depthCoeff * Math.sqrt(avgWordCount))
    : 0;
  const depthDisplay = hasDepth ? `${formatInt(avgWordCount)} 字` : '近一年无更新';
  const depthFormula = hasDepth
    ? `¥1,000 × √${formatInt(avgWordCount)}`
    : '近一年暂无公开文章';

  // 5. 近一年活跃（¥3,500 × 活跃月，上限 12）
  const a = recent12mActiveMonths;
  const activityAmount = Math.round(VALUATION_LIMITS.activityRateMonth * a);
  const activityFormula = `¥3,500 × ${a} 月`;

  const totalWorth = baseAmount + spanAmount + stockAmount + depthAmount + activityAmount;
  const estimatedTotalWords =
    hasDepth && articleCount > 0 ? Math.round(articleCount * avgWordCount) : Math.max(0, Number(evidence.knownTotalWords) || 0);

  return {
    formulaVersion: FORMULA_VERSION,
    totalWorth,
    estimatedTotalWords,
    summaryLineParts: {
      spanText: spanYears > 0 ? `${spanYears.toFixed(1).replace(/\.0$/, '')} 年` : '',
      postsText: `${formatInt(articleCount)} 篇`,
      wordsText: estimatedTotalWords > 0 ? formatWanWords(estimatedTotalWords) : '',
    },
    breakdown: [
      {
        key: 'base',
        label: '起步价',
        displayValue: '1 站',
        formulaText: '基础估值 ¥3,000',
        amount: baseAmount,
      },
      {
        key: 'span',
        label: '写作跨度',
        displayValue: `${spanYears.toFixed(1)} 年`,
        formulaText: spanFormula,
        amount: spanAmount,
      },
      {
        key: 'stock',
        label: '文章数',
        displayValue: `${formatInt(articleCount)} 篇`,
        formulaText: stockFormula,
        amount: stockAmount,
      },
      {
        key: 'depth',
        label: '篇均字数',
        displayValue: depthDisplay,
        formulaText: depthFormula,
        amount: depthAmount,
      },
      {
        key: 'activity',
        label: '近一年活跃',
        displayValue: `${a} 个活跃月`,
        formulaText: activityFormula,
        amount: activityAmount,
      },
    ],
  };
}
