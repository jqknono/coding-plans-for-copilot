#!/usr/bin/env node
'use strict';

const timers = require('node:timers/promises');

const GRAPHQL_URL = 'https://api.github.com/graphql';
const REQUEST_TIMEOUT_MS = 15_000;
const VERIFY_RETRY_DELAYS_MS = [1000, 3000, 5000];

const REPO_OWNER = 'jqknono';
const REPO_NAME = 'coding-plans-for-copilot';

function labelCacheKey(name) {
  return String(name || '').toLocaleLowerCase('en-US');
}

async function graphql(query, variables = {}) {
  const token = process.env.COMMUNITY_CRAWLER_TOKEN;
  if (!token) {
    throw new Error('COMMUNITY_CRAWLER_TOKEN not configured');
  }

  const response = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const error = new Error(`GitHub GraphQL HTTP ${response.status}: ${body.slice(0, 200)}`);
    error.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    throw error;
  }

  const data = await response.json();
  if (data.errors) {
    const messages = data.errors.map((e) => e.message).join('; ');
    const error = new Error(messages);
    error.retryable = data.errors.every((e) => e.type === 'INTERNAL' || e.type === 'SERVICE_UNAVAILABLE');
    throw error;
  }
  return data.data;
}

async function getRepoId() {
  const data = await graphql(
    `
      query ($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) {
          id
        }
      }
    `,
    { owner: REPO_OWNER, name: REPO_NAME },
  );
  return data.repository.id;
}

async function getDiscussionCategories() {
  const data = await graphql(
    `
      query ($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) {
          discussionCategories(first: 20) {
            nodes {
              id
              name
              slug
            }
          }
        }
      }
    `,
    { owner: REPO_OWNER, name: REPO_NAME },
  );
  return data.repository.discussionCategories.nodes;
}

async function findExistingDiscussion(sourceUrl) {
  try {
    const data = await graphql(
      `
        query ($owner: String!, $name: String!, $query: String!) {
          repository(owner: $owner, name: $name) {
            discussions(first: 5, searchQuery: $query, orderBy: { field: CREATED_AT, direction: DESC }) {
              nodes {
                id
                number
                title
                url
              }
            }
          }
        }
      `,
      { owner: REPO_OWNER, name: REPO_NAME, query: sourceUrl },
    );
    const discussions = data.repository.discussions.nodes;
    return discussions.length > 0 ? discussions[0] : null;
  } catch {
    return null;
  }
}

async function createDiscussion(repoId, categoryId, title, body) {
  const data = await graphql(
    `
      mutation CreateDiscussion($input: CreateDiscussionInput!) {
        createDiscussion(input: $input) {
          discussion {
            id
            number
            title
            url
          }
        }
      }
    `,
    { input: { repositoryId: repoId, categoryId, title, body } },
  );
  return data.createDiscussion.discussion;
}

// ─── Label helpers ───

function labelColor(name) {
  if (name.startsWith('supplier:')) return '0075ca'; // blue
  if (name.startsWith('sentiment:')) return 'e99695'; // pink
  if (name.startsWith('lang:')) return 'c5def5'; // light blue
  if (name.startsWith('topic:')) return 'bfdadc'; // teal
  return 'ededed'; // gray
}

function nextCursor(pageInfo, seen) {
  if (pageInfo?.hasNextPage === false) return null;
  const cursor = pageInfo?.endCursor;
  if (pageInfo?.hasNextPage !== true || !cursor || seen.has(cursor)) {
    throw new Error('Invalid GitHub pagination: missing or repeated cursor');
  }
  seen.add(cursor);
  return cursor;
}

async function loadAllLabelsIntoCache(labelCache) {
  let cursor = null;
  const seen = new Set();
  do {
    const data = await graphql(
      `
        query ($owner: String!, $name: String!, $cursor: String) {
          repository(owner: $owner, name: $name) {
            labels(first: 100, after: $cursor) {
              pageInfo {
                hasNextPage
                endCursor
              }
              nodes {
                id
                name
              }
            }
          }
        }
      `,
      { owner: REPO_OWNER, name: REPO_NAME, cursor },
    );

    const labels = data.repository.labels;
    for (const label of labels.nodes) {
      labelCache.set(labelCacheKey(label.name), label.id);
    }
    cursor = nextCursor(labels.pageInfo, seen);
  } while (cursor);
}

