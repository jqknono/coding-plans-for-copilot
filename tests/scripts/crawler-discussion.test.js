'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  buildCanonicalLabels,
  splitLabelValues,
  normalizeLabelSegment,
  buildDiscussionBody,
  createDiscussionForPost,
  verifyDiscussion,
  ensureLabel,
  labelCacheKey,
} = require('../../scripts/crawler/github-discussion');

const { migrateDiscussion, removeTagLineFromBody } = require('../../scripts/discussions/migrate-discussion-labels');
const {
  buildExpectedState,
  escapeWorkflowCommand,
  verifySingle,
  writeFailureSummary,
} = require('../../scripts/discussions/verify-discussion-labels');

const {
  validateAnalysis,
  parseAndValidateAnalysis,
  setAvailableCategories,
} = require('../../scripts/crawler/analyzer');

const { summarizeAnalysisOutcomes } = require('../../scripts/crawler/index');
const { KEYWORDS, matchesKeywords } = require('../../scripts/crawler/keywords');

function withEnv(name, value, fn) {
  const previous = process.env[name];
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
  try {
    return fn();
  } finally {
    if (previous === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = previous;
    }
  }
}

function loadWorkflowText() {
  return fs.readFileSync(
    path.resolve(__dirname, '..', '..', '.github', 'workflows', 'crawl-community-posts.yml'),
    'utf8',
  );
}

function loadPackageJson() {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'));
}

// ─── keywords ───

test('keywords include legacy filters and vendor names', () => {
  for (const keyword of [
    '套餐',
    'coding',
    'plan',
    'claude',
    'gpt',
    'openai',
    'kimi',
    'zhipu',
    'moonshot',
    'qwen',
    'glm',
    'deepseek',
  ]) {
    assert.ok(KEYWORDS.includes(keyword), `missing keyword: ${keyword}`);
  }
});

test('matchesKeywords is case-insensitive for vendor names', () => {
  assert.equal(matchesKeywords('Claude Code 体验'), true);
  assert.equal(matchesKeywords('OpenAI GPT-5.6'), true);
  assert.equal(matchesKeywords('DeepSeek coding plan'), true);
  assert.equal(matchesKeywords('今天天气不错'), false);
});

// ─── normalizeLabelSegment ───

test('normalizeLabelSegment: trims whitespace', () => {
  assert.equal(normalizeLabelSegment('  pricing  '), 'pricing');
});

test('normalizeLabelSegment: collapses internal spaces to single dash', () => {
  assert.equal(normalizeLabelSegment('coding plan'), 'coding-plan');
});

test('normalizeLabelSegment: collapses multiple spaces to single dash', () => {
  assert.equal(normalizeLabelSegment('GPT   Plus'), 'GPT-Plus');
});

test('normalizeLabelSegment: handles already-normalized input', () => {
  assert.equal(normalizeLabelSegment('pricing'), 'pricing');
});

// ─── buildCanonicalLabels ───

test('buildCanonicalLabels: generates all label types', () => {
  const analysis = {
    supplier: 'OpenAI',
    sentiment: 'positive',
    language: 'en',
    topics: ['pricing', 'comparison'],
  };
  const labels = buildCanonicalLabels(analysis);
  assert.deepEqual(labels.sort(), [
    'lang:en',
    'sentiment:positive',
    'supplier:OpenAI',
    'topic:comparison',
    'topic:pricing',
  ]);
});

test('buildCanonicalLabels: normalizes topic with spaces', () => {
  const analysis = { topics: ['coding plan', 'GPT Plus'] };
  const labels = buildCanonicalLabels(analysis);
  assert.ok(labels.includes('topic:coding-plan'));
  assert.ok(labels.includes('topic:GPT-Plus'));
});

test('buildCanonicalLabels: deduplicates identical labels', () => {
  const analysis = { topics: ['pricing', 'pricing'] };
  const labels = buildCanonicalLabels(analysis);
  const pricingCount = labels.filter((l) => l === 'topic:pricing').length;
  assert.equal(pricingCount, 1);
});

test('buildCanonicalLabels: handles empty analysis', () => {
  const labels = buildCanonicalLabels({});
  assert.equal(labels.length, 0);
});

test('buildCanonicalLabels: handles partial analysis', () => {
  const analysis = { sentiment: 'neutral', language: 'zh' };
  const labels = buildCanonicalLabels(analysis);
  assert.deepEqual(labels.sort(), ['lang:zh', 'sentiment:neutral']);
});

test('splitLabelValues: splits comma-separated suppliers and Chinese separators', () => {
  assert.deepEqual(splitLabelValues('Hermes, CodeX, DeepSeekV4'), ['Hermes', 'CodeX', 'DeepSeekV4']);
  assert.deepEqual(splitLabelValues('智谱，Kimi、DeepSeek'), ['智谱', 'Kimi', 'DeepSeek']);
  assert.deepEqual(splitLabelValues(['OpenAI', ' Cursor ']), ['OpenAI', 'Cursor']);
  assert.deepEqual(splitLabelValues(null), []);
});

