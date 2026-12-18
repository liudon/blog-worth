import test from 'node:test';
import assert from 'node:assert/strict';
import { compareBlogs } from '../public/poster.js';
import { calculateWorth } from '../functions/_lib/worth-engine.js';

function blog(metrics) {
  return { metrics, worth: calculateWorth(metrics) };
}

const a = blog({ writingSpanYears: 7.9, articleCount: 148, avgWordCount: 515, wordSampleCount: 5, recent12mPosts: 48, recent12mActiveMonths: 9 });
const b = blog({ writingSpanYears: 2.5, articleCount: 12, avgWordCount: 0, wordSampleCount: 0, recent12mPosts: 0, recent12mActiveMonths: 0 });

test('battle uses the solo totals regardless of player order', () => {
  for (const [left, right] of [[a,b], [b,a]]) {
    const { winner, gap, rows } = compareBlogs(left, right);
    assert.equal(winner, a);
    assert.equal(gap, a.worth.totalWorth - b.worth.totalWorth);
    assert.equal(rows[1].lead, left === a ? 0 : 1);
  }
});

test('insufficient text samples do not count as a loss', () => {
  const {rows} = compareBlogs(a, b);
  assert.deepEqual(rows[2].values, ['515 字', '—']);
  assert.equal(rows[2].lead, -1);
});

test('equal valuations and rounded metrics have no winner', () => {
  const {winner, gap, rows} = compareBlogs(a, blog({...a.metrics, writingSpanYears: 7.91}));
  assert.equal(winner, null);
  assert.equal(gap, 0);
  assert.ok(rows.every(row => row.lead === -1));
});