async function findLabelIdByName(tagName) {
  const data = await graphql(
    `
      query ($owner: String!, $name: String!, $labelName: String!) {
        repository(owner: $owner, name: $name) {
          label(name: $labelName) {
            id
            name
          }
        }
      }
    `,
    { owner: REPO_OWNER, name: REPO_NAME, labelName: tagName },
  );
  return data.repository.label?.id || null;
}

async function ensureLabel(labelCache, tagName) {
  const cacheKey = labelCacheKey(tagName);
  if (labelCache.has(cacheKey)) return labelCache.get(cacheKey);

  // Fetch all existing labels on first miss (repo may have >100 labels).
  if (labelCache.size === 0) {
    await loadAllLabelsIntoCache(labelCache);
    if (labelCache.has(cacheKey)) return labelCache.get(cacheKey);
  }

  try {
    const repoId = await getRepoId();
    const data = await graphql(
      `
        mutation CreateLabel($input: CreateLabelInput!) {
          createLabel(input: $input) {
            label {
              id
              name
            }
          }
        }
      `,
      { input: { repositoryId: repoId, name: tagName, color: labelColor(tagName) } },
    );
    const label = data.createLabel.label;
    labelCache.set(labelCacheKey(label.name), label.id);
    return label.id;
  } catch (error) {
    // Concurrent create or incomplete cache: recover by resolving the existing label.
    if (/already been taken|already exists/i.test(error.message || '')) {
      try {
        const existingId = await findLabelIdByName(tagName);
        if (existingId) {
          labelCache.set(cacheKey, existingId);
          console.log(`[github] reused existing label "${tagName}"`);
          return existingId;
        }
      } catch (lookupError) {
        console.warn(
          `\x1b[33m⚠️ [github] label "${tagName}" exists but lookup failed: ${lookupError.message}\x1b[0m`,
        );
      }
    }
    console.warn(`\x1b[33m⚠️ [github] cannot create label "${tagName}": ${error.message}\x1b[0m`);
    return null;
  }
}

async function addLabelsToDiscussion(discussionId, labelIds) {
  if (labelIds.length === 0) return;
  await graphql(
    `
      mutation AddLabels($labelableId: ID!, $labelIds: [ID!]!) {
        addLabelsToLabelable(input: { labelableId: $labelableId, labelIds: $labelIds }) {
          labelable {
            ... on Discussion {
              id
            }
          }
        }
      }
    `,
    { labelableId: discussionId, labelIds },
  );
}

// ─── Canonical label helpers ───

/**
 * Normalize a label segment: trim, collapse internal whitespace to single `-`.
 * e.g. "coding plan" → "coding-plan", "GPT Plus" → "GPT-Plus"
 */
function normalizeLabelSegment(segment) {
  return String(segment || '')
    .trim()
    .replace(/\s+/g, '-');
}

/**
 * Split multi-value analysis fields into individual segments.
 * Accepts arrays or comma / Chinese-comma / slash / pipe separated strings.
 */