test('buildCanonicalLabels: splits multi-supplier strings into separate labels', () => {
  const labels = buildCanonicalLabels({
    supplier: 'Hermes, CodeX, DeepSeekV4',
    sentiment: 'negative',
    language: 'zh',
    topics: ['账号管理', 'token 使用'],
  });
  assert.deepEqual(labels.sort(), [
    'lang:zh',
    'sentiment:negative',
    'supplier:CodeX',
    'supplier:DeepSeekV4',
    'supplier:Hermes',
    'topic:token-使用',
    'topic:账号管理',
  ]);
  assert.ok(!labels.some((label) => label.includes(',')));
});

test('buildCanonicalLabels: accepts supplier arrays and slash-separated topics', () => {
  const labels = buildCanonicalLabels({
    supplier: ['OpenAI', 'Anthropic'],
    topics: 'pricing / comparison',
  });
  assert.deepEqual(labels.sort(), [
    'supplier:Anthropic',
    'supplier:OpenAI',
    'topic:comparison',
    'topic:pricing',
  ]);
});

// ─── buildDiscussionBody ───

test('buildDiscussionBody: does not contain legacy tag line', () => {
  const post = {
    url: 'https://example.com/post/1',
    source: 'v2ex',
    author: 'testuser',
    createdAt: '2025-01-01',
    content: 'Test content',
    replies: [],
  };
  const analysis = {
    supplier: 'TestSupplier',
    sentiment: 'neutral',
    language: 'zh',
    topics: ['pricing'],
    summary: 'Test summary',
  };
  const body = buildDiscussionBody(post, analysis, '2025-01-01T00:00:00Z');
  assert.ok(!body.includes('**标签**'), 'Body should not contain legacy tag line');
  assert.ok(!body.includes('标签:'), 'Body should not contain legacy tag line variant');
});

test('buildDiscussionBody: contains expected sections', () => {
  const post = {
    url: 'https://example.com/post/1',
    source: 'linuxdo',
    author: 'testuser',
    createdAt: '2025-01-01',
    content: 'Test content',
    replies: [{ author: 'replier', content: 'Reply text' }],
  };
  const analysis = {
    supplier: 'TestSupplier',
    sentiment: 'positive',
    language: 'en',
    topics: ['comparison'],
    summary: 'A summary',
  };
  const body = buildDiscussionBody(post, analysis, '2025-01-01T00:00:00Z');
  assert.ok(body.includes('Linux.do'), 'Should contain source label');
  assert.ok(body.includes('testuser'), 'Should contain author');
  assert.ok(body.includes('TestSupplier'), 'Should contain supplier');
  assert.ok(body.includes('A summary'), 'Should contain summary');
  assert.ok(body.includes('Test content'), 'Should contain content');
  assert.ok(body.includes('replier'), 'Should contain reply author');
  assert.ok(body.includes('社区爬虫自动生成'), 'Should contain generation marker');
});

// ─── removeTagLineFromBody ───

test('removeTagLineFromBody: removes legacy tag line', () => {
  const body = 'Some intro\n> **标签**: supplier:OpenAI sentiment:neutral\nMore content';
  const cleaned = removeTagLineFromBody(body);
  assert.ok(!cleaned.includes('**标签**'), 'Should remove tag line');
  assert.ok(cleaned.includes('Some intro'), 'Should preserve other content');
  assert.ok(cleaned.includes('More content'), 'Should preserve other content');
});

test('removeTagLineFromBody: returns body unchanged when no tag line', () => {
  const body = 'Some intro\nMore content\nNo tags here';
  const cleaned = removeTagLineFromBody(body);
  assert.equal(cleaned, body);
});

// ─── Category selection (indirect via module structure) ───
// The category selection logic is tested via integration since it requires
// GitHub API calls. The key behavior is:
// - General category must exist → selected
// - General category missing → error (no fallback)
// This is enforced in createDiscussionForPost's code path.

// ─── Migration script: only uses analysis, not body ───
// This is verified by the migrate-discussion-labels.js implementation
// which only calls buildCanonicalLabels(analysis) and never parses body tags.

// ─── validateAnalysis ───

test('validateAnalysis: passes valid complete analysis', () => {
  const obj = {
    isRelevant: true,
    isCodingPlan: true,
    relevance: 0.9,
    supplier: 'OpenAI',
    supplierCategory: 'international-provider',
    sentiment: 'positive',
    sentimentConfidence: 0.8,
    summary: 'A post about pricing',
    topics: ['pricing', 'copilot'],
    planMentioned: 'Pro',
    language: 'en',
  };
  assert.deepEqual(validateAnalysis(obj), []);
});

test('validateAnalysis: passes valid minimal analysis', () => {
  const obj = {
    isRelevant: false,
    isCodingPlan: false,
    relevance: 0.1,
  };
  assert.deepEqual(validateAnalysis(obj), []);
});

test('validateAnalysis: rejects non-boolean isRelevant', () => {
  const errors = validateAnalysis({ isRelevant: 'yes', isCodingPlan: true, relevance: 0.5 });
  assert.ok(errors.some((e) => e.includes('isRelevant')));
});

