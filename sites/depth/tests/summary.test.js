import test from 'node:test';
import assert from 'node:assert/strict';
import { biasText, zoneOf, signed } from '../js/summary.js';

test('biasText uses the smaller side as the base and never prints a minus sign', () => {
  assert.equal(biasText(5970.65, 4564.34), '买单比卖单多 31%');
  assert.equal(biasText(4564.34, 5970.65), '卖单比买单多 31%');
  assert.equal(biasText(100, 100), '买单比卖单多 0%');
  assert.equal(biasText(0, 100), '只有卖单，买单未见挂单');
  assert.equal(biasText(100, 0), '只有买单，卖单未见挂单');
  assert.equal(biasText(0, 0), '暂无可见挂单');
});

test('zoneOf keeps 50 balanced and treats missing scores separately', () => {
  assert.equal(zoneOf(null).tone, 'na');
  assert.equal(zoneOf(56.7).tone, 'bid');
  assert.equal(zoneOf(53.1).tone, 'bidsoft');
  assert.equal(zoneOf(50).tone, 'flat');
  assert.equal(zoneOf(46.2).tone, 'asksoft');
  assert.equal(zoneOf(40).tone, 'ask');
  assert.equal(zoneOf(39.9).title, '卖盘明显占优');
});

test('signed prints half-up style sign and avoids negative zero', () => {
  assert.equal(signed(-0.02), '±0.0');
  assert.equal(signed(0.04), '±0.0');
  assert.equal(signed(-1.64), '−1.6');
  assert.equal(signed(5.8), '+5.8');
});
