import test from 'node:test';
import assert from 'node:assert/strict';

import { sanitizeRequirementConstraints, hasNumericSignal } from '../lib/agents/requirement-agent';

test('drops LLM placeholder zero/wide-open bounds', () => {
  const cleaned = sanitizeRequirementConstraints({
    budget: 0,
    target_count: 0,
    price_min: 0,
    price_max: 0,
    publication_year_min: 1900,
    publication_year_max: 2100,
    exclude_keywords: [],
  });

  assert.equal('budget' in cleaned, false);
  assert.equal('target_count' in cleaned, false);
  assert.equal('price_max' in cleaned, false);
  assert.equal('price_min' in cleaned, true, 'price_min = 0 is a harmless no-op and may stay');
  assert.equal('publication_year_min' in cleaned, false);
  assert.equal('publication_year_max' in cleaned, false);
  assert.deepEqual(cleaned.exclude_keywords, []);
});

test('keeps meaningful constraint bounds intact', () => {
  const cleaned = sanitizeRequirementConstraints({
    budget: 100,
    target_count: 500,
    price_min: 10,
    price_max: 60,
    publication_year_min: 2020,
    publication_year_max: 2025,
    author: '刘慈欣',
    exclude_keywords: ['教材'],
  });

  assert.deepEqual(cleaned, {
    budget: 100,
    target_count: 500,
    price_min: 10,
    price_max: 60,
    publication_year_min: 2020,
    publication_year_max: 2025,
    author: '刘慈欣',
    exclude_keywords: ['教材'],
  });
});

test('drops an inverted price range and blank author', () => {
  const cleaned = sanitizeRequirementConstraints({
    price_min: 80,
    price_max: 20,
    author: '   ',
  });

  assert.equal('price_max' in cleaned, false);
  assert.equal(cleaned.price_min, 80);
  assert.equal('author' in cleaned, false);
});

test('tolerates an empty constraints object', () => {
  assert.deepEqual(sanitizeRequirementConstraints({}), {});
});
test('hasNumericSignal: no number means LLM numeric constraints are hallucinated', () => {
  assert.equal(hasNumericSignal('给高中生推荐历史阅读书籍'), false);
  assert.equal(hasNumericSignal('推荐人工智能入门书籍'), false);
  assert.equal(hasNumericSignal('预算100元，推荐3本历史书'), true);
  assert.equal(hasNumericSignal('预算一百元'), true);
  assert.equal(hasNumericSignal('近3年出版的书'), true);
});