test('validateAnalysis: rejects out-of-range relevance', () => {
  const errors = validateAnalysis({ isRelevant: true, isCodingPlan: true, relevance: 1.5 });
  assert.ok(errors.some((e) => e.includes('relevance')));
});

test('validateAnalysis: rejects invalid sentiment', () => {
  const errors = validateAnalysis({ isRelevant: true, isCodingPlan: true, relevance: 0.5, sentiment: 'happy' });
  assert.ok(errors.some((e) => e.includes('sentiment')));
});

test('validateAnalysis: rejects invalid language', () => {
  const errors = validateAnalysis({ isRelevant: true, isCodingPlan: true, relevance: 0.5, language: 'fr' });
  assert.ok(errors.some((e) => e.includes('language')));
});

test('validateAnalysis: rejects non-array topics', () => {
  const errors = validateAnalysis({ isRelevant: true, isCodingPlan: true, relevance: 0.5, topics: 'pricing' });
  assert.ok(errors.some((e) => e.includes('topics')));
});

test('validateAnalysis: rejects invalid supplierCategory', () => {
  const errors = validateAnalysis({
    isRelevant: true,
    isCodingPlan: true,
    relevance: 0.5,
    supplierCategory: 'unknown',
  });
  assert.ok(errors.some((e) => e.includes('supplierCategory')));
});

test('validateAnalysis: accepts null optional fields', () => {
  const obj = {
    isRelevant: false,
    isCodingPlan: false,
    relevance: 0.2,
    supplier: null,
    supplierCategory: null,
    sentiment: 'neutral',
    language: 'zh',
  };
  assert.deepEqual(validateAnalysis(obj), []);
});

test('validateAnalysis: rejects missing isCodingPlan', () => {
  const errors = validateAnalysis({ isRelevant: true, relevance: 0.5 });
  assert.ok(errors.some((e) => e.includes('isCodingPlan')));
});

test('validateAnalysis: requires category when categories are configured', () => {
  setAvailableCategories([{ name: '社区资讯' }]);
  const errors = validateAnalysis({ isRelevant: true, isCodingPlan: true, relevance: 0.8 });
  assert.ok(errors.some((e) => e.includes('category')));
  setAvailableCategories([]);
});

// ─── parseAndValidateAnalysis ───

test('parseAndValidateAnalysis: parses valid JSON string', () => {
  const json = '{"isRelevant":true,"isCodingPlan":true,"relevance":0.8,"sentiment":"neutral","language":"zh"}';
  const result = parseAndValidateAnalysis(json);
  assert.equal(result.isRelevant, true);
  assert.equal(result.isCodingPlan, true);
  assert.equal(result.relevance, 0.8);
});

test('parseAndValidateAnalysis: throws on invalid JSON', () => {
  assert.throws(() => parseAndValidateAnalysis('not json at all'), /invalid JSON/);
});

test('parseAndValidateAnalysis: throws on valid JSON but invalid schema', () => {
  const json = '{"isRelevant":"yes","relevance":0.5}';
  assert.throws(() => parseAndValidateAnalysis(json), /schema validation failed/);
});

// ─── Workflow/package regression guards ───

test('workflow uses publish crawler command', () => {
  const workflow = loadWorkflowText();
  assert.match(workflow, /npm run crawler:run:publish/);
});

test('workflow preserves crawler exit status while teeing logs', () => {
  const workflow = loadWorkflowText();
  assert.match(workflow, /Run community crawler[\s\S]*set -o pipefail/);
  assert.doesNotMatch(workflow, /Run community crawler[\s\S]*set \+e[\s\S]*exit 0/);
});

test('workflow verifies discussion labels without migration step', () => {
  const workflow = loadWorkflowText();
  assert.doesNotMatch(workflow, /npm run crawler:migrate-discussion-labels/);
  assert.match(workflow, /verify_discussions:[\s\S]*run:\s*npm run crawler:verify-discussion-labels/);
});

test('workflow verifies system Chrome before crawling linuxdo', () => {
  const workflow = loadWorkflowText();
  assert.match(workflow, /PLAYWRIGHT_BROWSER_CHANNEL:\s*"chrome"/);
  assert.match(
    workflow,
    /jobs:\s*crawl:[\s\S]*Verify system Chrome[\s\S]*google-chrome --version[\s\S]*Run community crawler/,
  );
});

test('cleanup npm script stays in dry-run mode by default', () => {
  const pkg = loadPackageJson();
  assert.equal(pkg.scripts['crawler:cleanup-discussions'], 'node ./scripts/discussions/cleanup-discussions.js');
});

test('buildExpectedState preserves analysis category instead of hard-coding General', () => {
  const expected = buildExpectedState({
    analysis: {
      supplier: 'OpenAI',
      sentiment: 'neutral',
      language: 'zh',
      topics: ['pricing'],
      category: '社区资讯',
    },
  });

  assert.equal(expected.expectedCategory, '社区资讯');
  assert.deepEqual(expected.labels.sort(), ['lang:zh', 'sentiment:neutral', 'supplier:OpenAI', 'topic:pricing']);
});

