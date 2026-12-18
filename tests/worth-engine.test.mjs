import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateWorth, FORMULA_VERSION } from '../functions/_lib/worth-engine.js';

test('calculateWorth uses objective labels and exact base value', () => {
  const res = calculateWorth({
    writingSpanYears: 0,
    articleCount: 0,
    avgWordCount: 0,
    wordSampleCount: 0,
    recent12mActiveMonths: 0,
    recent12mPosts: 0,
  });
  assert.equal(res.formulaVersion, FORMULA_VERSION);
  assert.equal(res.totalWorth, 3000);
  assert.deepEqual(
    res.breakdown.map((b) => b.label),
    ['起步价', '写作跨度', '文章数', '篇均字数', '近一年活跃'],
  );
});

test('writingSpanYears applies ¥8,000 × √years', () => {
  const at4 = calculateWorth({ writingSpanYears: 4 });
  const at9 = calculateWorth({ writingSpanYears: 9 });

  assert.equal(at4.breakdown[1].amount, 16000);
  assert.equal(at9.breakdown[1].amount, 24000);
  assert.equal(at9.breakdown[1].formulaText, '¥8,000 × √9.0');
});

test('articleCount applies ¥3,600 × √N without piecewise cap', () => {
  const at100 = calculateWorth({ articleCount: 100 });
  const at1000 = calculateWorth({ articleCount: 1000 });
  const at4000 = calculateWorth({ articleCount: 4000 });

  assert.equal(at100.breakdown[2].amount, 36000);
  assert.equal(at1000.breakdown[2].amount, 113842);
  assert.equal(at4000.breakdown[2].amount, 227684);
});

test('avgWordCount uses ¥1,000 × √W for 1+ posts and ¥0 when empty', () => {
  const empty = calculateWorth({ articleCount: 100, avgWordCount: 0, wordSampleCount: 0 });
  assert.equal(empty.breakdown[3].amount, 0);

  const twoPosts = calculateWorth({ articleCount: 100, avgWordCount: 400, wordSampleCount: 2 });
  assert.equal(twoPosts.breakdown[3].amount, 20000);

  const at4000 = calculateWorth({ articleCount: 100, avgWordCount: 4000, wordSampleCount: 6 });
  const at9000 = calculateWorth({ articleCount: 100, avgWordCount: 9000, wordSampleCount: 6 });
  assert.equal(at4000.breakdown[3].amount, 63246);
  assert.equal(at9000.breakdown[3].amount, 94868);
});

test('recent12m activity caps activeMonths at 12 and uses ¥3,500 × months', () => {
  const at9 = calculateWorth({ recent12mActiveMonths: 9, recent12mPosts: 25 });
  const at15 = calculateWorth({ recent12mActiveMonths: 15, recent12mPosts: 100 });

  assert.equal(at9.breakdown[4].amount, 31500);
  assert.equal(at15.breakdown[4].amount, 42000);
  assert.equal(
    at15.totalWorth,
    at15.breakdown.reduce((sum, item) => sum + item.amount, 0),
  );
});
