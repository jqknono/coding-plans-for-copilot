'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  filterPlanTrackingProviders,
  isExcludedPlanTrackingProvider,
  normalizePlanServiceDetails,
} = require('../../scripts/fetch-openrouter-provider-plans.js');

test('plan tracking excludes Chutes but retains its OpenRouter provider for metrics matching', () => {
  const chutes = { slug: 'chutes', name: 'Chutes' };
  const cerebras = { slug: 'cerebras', name: 'Cerebras' };
  const openrouterProviders = [chutes, cerebras];
  const targets = [
    { openrouterProvider: chutes, providerId: 'chutes-ai' },
    { openrouterProvider: cerebras, providerId: 'cerebras-code' },
  ];

  assert.equal(isExcludedPlanTrackingProvider(chutes), true);
  assert.deepEqual(filterPlanTrackingProviders(targets), [targets[1]]);
  assert.deepEqual(openrouterProviders, [chutes, cerebras]);
});

test('normalizePlanServiceDetails fills concise fallback for plans without details', () => {
  const plans = normalizePlanServiceDetails([
    {
      name: '官网价格参考',
      currentPriceText: '$4/mo',
      serviceDetails: null,
    },
  ]);

  assert.deepEqual(plans[0].serviceDetails, ['官网价格页参考，具体权益以官网说明为准']);
});

test('normalizePlanServiceDetails reuses shared details for sibling plans', () => {
  const plans = normalizePlanServiceDetails([
    {
      name: 'Pro',
      currentPriceText: '$20/mo',
      serviceDetails: ['Included usage: 1,000 credits'],
    },
    {
      name: 'Team',
      currentPriceText: '$40/mo',
      serviceDetails: null,
    },
  ]);

  assert.deepEqual(plans[1].serviceDetails, ['Included usage: 1,000 credits']);
});