test('workflow command escaping preserves a single safe annotation line', () => {
  assert.equal(escapeWorkflowCommand('missing: a,b\nnext%'), 'missing%3A a%2Cb%0Anext%25');
});

test('writeFailureSummary lists discussion links and exact reasons', async () => {
  const summaryPath = path.join(process.cwd(), `verify-summary-${process.pid}.md`);
  const previousSummaryPath = process.env.GITHUB_STEP_SUMMARY;
  try {
    process.env.GITHUB_STEP_SUMMARY = summaryPath;
    await writeFailureSummary([{ discussionNumber: 213, reason: 'missing labels: supplier:opencode' }]);
    const summary = fs.readFileSync(summaryPath, 'utf8');
    assert.match(summary, /discussions\/213/);
    assert.match(summary, /missing labels: supplier:opencode/);
  } finally {
    if (previousSummaryPath === undefined) {
      delete process.env.GITHUB_STEP_SUMMARY;
    } else {
      process.env.GITHUB_STEP_SUMMARY = previousSummaryPath;
    }
    fs.rmSync(summaryPath, { force: true });
  }
});

test('verifySingle accepts category slugs and case-insensitive GitHub labels', async () => {
  const originalFetch = global.fetch;
  const previousToken = process.env.COMMUNITY_CRAWLER_TOKEN;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({
      data: {
        repository: {
          discussion: {
            category: { name: 'Announcements', slug: 'announcements' },
            body: 'Current crawler body',
            labels: labelPage(['supplier:OpenCode']),
          },
        },
      },
    }),
  });

  try {
    process.env.COMMUNITY_CRAWLER_TOKEN = 'test-token';
    const failures = [];
    const ok = await verifySingle(
      213,
      { expectedCategory: 'announcements', labels: ['supplier:opencode'] },
      failures,
    );
    assert.equal(ok, true);
    assert.deepEqual(failures, []);
  } finally {
    global.fetch = originalFetch;
    if (previousToken === undefined) {
      delete process.env.COMMUNITY_CRAWLER_TOKEN;
    } else {
      process.env.COMMUNITY_CRAWLER_TOKEN = previousToken;
    }
  }
});

// ─── Discussion read-back and repair ───

function labelPage(names, totalCount = names.length, endCursor = null) {
  return {
    nodes: names.map((name) => ({ name })),
    totalCount,
    pageInfo: { hasNextPage: endCursor !== null, endCursor },
  };
}

function discussionResponse(labels) {
  return { repository: { discussion: { category: { name: 'General' }, body: 'post', labels } } };
}

function mockGitHub(t, handler) {
  const previous = process.env.COMMUNITY_CRAWLER_TOKEN;
  process.env.COMMUNITY_CRAWLER_TOKEN = 'test-token';
  t.after(() => {
    if (previous === undefined) delete process.env.COMMUNITY_CRAWLER_TOKEN;
    else process.env.COMMUNITY_CRAWLER_TOKEN = previous;
  });
  const delays = [];
  t.mock.method(require('node:timers/promises'), 'setTimeout', async (ms) => delays.push(ms));
  t.mock.method(global, 'fetch', async (_, options) => {
    const { query, variables } = JSON.parse(options.body);
    const data = handler(query, variables);
    if (data instanceof Response) return data;
    return Response.json({ data });
  });
  return delays;
}