function splitLabelValues(value) {
  if (value == null) return [];
  const parts = Array.isArray(value) ? value : String(value).split(/[,，、/|]/);
  return parts
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

/**
 * Build canonical label list from analysis.
 * Rules: split multi-value supplier/topics, trim, collapse whitespace to `-`, deduplicate.
 */
function buildCanonicalLabels(analysis) {
  const labels = new Map();
  function add(name) {
    const key = labelCacheKey(name);
    if (!labels.has(key)) labels.set(key, name);
  }
  for (const supplier of splitLabelValues(analysis?.supplier)) {
    add(`supplier:${normalizeLabelSegment(supplier)}`);
  }
  if (analysis?.sentiment) add(`sentiment:${analysis.sentiment}`);
  if (analysis?.language) add(`lang:${analysis.language}`);
  for (const topic of splitLabelValues(analysis?.topics)) {
    add(`topic:${normalizeLabelSegment(topic)}`);
  }
  return [...labels.values()];
}

// GitHub label names are unique ignoring case. Keep the first requested spelling.
function getMissingLabels(expected, actual) {
  const seen = new Set(actual.map((label) => labelCacheKey(label.name)));
  return expected.filter((name) => {
    const key = labelCacheKey(name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Ensure labels exist and attach them to a discussion (best-effort).
 */
async function ensureAndAddLabels(discussionId, discussionNumber, tags, labelCache = new Map()) {
  if (!Array.isArray(tags) || tags.length === 0) {
    return { ensuredTags: [], failedTags: [] };
  }

  const labelIds = [];
  const ensuredTags = [];
  const failedTags = [];
  for (const tagName of tags) {
    const labelId = await ensureLabel(labelCache, tagName);
    if (!labelId) {
      failedTags.push(tagName);
      continue;
    }
    labelIds.push(labelId);
    ensuredTags.push(tagName);
  }

  if (labelIds.length > 0) {
    await addLabelsToDiscussion(discussionId, labelIds);
    const target = discussionNumber != null ? `#${discussionNumber}` : discussionId;
    console.log(`[github] added ${labelIds.length} labels to ${target}: ${ensuredTags.join(', ')}`);
  }
  if (failedTags.length > 0) {
    const target = discussionNumber != null ? `#${discussionNumber}` : discussionId;
    console.warn(
      `\x1b[33m⚠️ [github] skipped ${failedTags.length} labels for ${target}: ${failedTags.join(', ')}\x1b[0m`,
    );
  }

  return { ensuredTags, failedTags };
}

// ─── Read-back verification ───

async function readDiscussion(discussionNumber) {
  const seen = new Set();
  const labels = [];
  let cursor = null;
  let discussion;
  do {
    const data = await graphql(
      `
        query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
          repository(owner: $owner, name: $name) {
            discussion(number: $number) {
              category {
                name
                slug
              }
              body
              labels(first: 100, after: $cursor) {
                totalCount
                pageInfo { hasNextPage endCursor }
                nodes {
                  name
                }
              }
            }
          }
        }
      `,
      { owner: REPO_OWNER, name: REPO_NAME, number: discussionNumber, cursor },
    );
    discussion = data.repository.discussion;
    if (!discussion) throw new Error(`Discussion #${discussionNumber} not found`);
    labels.push(...discussion.labels.nodes);
    cursor = nextCursor(discussion.labels.pageInfo, seen);
  } while (cursor);

  const count = new Set(labels.map((label) => labelCacheKey(label.name))).size;
  if (count !== discussion.labels.totalCount) {
    const error = new Error(`Incomplete label read: got ${count} of ${discussion.labels.totalCount}`);
    error.retryable = true;
    throw error;
  }
  return {
    category: discussion.category?.name ?? '',
    categorySlug: discussion.category?.slug ?? '',
    body: discussion.body ?? '',
    labels,
  };
}

async function verifyDiscussion(discussionNumber, options = {}) {
  try {
    for (let attempt = 0; ; attempt++) {
      const delay = VERIFY_RETRY_DELAYS_MS[attempt];
      let reason;
      try {
        const result = await readDiscussion(discussionNumber);
        const missing = getMissingLabels(options.expectedLabels ?? [], result.labels);
        if (!missing.length || delay === undefined) return { ...result, missingLabels: missing };
        reason = `missing labels: ${missing.join(', ')}`;
      } catch (error) {
        const transient = error.retryable || error.name === 'TimeoutError' || error.message === 'fetch failed';
        if (!transient || delay === undefined) throw error;
        reason = error.message;
      }
      console.warn(`[github] #${discussionNumber}: ${reason}, retrying read in ${delay}ms`);
      await timers.setTimeout(delay);
    }
  } catch (error) {
    if (options.throwOnError) {
      throw error;
    }
    console.warn(`\x1b[33m⚠️ [github] verification query failed for #${discussionNumber}: ${error.message}\x1b[0m`);
    return null;
  }
}

// ─── Build body (no tag line — tags go to labels) ───

function buildDiscussionBody(post, analysis, generatedAt) {
  const maxContent = 4000;
  const content = post.content.length > maxContent ? post.content.slice(0, maxContent) + '...' : post.content;

  const sourceLabel = post.source === 'v2ex' ? 'V2EX' : 'Linux.do';
  const sentimentMap = { positive: '正面', negative: '负面', neutral: '中性' };

  // Build replies section (max 10, each truncated to 300 chars)
  const replies = post.replies || [];
  const displayReplies = replies.slice(0, 10);
  const repliesSection =
    displayReplies.length > 0
      ? `## 评论 (${displayReplies.length})\n\n${displayReplies
          .map((r) => {
            const text = r.content.length > 300 ? r.content.slice(0, 300) + '...' : r.content;
            return `**${r.author}**: ${text}`;
          })
          .join('\n\n')}`
      : '*暂无评论*';

  return `> **来源**: [${sourceLabel}](${post.url})
> **作者**: ${post.author} | **发布时间**: ${post.createdAt}
> **供应商**: ${analysis.supplier || '未提及'} | **评价**: ${sentimentMap[analysis.sentiment] || analysis.sentiment}

## 摘要

${analysis.summary}

---

## 原帖内容

${content}

---

${repliesSection}

---

<sub>由社区爬虫自动生成于 ${generatedAt}</sub>`;
}

function discussionErrors(result, expectedCategory) {
  const errors = [];
  if (expectedCategory && result.category !== expectedCategory && result.categorySlug !== expectedCategory) {
    errors.push(
      `category: expected name or slug "${expectedCategory}", ` +
        `got name "${result.category}" and slug "${result.categorySlug}"`,
    );
  }
  if (result.missingLabels.length) errors.push(`missing labels: ${result.missingLabels.join(', ')}`);
  if (result.body.includes('**标签**')) errors.push('body still contains legacy tag line');
  return errors;
}

// A failed or timed-out mutation may have succeeded. Always read before repair,
// and keep the URL so the independent verifier can check the final state.
async function syncPublishedDiscussion(discussion, tags, { created, expectedCategory }) {
  const { id, number } = discussion;
  const cache = new Map();
  async function attach(names) {
    try {
      await ensureAndAddLabels(id, number, names, cache);
    } catch (error) {
      console.warn(`[github] label write failed for #${number}: ${error.message}`);
    }
  }

  try {
    // Existing discussions only need the missing labels.
    if (created) await attach(tags);
    const options = { expectedLabels: tags, throwOnError: true };
    let verified = await verifyDiscussion(number, options);
    if (verified.missingLabels.length) {
      console.warn(`[github] repairing missing labels for #${number}: ${verified.missingLabels.join(', ')}`);
      await attach(verified.missingLabels);
      verified = await verifyDiscussion(number, options);
    }

    const errors = discussionErrors(verified, expectedCategory);
    if (errors.length) throw new Error(errors.join('; '));
    console.log(`[github] verification passed for #${number}`);
  } catch (error) {
    console.warn(`[github] verification failed for #${number}: ${error.message}`);
  }
}

// ─── Main entry ───

async function createDiscussionForPost(post, analysis, generatedAt, categories) {
  const token = process.env.COMMUNITY_CRAWLER_TOKEN;
  if (!token) {
    console.log('[github] COMMUNITY_CRAWLER_TOKEN not set, skipping discussion creation');
    return null;
  }

  const tags = buildCanonicalLabels(analysis);
  const existing = await findExistingDiscussion(post.url);
  if (existing) {
    console.log(`[github] discussion already exists for ${post.id}: ${existing.url}`);
    await syncPublishedDiscussion(existing, tags, { created: false, expectedCategory: analysis.category });
    return existing.url;
  }

  const repoId = await getRepoId();
  if (!categories) {
    categories = await getDiscussionCategories();
  }

  // Pick category: use LLM-recommended category, fallback to first available
  let category = null;
  if (analysis.category) {
    category = categories.find((c) => c.name === analysis.category || c.slug === analysis.category);
  }
  if (!category && categories.length > 0) {
    category = categories[0];
    console.log(
      `\x1b[33m⚠️ [github] no matching category for "${analysis.category}", falling back to "${category.name}"\x1b[0m`,
    );
  }
  if (!category) {
    console.error(`\x1b[31m❌ [github] no categories available in repository\x1b[0m`);
    return null;
  }
  console.log(`[github] using category: "${category.name}" (${category.slug})`);

  const sourceLabel = post.source === 'v2ex' ? 'V2EX' : 'Linux.do';
  const title = `[${sourceLabel}] ${post.title}`;
  const body = buildDiscussionBody(post, analysis, generatedAt);

  try {
    const discussion = await createDiscussion(repoId, category.id, title, body);
    console.log(`[github] created discussion #${discussion.number}: ${discussion.url}`);

    await syncPublishedDiscussion(discussion, tags, {
      created: true,
      expectedCategory: analysis.category || category.name,
    });
    return discussion.url;
  } catch (error) {
    console.warn(`\x1b[31m❌ [github] failed to create discussion for ${post.id}: ${error.message}\x1b[0m`);
    return null;
  }
}

module.exports = {
  createDiscussionForPost,
  buildCanonicalLabels,
  splitLabelValues,
  normalizeLabelSegment,
  buildDiscussionBody,
  verifyDiscussion,
  discussionErrors,
  graphql,
  getRepoId,
  getDiscussionCategories,
  ensureLabel,
  ensureAndAddLabels,
  addLabelsToDiscussion,
  labelColor,
  labelCacheKey,
  getMissingLabels,
  loadAllLabelsIntoCache,
  nextCursor,
  REPO_OWNER,
  REPO_NAME,
};