for (const count of [0, 20, 21, 100, 101]) {
  test(`verifyDiscussion reads all ${count} labels before comparing`, async (t) => {
    const names = Array.from({ length: count }, (_, i) => `topic:${i}`);
    if (count) names[count - 1] = 'topic:发票';
    const cursors = [];
    const delays = mockGitHub(t, (query, { cursor }) => {
      assert.match(query, /labels\(first: 100, after: \$cursor\)/);
      assert.match(query, /totalCount\s+pageInfo\s*{\s*hasNextPage\s+endCursor/);
      cursors.push(cursor);
      const start = cursor === null ? 0 : 100;
      return discussionResponse(labelPage(names.slice(start, start + 100), count, start + 100 < count ? 'p2' : null));
    });
    const result = await verifyDiscussion(564, { throwOnError: true, expectedLabels: names });
    assert.deepEqual(result.labels.map((l) => l.name), names);
    assert.deepEqual(result.missingLabels, []);
    assert.deepEqual(cursors, count > 100 ? [null, 'p2'] : [null]);
    assert.deepEqual(delays, []);
  });
}

for (const cursor of [null, 'stuck']) {
  test(`verifyDiscussion rejects a missing or repeated cursor (${cursor})`, async (t) => {
    let reads = 0;
    mockGitHub(t, () => {
      assert.ok(++reads <= 2);
      const page = labelPage(['topic:first'], 2, cursor);
      page.pageInfo.hasNextPage = true;
      return discussionResponse(page);
    });
    await assert.rejects(verifyDiscussion(564, { throwOnError: true }), /missing or repeated cursor/);
    assert.equal(reads, cursor ? 2 : 1);
  });
}

test('migration checks the next label page before attempting any writes', async (t) => {
  const first = labelPage(Array.from({ length: 100 }, (_, i) => `topic:${i}`), 101, 'p2');
  const cursors = [];
  mockGitHub(t, (query, { cursor }) => {
    assert.match(query, /^\s*query/);
    cursors.push(cursor);
    return discussionResponse(cursor ? labelPage(['topic:OpenAI'], 101) : first);
  });
  const discussion = { number: 564, category: { name: 'General' }, labels: first, body: 'post' };
  assert.equal(await migrateDiscussion(discussion, ['topic:openai'], new Map(), 'C'), 'skipped');
  assert.deepEqual(cursors, [null, 'p2']);
});

test('verifySingle retries transient errors and delayed labels without writing', async (t) => {
  let reads = 0;
  const delays = mockGitHub(t, (query) => {
    assert.match(query, /^\s*query/);
    reads++;
    if (reads === 1) throw new TypeError('fetch failed');
    if (reads === 2) return new Response('unavailable', { status: 503 });
    return discussionResponse(labelPage(reads === 3 ? [] : ['topic:发票']));
  });
  assert.equal(await verifySingle(564, { labels: ['topic:发票'] }), true);
  assert.deepEqual(delays, [1000, 3000, 5000]);
});

test('verifySingle rejects an incomplete response even when expected labels are present', async (t) => {
  t.mock.method(console, 'error', () => {});
  const delays = mockGitHub(t, () => discussionResponse(labelPage(['topic:发票'], 2)));
  const failures = [];
  assert.equal(await verifySingle(564, { labels: ['topic:发票'] }, failures), false);
  assert.match(failures[0].reason, /Incomplete label read/);
  assert.deepEqual(delays, [1000, 3000, 5000]);
});

test('verifySingle reports persistent missing labels without mutation or retrying permission errors', async (t) => {
  t.mock.method(console, 'error', () => {});
  const queries = [];
  const delays = mockGitHub(t, (query, { number }) => {
    queries.push(query);
    if (number === 565) return new Response('forbidden', { status: 403 });
    return discussionResponse(labelPage([]));
  });
  const failures = [];
  for (const number of [564, 565]) {
    assert.equal(await verifySingle(number, { labels: ['topic:发票'] }, failures), false);
  }
  assert.equal(failures[0].reason, 'missing labels: topic:发票');
  assert.match(failures[1].reason, /HTTP 403/);
  assert.equal(queries.length, 5);
  assert.ok(queries.every((query) => /^\s*query/.test(query)));
  assert.deepEqual(delays, [1000, 3000, 5000]);
});

for (const scenario of ['delayed', 'repaired', 'persistent', 'existing', 'write timeout', 'incomplete read']) {
  test(`publish verifies labels and preserves the Discussion URL: ${scenario}`, async (t) => {
    const discussion = { id: 'D', number: 564, url: 'https://example.com/discussions/564' };
    const writes = [];
    const messages = [];
    for (const method of ['log', 'warn']) t.mock.method(console, method, (line) => messages.push(line));
    let reads = 0;
    const delays = mockGitHub(t, (query, variables) => {
      if (query.includes('searchQuery:')) {
        return { repository: { discussions: { nodes: scenario === 'existing' ? [discussion] : [] } } };
      }
      if (query.includes('mutation CreateDiscussion')) return { createDiscussion: { discussion } };
      if (query.includes('mutation AddLabels')) {
        writes.push(variables.labelIds);
        if (scenario === 'write timeout') throw new DOMException('timeout', 'TimeoutError');
        return { addLabelsToLabelable: { labelable: { id: 'D' } } };
      }
      if (query.includes('discussion(number:')) {
        reads++;
        if (scenario === 'incomplete read') return discussionResponse(labelPage(['topic:OpenAI'], 2));
        const complete =
          scenario === 'write timeout' ||
          (scenario === 'delayed' && reads > 1) ||
          (scenario === 'repaired' && writes.length === 2) ||
          (scenario === 'existing' && writes.length === 1);
        return discussionResponse(labelPage(complete ? ['topic:OpenAI', 'topic:发票'] : ['topic:OpenAI']));
      }
      if (query.includes('labels(first:')) {
        const labels = labelPage(['topic:OpenAI', 'topic:发票']);
        labels.nodes.forEach((label, i) => { label.id = `L${i}`; });
        return { repository: { labels } };
      }
      if (query.includes('repository(owner:')) return { repository: { id: 'R' } };
      throw new Error('unexpected query');
    });
    const url = await createDiscussionForPost(
      { id: 'post', content: 'post', url: 'https://example.com/post' },
      { topics: ['openai', 'OpenAI', '发票'], category: 'General' },
      '2026-12-27',
      [{ id: 'C', name: 'General' }],
    );
    assert.equal(url, discussion.url);
    const expectedWrites = scenario === 'existing' ? [] : [['L0', 'L1']];
    if (['repaired', 'persistent', 'existing'].includes(scenario)) expectedWrites.push(['L1']);
    assert.deepEqual(writes, expectedWrites);
    const failed = scenario === 'persistent' || scenario === 'incomplete read';
    assert.equal(messages.some((line) => line.includes('verification passed')), !failed);
    const failure = messages.find((line) => line.includes('verification failed for #564'));
    assert.equal(Boolean(failure), failed);
    if (scenario === 'persistent') assert.match(failure, /missing labels: topic:发票/);
    if (scenario === 'incomplete read') assert.match(failure, /Incomplete label read/);
    if (scenario === 'delayed') assert.deepEqual(delays, [1000]);
    if (scenario === 'repaired') assert.deepEqual(delays, [1000, 3000, 5000]);
    if (scenario === 'write timeout') assert.equal(reads, 1);
  });
}

// ─── Linux.do fallback regression ───

function makePlaywrightMock(handler) {
  return async () => ({
    newContext: async () => ({
      newPage: async () => ({
        goto: async (url) => {
          const result = await handler(url);
          return {
            status: () => result.status || 200,
            text: async () => result.text || '',
          };
        },
        evaluate: async () => '',
        close: async () => {},
      }),
      close: async () => {},
    }),
    close: async () => {},
  });
}

function loadLinuxDoModule() {
  const modulePath = require.resolve('../../scripts/crawler/sources/linuxdo');
  delete require.cache[modulePath];
  return require('../../scripts/crawler/sources/linuxdo');
}

test('parseRssItems extracts topic metadata from Discourse RSS', () => {
  const { parseRssItems, parseTopicIdFromUrl } = loadLinuxDoModule();
  const xml = `<?xml version="1.0" encoding="UTF-8" ?>
  <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
    <channel>
      <item>
        <title><![CDATA[LinuxDo coding plan 体验]]></title>
        <link>https://linux.do/t/topic/2587604</link>
        <description><![CDATA[<p>coding plan details</p>]]></description>
        <dc:creator><![CDATA[tester]]></dc:creator>
        <category>前沿快讯</category>
        <guid>linux.do-topic-2587604</guid>
        <pubDate>Wed, 15 Jul 2026 04:48:43 +0000</pubDate>
      </item>
    </channel>
  </rss>`;

  assert.equal(parseTopicIdFromUrl('https://linux.do/t/topic/2587604'), 2587604);
  const items = parseRssItems(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 2587604);
  assert.equal(items[0].title, 'LinuxDo coding plan 体验');
  assert.equal(items[0].author, 'tester');
  assert.match(items[0].excerpt, /coding plan details/);
  assert.equal(items[0].created_at, '2026-07-15T04:48:43.000Z');
});

test('fetchLinuxDoPosts prefers RSS list then fetches JSON detail via Playwright', async () => {
  const originalFetch = global.fetch;
  const playwright = require('playwright');
  const originalLaunch = playwright.chromium.launch;

  let fetchCalls = 0;
  let gotoUrls = [];

  global.fetch = async (url) => {
    fetchCalls += 1;
    if (String(url).includes('/latest.rss')) {
      return {
        ok: false,
        status: 403,
        text: async () => '<html><title>Just a moment...</title></html>',
      };
    }
    throw new Error(`unexpected direct fetch: ${url}`);
  };

  playwright.chromium.launch = makePlaywrightMock(async (url) => {
    gotoUrls.push(url);
    if (url.includes('/latest.rss')) {
      return {
        status: 200,
        text: `<?xml version="1.0" encoding="UTF-8" ?>
        <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <channel>
            <item>
              <title>LinuxDo coding plan post</title>
              <link>https://linux.do/t/topic/123</link>
              <description><![CDATA[<p>coding plan summary</p>]]></description>
              <dc:creator>rss-author</dc:creator>
              <guid>linux.do-topic-123</guid>
              <pubDate>Sun, 05 Apr 2026 00:00:00 +0000</pubDate>
            </item>
          </channel>
        </rss>`,
      };
    }
    if (url.includes('/t/123.json')) {
      return {
        status: 200,
        text: JSON.stringify({
          post_stream: {
            posts: [
              {
                cooked: '<p>coding plan details</p>',
                username: 'tester',
                created_at: '2026-04-05T00:00:00.000Z',
              },
            ],
          },
        }),
      };
    }
    return { status: 404, text: 'not found' };
  });

  try {
    const posts = await withEnv('CRAWLER_LINUXDO_PAGES', '1', async () =>
      withEnv('CRAWLER_LINUXDO_DELAY_MS', '0', async () => {
        const { fetchLinuxDoPosts } = loadLinuxDoModule();
        return fetchLinuxDoPosts({ failures: [] });
      }),
    );

    assert.equal(fetchCalls, 1);
    assert.ok(gotoUrls.some((url) => url.includes('/latest.rss')));
    assert.ok(gotoUrls.some((url) => url.includes('/t/123.json')));
    assert.equal(posts.length, 1);
    assert.equal(posts[0].id, 'linuxdo-123');
    assert.equal(posts[0].author, 'tester');
    assert.match(posts[0].content, /coding plan details/);
  } finally {
    playwright.chromium.launch = originalLaunch;
    global.fetch = originalFetch;
    delete require.cache[require.resolve('../../scripts/crawler/sources/linuxdo')];
  }
});

test('fetchLinuxDoPosts falls back to JSON list when RSS fails', async () => {
  const originalFetch = global.fetch;
  const playwright = require('playwright');
  const originalLaunch = playwright.chromium.launch;

  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return {
      ok: false,
      status: 403,
      text: async () => '<html><title>Just a moment...</title></html>',
    };
  };

  playwright.chromium.launch = makePlaywrightMock(async (url) => {
    if (url.includes('/latest.rss')) {
      return { status: 429, text: 'Too Many Requests' };
    }
    if (url.includes('/latest.json')) {
      return {
        status: 200,
        text: JSON.stringify({
          topic_list: {
            topics: [
              {
                id: 456,
                title: 'LinuxDo coding plan post',
                excerpt: 'coding plan',
                slug: 'linuxdo-coding-plan-post',
                created_at: '2026-04-05T00:00:00.000Z',
              },
            ],
          },
        }),
      };
    }
    if (url.includes('/t/456.json')) {
      return {
        status: 200,
        text: JSON.stringify({
          post_stream: {
            posts: [
              {
                cooked: '<p>coding plan details</p>',
                username: 'tester',
                created_at: '2026-04-05T00:00:00.000Z',
              },
            ],
          },
        }),
      };
    }
    return { status: 404, text: 'not found' };
  });

  try {
    const posts = await withEnv('CRAWLER_LINUXDO_PAGES', '1', async () =>
      withEnv('CRAWLER_LINUXDO_DELAY_MS', '0', async () =>
        withEnv('CRAWLER_LINUXDO_MAX_RETRIES', '1', async () =>
          withEnv('CRAWLER_LINUXDO_RETRY_BASE_MS', '1', async () => {
            const { fetchLinuxDoPosts } = loadLinuxDoModule();
            return fetchLinuxDoPosts({ failures: [] });
          }),
        ),
      ),
    );

    assert.ok(fetchCalls >= 1);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].id, 'linuxdo-456');
  } finally {
    playwright.chromium.launch = originalLaunch;
    global.fetch = originalFetch;
    delete require.cache[require.resolve('../../scripts/crawler/sources/linuxdo')];
  }
});

test('fetchLinuxDoPosts retries Playwright 429 with backoff before succeeding', async () => {
  const originalFetch = global.fetch;
  const playwright = require('playwright');
  const originalLaunch = playwright.chromium.launch;

  let rssAttempts = 0;
  global.fetch = async () => ({
    ok: false,
    status: 403,
    text: async () => '<html><title>Just a moment...</title></html>',
  });

  playwright.chromium.launch = makePlaywrightMock(async (url) => {
    if (url.includes('/latest.rss')) {
      rssAttempts += 1;
      if (rssAttempts < 3) {
        return { status: 429, text: 'Too Many Requests' };
      }
      return {
        status: 200,
        text: `<?xml version="1.0" encoding="UTF-8" ?>
        <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <channel>
            <item>
              <title>LinuxDo coding plan post</title>
              <link>https://linux.do/t/topic/789</link>
              <description><![CDATA[<p>coding plan summary</p>]]></description>
              <dc:creator>rss-author</dc:creator>
              <guid>linux.do-topic-789</guid>
              <pubDate>Sun, 05 Apr 2026 00:00:00 +0000</pubDate>
            </item>
          </channel>
        </rss>`,
      };
    }
    if (url.includes('/t/789.json')) {
      return {
        status: 200,
        text: JSON.stringify({
          post_stream: {
            posts: [
              {
                cooked: '<p>coding plan details</p>',
                username: 'tester',
                created_at: '2026-04-05T00:00:00.000Z',
              },
            ],
          },
        }),
      };
    }
    return { status: 404, text: 'not found' };
  });

  try {
    const posts = await withEnv('CRAWLER_LINUXDO_PAGES', '1', async () =>
      withEnv('CRAWLER_LINUXDO_DELAY_MS', '0', async () =>
        withEnv('CRAWLER_LINUXDO_MAX_RETRIES', '3', async () =>
          withEnv('CRAWLER_LINUXDO_RETRY_BASE_MS', '1', async () => {
            const { fetchLinuxDoPosts } = loadLinuxDoModule();
            return fetchLinuxDoPosts({ failures: [] });
          }),
        ),
      ),
    );

    assert.equal(rssAttempts, 3);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].id, 'linuxdo-789');
  } finally {
    playwright.chromium.launch = originalLaunch;
    global.fetch = originalFetch;
    delete require.cache[require.resolve('../../scripts/crawler/sources/linuxdo')];
  }
});

test('summarizeAnalysisOutcomes groups selected and skipped posts', () => {
  const summary = summarizeAnalysisOutcomes(
    [
      {
        post: { id: 'a' },
        analysis: { isCodingPlan: true, isRelevant: true, relevance: 0.9 },
      },
      {
        post: { id: 'b' },
        analysis: { isCodingPlan: false, isRelevant: false, relevance: 0.2 },
      },
      {
        post: { id: 'c' },
        analysis: { isCodingPlan: true, isRelevant: false, relevance: 0.8 },
      },
      {
        post: { id: 'd' },
        analysis: { isCodingPlan: true, isRelevant: true, relevance: 0.4 },
      },
      {
        post: { id: 'e' },
        analysis: { analysisError: true, error: 'timeout' },
      },
    ],
    0.7,
  );

  assert.deepEqual(summary, {
    totalAnalyzed: 5,
    selected: 1,
    analysisErrors: 1,
    notCodingPlan: 1,
    notRelevant: 1,
    belowThreshold: 1,
  });
});

// ─── ensureLabel pagination / conflict recovery ───

test('ensureLabel pages through more than 100 existing labels', async () => {
  const originalFetch = global.fetch;
  let labelListCalls = 0;

  global.fetch = async (_url, options = {}) => {
    const body = JSON.parse(options.body || '{}');
    const query = body.query || '';

    if (query.includes('labels(first: 100')) {
      labelListCalls += 1;
      if (labelListCalls === 1) {
        return {
          ok: true,
          json: async () => ({
            data: {
              repository: {
                labels: {
                  pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
                  nodes: Array.from({ length: 100 }, (_, i) => ({
                    id: `L${i}`,
                    name: `topic:page1-${i}`,
                  })),
                },
              },
            },
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({
          data: {
            repository: {
              labels: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [{ id: 'L-huoshan', name: 'supplier:火山引擎' }],
              },
            },
          },
        }),
      };
    }

    throw new Error(`unexpected GraphQL query: ${query.slice(0, 80)}`);
  };

  try {
    process.env.COMMUNITY_CRAWLER_TOKEN = process.env.COMMUNITY_CRAWLER_TOKEN || 'test-token';
    const cache = new Map();
    const labelId = await ensureLabel(cache, 'supplier:火山引擎');
    assert.equal(labelId, 'L-huoshan');
    assert.equal(labelListCalls, 2);
    assert.equal(cache.get('supplier:火山引擎'), 'L-huoshan');
  } finally {
    global.fetch = originalFetch;
  }
});

test('ensureLabel reuses existing labels case-insensitively', async () => {
  const originalFetch = global.fetch;
  let createCalls = 0;

  global.fetch = async (_url, options = {}) => {
    const body = JSON.parse(options.body || '{}');
    const query = body.query || '';
    if (query.includes('labels(first: 100')) {
      return {
        ok: true,
        json: async () => ({
          data: {
            repository: {
              labels: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [{ id: 'L-opencode', name: 'supplier:OpenCode' }],
              },
            },
          },
        }),
      };
    }
    if (query.includes('createLabel')) createCalls += 1;
    throw new Error(`unexpected GraphQL query: ${query.slice(0, 80)}`);
  };

  try {
    process.env.COMMUNITY_CRAWLER_TOKEN = process.env.COMMUNITY_CRAWLER_TOKEN || 'test-token';
    const cache = new Map();
    const labelId = await ensureLabel(cache, 'supplier:opencode');
    assert.equal(labelId, 'L-opencode');
    assert.equal(createCalls, 0);
    assert.equal(cache.get(labelCacheKey('supplier:OpenCode')), 'L-opencode');
  } finally {
    global.fetch = originalFetch;
  }
});

test('ensureLabel reuses existing label when create returns already taken', async () => {
  const originalFetch = global.fetch;
  let createCalls = 0;
  let lookupCalls = 0;

  global.fetch = async (_url, options = {}) => {
    const body = JSON.parse(options.body || '{}');
    const query = body.query || '';

    if (query.includes('labels(first: 100')) {
      return {
        ok: true,
        json: async () => ({
          data: {
            repository: {
              labels: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
        }),
      };
    }

    if (query.includes('mutation CreateLabel') || query.includes('createLabel')) {
      createCalls += 1;
      return {
        ok: true,
        json: async () => ({
          errors: [{ message: 'Name has already been taken' }],
        }),
      };
    }

    if (query.includes('label(name:') || query.includes('$labelName')) {
      lookupCalls += 1;
      return {
        ok: true,
        json: async () => ({
          data: {
            repository: {
              label: { id: 'L-existing', name: 'supplier:火山引擎' },
            },
          },
        }),
      };
    }

    if (query.includes('repository(owner:') && query.includes('id')) {
      return {
        ok: true,
        json: async () => ({
          data: {
            repository: { id: 'R_repo' },
          },
        }),
      };
    }

    throw new Error(`unexpected GraphQL query: ${query.slice(0, 120)}`);
  };

  try {
    process.env.COMMUNITY_CRAWLER_TOKEN = process.env.COMMUNITY_CRAWLER_TOKEN || 'test-token';
    const cache = new Map();
    const labelId = await ensureLabel(cache, 'supplier:火山引擎');
    assert.equal(labelId, 'L-existing');
    assert.equal(createCalls, 1);
    assert.equal(lookupCalls, 1);
    assert.equal(cache.get('supplier:火山引擎'), 'L-existing');
  } finally {
    global.fetch = originalFetch;
  }
});

