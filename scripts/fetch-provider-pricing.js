#!/usr/bin/env node

'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs/promises');
const path = require('node:path');

const OUTPUT_FILE = path.resolve(__dirname, '..', 'assets', 'provider-pricing.json');
const REQUEST_TIMEOUT_MS = 15_000;
const TASK_TIMEOUT_MS = 120_000;
const TASK_CONCURRENCY = 3;

const PROVIDER_IDS = {
  ZHIPU: 'zhipu-ai',
  KIMI: 'kimi-ai',
  XFYUN: 'xfyun-ai',
  VOLCENGINE: 'volcengine-ai',
  MINIMAX: 'minimax-ai',
  ALIYUN: 'aliyun-ai',
  ALIYUN_TOKEN: 'aliyun-token-plan',
  BAIDU: 'baidu-qianfan-ai',
  TENCENT: 'tencent-cloud-ai',
  TENCENT_TOKEN: 'tencent-cloud-token-plan',
  JDCLOUD: 'jdcloud-ai',
  KWAIKAT: 'kwaikat-ai',
  XAIO: 'x-aio',
  COMPSHARE: 'compshare-ai',
  XIAOMI: 'xiaomi-mimo',
  OPENCODE: 'opencode',
  ROOCODE: 'roocode',
  GITHUB_COPILOT: 'github-copilot',
  HUAWEI_TOKEN: 'huawei-token-plan',
  MTHREADS: 'mthreads-coding-plan',
  STEPFUN: 'stepfun-step-plan',
  CUCLOUD: 'cucloud-coding-plan',
  SCNET: 'scnet-coding-plan',
  CEREBRAS_CODE: 'cerebras-code',
  SYNTHETIC: 'synthetic-ai',
  CHUTES: 'chutes-ai',
  KILO_PASS: 'kilo-pass',
  CHATGPT_CODEX: 'chatgpt-codex',
  CLAUDE_CODE: 'claude-code',
  GOOGLE_AI: 'google-ai',
  XAI_GROK: 'xai-grok',
  DEVIN: 'devin-ai',
};

const KIMI_MEMBERSHIP_LEVEL_LABELS = {
  LEVEL_FREE: '免费试用',
  LEVEL_TRIAL: '试用会员',
  LEVEL_BASIC: '基础会员',
  LEVEL_INTERMEDIATE: '进阶会员',
  LEVEL_ADVANCED: '高级会员',
  LEVEL_STANDARD: '旗舰会员',
};

const KIMI_DOMESTIC_MEMBERSHIP_URL = 'https://www.kimi.com/help/membership/membership-pricing';
const KIMI_OVERSEAS_CODE_URL = 'https://www.kimi.com/code';
const KIMI_GOODS_API_URL = 'https://www.kimi.com/apiv2/kimi.gateway.order.v1.GoodsService/ListGoods';
const KIMI_DOMESTIC_PLAN_NAMES = ['Adagio', 'Andante', 'Moderato', 'Allegretto', 'Allegro'];
const VOLCENGINE_CODING_PLAN_URL = 'https://www.volcengine.com/activity/codingplan';
const VOLCENGINE_PRICE_API_URL = 'https://www.volcengine.com/api/sales/calculatePriceV5';
const VOLCENGINE_PLAN_CONFIGURATIONS = {
  LITE: 'Coding_Plan_Lite_monthly',
  PRO: 'Coding_Plan_Pro_monthly',
};
const TENCENT_CODING_PLAN_DOC_URL = 'https://cloud.tencent.com/document/product/1823/130092';
const TENCENT_CODING_PLAN_NAVIGATION_OPTIONS = {
  waitUntil: 'commit',
  timeout: 30_000,
};
const KIMI_REGION_LABELS = {
  REGION_CN: '大陆',
  REGION_MAINLAND: '大陆',
  REGION_OVERSEA: '海外',
};
const KIMI_CURRENCY_LABELS = {
  CNY: '人民币（CNY）',
  RMB: '人民币（CNY）',
  USD: '美元（USD）',
};

const COMMON_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
};
const REQUEST_CONTEXT = new AsyncLocalStorage();

const HTML_ENTITIES = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
};

const CNY_CURRENCY_HINT = /(¥|￥|元|人民币|\b(?:CNY|RMB)\b)/i;
const USD_CURRENCY_HINT = /(\$|\b(?:USD|US\$)\b|美元|dollar)/i;
const STALE_PROVIDER_NOTICE = '最近一次抓取解析失败，当前展示的是上次成功抓取结果，可能信息已过时。';

function decodeHtml(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .replace(/&(lt|gt|amp|quot|#39|nbsp);/g, (match) => HTML_ENTITIES[match] || match)
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(value) {
  return decodeHtml(String(value || '').replace(/<[^>]+>/g, ' '));
}

function htmlToVisibleText(html) {
  const blockTag = 'p|div|tr|h[1-6]|li|section|article|blockquote|table|thead|tbody|ul|ol';
  const withBreaks = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(new RegExp(`</(?:${blockTag}|figcaption)>`, 'gi'), '\n')
    .replace(new RegExp(`<(?:${blockTag})\\b[^>]*>`, 'gi'), '\n');

  return withBreaks
    .split('\n')
    .map((line) => stripTags(line))
    .filter(Boolean)
    .join('\n');
}

function normalizeText(value) {
  return decodeHtml(decodeUnicodeLiteral(String(value || '')).replace(/\s+/g, ' ')).trim();
}

function decodeUnicodeLiteral(value) {
  return String(value || '').replace(/\\u([0-9a-fA-F]{4})/g, (_, code) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  );
}

function isPriceLike(text) {
  const value = normalizeText(text);
  if (!value) {
    return false;
  }
  if (/(免费|free|0\s*成本)/i.test(value)) {
    return true;
  }
  if (!/\d/.test(value)) {
    return false;
  }
  return /(¥|￥|元|首月|\/\s*[年月日次])/i.test(value);
}

function parsePriceText(text) {
  const value = normalizeText(text);
  if (!value) {
    return {
      amount: null,
      text: null,
      unit: null,
    };
  }
  if (/(免费|free|0\s*成本)/i.test(value)) {
    return {
      amount: 0,
      text: value,
      unit: null,
    };
  }
  const numberMatch = value.match(/([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)/);
  const amount = numberMatch ? Number(numberMatch[1].replace(/,/g, '')) : null;
  const unitMatch = value.match(/\/\s*([^\s)）]+)/);
  const unit = unitMatch ? unitMatch[1].trim() : null;
  return {
    amount: Number.isFinite(amount) ? amount : null,
    text: value,
    unit,
  };
}

function compactInlineText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectCurrencyFromText(text, fallback = 'USD') {
  const value = compactInlineText(text);
  if (!value) {
    return fallback;
  }
  if (CNY_CURRENCY_HINT.test(value)) {
    return 'CNY';
  }
  if (USD_CURRENCY_HINT.test(value)) {
    return 'USD';
  }
  return fallback;
}

function normalizeMoneyTextByCurrency(rawValue, fallbackCurrency = 'USD') {
  const text = compactInlineText(rawValue);
  if (!text) {
    return null;
  }
  if (/(免费|free)/i.test(text)) {
    return text;
  }
  if (!/[0-9]/.test(text)) {
    return text;
  }

  const currency = detectCurrencyFromText(text, fallbackCurrency);
  const normalizedText = text
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s+/g, ' ')
    .trim();

  if (currency === 'CNY') {
    let normalized = normalizedText
      .replace(/[￥]/g, '¥')
      .replace(/人民币/gi, '')
      .replace(/\s*元(?=\s*\/|\s*$)/g, '')
      .trim();
    if (!/^¥/.test(normalized) && /^[0-9]/.test(normalized)) {
      normalized = `¥${normalized}`;
    }
    return normalized.replace(/^¥\s+/, '¥');
  }

  let normalized = normalizedText
    .replace(/[￥¥]/g, '')
    .replace(/人民币|元/g, '')
    .replace(/\b(?:USD|US\$)\b/gi, '')
    .trim();
  if (!/^\$/.test(normalized) && /^[0-9]/.test(normalized)) {
    normalized = `$${normalized}`;
  }
  return normalized.replace(/^\$\s+/, '$');
}

function normalizePlanCurrencySymbols(plan) {
  if (!plan || typeof plan !== 'object') {
    return plan;
  }
  const currencyHintText = [plan.currentPriceText, plan.originalPriceText, plan.notes]
    .map((value) => compactInlineText(value))
    .filter(Boolean)
    .join(' | ');
  const fallbackCurrency = detectCurrencyFromText(currencyHintText, 'USD');

  return {
    ...plan,
    currentPriceText: normalizeMoneyTextByCurrency(plan.currentPriceText, fallbackCurrency),
    originalPriceText: normalizeMoneyTextByCurrency(plan.originalPriceText, fallbackCurrency),
    notes:
      typeof plan.notes === 'string' && plan.notes.trim()
        ? plan.notes
            .split(/([；;])/)
            .map((part) => {
              if (part === '；' || part === ';') {
                return part;
              }
              return normalizeMoneyTextByCurrency(part, fallbackCurrency) || compactInlineText(part);
            })
            .join('')
            .replace(/\s+/g, ' ')
            .trim()
        : plan.notes || null,
  };
}

function normalizeProviderCurrencySymbols(providers) {
  return (providers || []).map((provider) => ({
    ...provider,
    plans: (provider?.plans || []).map((plan) => normalizePlanCurrencySymbols(plan)),
  }));
}

function dedupePlans(plans) {
  const seen = new Set();
  const result = [];
  for (const plan of plans) {
    const key = [
      String(plan.name || '').toLowerCase(),
      String(plan.currentPriceText || '').toLowerCase(),
      String(plan.originalPriceText || '').toLowerCase(),
      String(plan.notes || '').toLowerCase(),
      (Array.isArray(plan.serviceDetails) ? plan.serviceDetails : [])
        .map((item) => String(item || '').toLowerCase())
        .join('|'),
    ].join('|');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(plan);
  }
  return result;
}

async function fetchText(url, options = {}) {
  const context = REQUEST_CONTEXT.getStore() || {};
  const { timeoutMs: timeoutOverride, signal: optionSignal, ...fetchOptions } = options;
  const timeoutMs = Number.isFinite(timeoutOverride) ? timeoutOverride : context.timeoutMs || REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const linkedSignals = [context.signal, optionSignal].filter(Boolean);
  const linkedAbortHandlers = [];
  let timedOut = false;

  for (const linkedSignal of linkedSignals) {
    if (linkedSignal.aborted) {
      controller.abort();
      break;
    }
    const onAbort = () => controller.abort();
    linkedSignal.addEventListener('abort', onAbort, { once: true });
    linkedAbortHandlers.push({ linkedSignal, onAbort });
  }
  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(url, {
      headers: COMMON_HEADERS,
      ...fetchOptions,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Request failed: ${url} -> ${response.status}`);
    }
    return await response.text();
  } catch (error) {
    if (timedOut) {
      throw new Error(`Request timed out after ${timeoutMs}ms: ${url}`);
    }
    if (controller.signal.aborted) {
      throw new Error(`Request aborted: ${url}`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutHandle);
    for (const { linkedSignal, onAbort } of linkedAbortHandlers) {
      linkedSignal.removeEventListener('abort', onAbort);
    }
  }
}

async function fetchJson(url, options = {}) {
  const text = await fetchText(url, options);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON from ${url}: ${error.message}`);
  }
}

function isRetryableFetchError(error) {
  const message = error?.message || String(error || 'unknown error');
  return /(?:\b5\d{2}\b)|fetch failed|timeout|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|UND_ERR/i.test(
    message,
  );
}

async function fetchTextWithRetry(url, options = {}, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetchText(url, options);
    } catch (error) {
      lastError = error;
      if (!isRetryableFetchError(error) || attempt >= attempts) {
        break;
      }
      await waitForMs(400 * attempt);
    }
  }
  throw lastError;
}

async function fetchJsonWithRetry(url, options = {}, attempts = 3) {
  const text = await fetchTextWithRetry(url, options, attempts);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON from ${url}: ${error.message}`);
  }
}

function extractRows(html) {
  const rows = [];
  const matches = html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const match of matches) {
    const cells = [...match[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((cell) => stripTags(cell[1]));
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  return rows;
}

function formatAmount(amount) {
  if (!Number.isFinite(amount)) {
    return null;
  }
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/\.?0+$/, '');
}

function parseAmountFromPriceText(value) {
  const match = normalizeText(value).match(/([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)/);
  return match ? Number(match[1].replace(/,/g, '')) : null;
}

function normalizeServiceDetails(values) {
  const list = Array.isArray(values) ? values : values ? [values] : [];
  const normalized = unique(
    list
      .flatMap((value) => String(value || '').split(/[\r\n;；]+/))
      .map((value) => normalizeText(value))
      .filter(Boolean),
  );
  return normalized.length > 0 ? normalized : null;
}

function buildServiceDetailsFromRows(rows, column, options = {}) {
  const excludeLabels = new Set(
    (options.excludeLabels || []).map((value) => normalizeText(value).toLowerCase()).filter(Boolean),
  );
  const details = [];
  for (const row of rows || []) {
    const label = normalizeText(row?.[0] || '');
    const value = normalizeText(row?.[column] || '');
    if (!label || !value) {
      continue;
    }
    if (excludeLabels.has(label.toLowerCase())) {
      continue;
    }
    details.push(`${label}: ${value}`);
  }
  return normalizeServiceDetails(details);
}

function parseTierPriceBreakdown(rawValue) {
  const text = normalizeText(rawValue);
  if (!text) {
    return {
      text: null,
      firstMonthAmount: null,
      secondMonthAmount: null,
      monthlyAmount: null,
    };
  }

  const readAmount = (regex) => {
    const matched = text.match(regex);
    if (!matched) {
      return null;
    }
    const amount = Number(String(matched[1] || '').replace(/,/g, ''));
    return Number.isFinite(amount) ? amount : null;
  };

  const firstMonthAmount = readAmount(/首月[^0-9]{0,12}([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)/i);
  const secondMonthAmount = readAmount(/(?:自动续费)?次月[^0-9]{0,12}([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)/i);
  const thirdMonthAmount = readAmount(/第三(?:个)?月(?:起|后|恢复)?[^0-9]{0,16}([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)/i);
  const renewalAmount = readAmount(/(?:续费|恢复)[^0-9]{0,16}([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)(?:\s*元)?\s*\/\s*月/i);
  const monthlyAmount =
    thirdMonthAmount ?? renewalAmount ?? readAmount(/([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)\s*元?\s*\/\s*月/i);

  return {
    text,
    firstMonthAmount,
    secondMonthAmount,
    monthlyAmount,
  };
}

function buildTierPriceNotes(priceInfo) {
  const notes = [];
  if (Number.isFinite(priceInfo?.firstMonthAmount)) {
    notes.push(`首月特惠 ¥${formatAmount(priceInfo.firstMonthAmount)}`);
  }
  if (Number.isFinite(priceInfo?.secondMonthAmount)) {
    notes.push(`次月续费 ¥${formatAmount(priceInfo.secondMonthAmount)}`);
  }
  return notes.length > 0 ? notes.join('；') : null;
}

function parseFirstPurchaseAndAddonPrices(rawValue) {
  const text = normalizeText(rawValue);
  if (!text) {
    return {
      text: null,
      firstPurchaseAmount: null,
      addonAmount: null,
    };
  }

  const readAmount = (regex) => {
    const matched = text.match(regex);
    if (!matched) {
      return null;
    }
    const amount = Number(String(matched[1] || '').replace(/,/g, ''));
    return Number.isFinite(amount) ? amount : null;
  };

  return {
    text,
    firstPurchaseAmount: readAmount(/首购[^0-9]{0,12}([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)/i),
    addonAmount: readAmount(/叠加购买[^0-9]{0,12}([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)/i),
  };
}

function parseTencentPromoDetails(text) {
  const value = normalizeText(text);
  const details = new Map();
  if (!value) {
    return details;
  }

  for (const tier of ['Lite', 'Pro']) {
    const blockMatch = value.match(
      new RegExp(
        `${tier}\\s*套餐特惠价[\\s\\S]{0,80}?首月\\s*([0-9]+(?:\\.[0-9]+)?)\\s*元\\s*\/\\s*月[\\s\\S]{0,80}?次月\\s*([0-9]+(?:\\.[0-9]+)?)\\s*元\\s*\/\\s*月[\\s\\S]{0,80}?原价\\s*([0-9]+(?:\\.[0-9]+)?)\\s*元\\s*\/\\s*月`,
        'i',
      ),
    );
    if (!blockMatch) {
      continue;
    }
    details.set(tier, {
      firstMonthAmount: Number(blockMatch[1]),
      secondMonthAmount: Number(blockMatch[2]),
      monthlyAmount: Number(blockMatch[3]),
    });
  }

  return details;
}

function asPlan({
  name,
  currentPriceText,
  currentPrice = null,
  originalPriceText = null,
  originalPrice = null,
  unit = null,
  notes = null,
  serviceDetails = null,
}) {
  const current = parsePriceText(currentPriceText);
  const original = parsePriceText(originalPriceText);
  return {
    name: normalizeText(name),
    currentPrice: Number.isFinite(currentPrice) ? currentPrice : current.amount,
    currentPriceText: current.text,
    originalPrice: Number.isFinite(originalPrice) ? originalPrice : original.amount,
    originalPriceText: original.text,
    unit: unit || current.unit || original.unit || null,
    notes: normalizeText(notes) || null,
    serviceDetails: normalizeServiceDetails(serviceDetails),
  };
}

function absoluteUrl(url, baseUrl) {
  try {
    return new URL(url, baseUrl).toString();
  } catch {
    return url;
  }
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function parseJdCloudCodingPlansFromPageHtml(html) {
  const decodedHtml = decodeUnicodeLiteral(String(html || ''));
  const planMatches = decodedHtml.matchAll(
    /model:\{activityId:"[^"]+",title:"Coding\s+Plan\s+(Lite|Pro)\s*",[\s\S]{0,200}?desc:"([^"]+)",[\s\S]{0,120}?productPrice:"([^"]+)",[\s\S]{0,120}?originalPrice:"([^"]+)",[\s\S]{0,220}?buyConditionsOne:"([^"]+)",buyConditionsOneDesc:"([^"]+)",buyConditionsTwo:"([^"]+)",buyConditionsTwoDesc:"([^"]+)"/g,
  );
  const plans = [];

  for (const match of planMatches) {
    const tier = normalizeText(match[1]);
    const description = normalizeText(match[2]);
    const currentAmount = Number(String(match[3] || '').replace(/,/g, ''));
    const originalPrice = parsePriceText(normalizeText(match[4])).amount;
    const detailOneLabel = normalizeText(match[5]);
    const detailOneValue = normalizeText(match[6]);
    const detailTwoLabel = normalizeText(match[7]);
    const detailTwoValue = normalizeText(match[8]);

    plans.push(
      asPlan({
        name: `Coding Plan ${tier}`,
        currentPriceText: Number.isFinite(currentAmount) ? `¥${formatAmount(currentAmount)}/月` : null,
        currentPrice: Number.isFinite(currentAmount) ? currentAmount : null,
        originalPriceText: Number.isFinite(originalPrice) ? `¥${formatAmount(originalPrice)}/月` : null,
        originalPrice: Number.isFinite(originalPrice) ? originalPrice : null,
        unit: '月',
        serviceDetails: [
          description || null,
          detailOneLabel && detailOneValue ? `${detailOneLabel}：${detailOneValue}` : null,
          detailTwoLabel && detailTwoValue ? `${detailTwoLabel}：${detailTwoValue}` : null,
        ],
      }),
    );
  }

  if (plans.length > 0) {
    return dedupePlans(plans);
  }

  return parseJdCloudCodingPlansFromDocsText(decodedHtml);
}

function parseJdCloudCodingPlansFromText(pageText) {
  const text = normalizeText(pageText);
  if (!/Coding\s*Plan\s*(Lite|Pro)/i.test(text) || !/原价：/i.test(text)) {
    return [];
  }

  const plans = [];
  const planMatches = text.matchAll(
    /Coding\s*Plan\s*(Lite|Pro)\s*产品首购\s*可购1个\s*([\s\S]{0,220}?)\s*([0-9]+(?:\.[0-9]+)?)\s*元\s*\/\s*1个月\s*原价：\s*([0-9]+(?:\.[0-9]+)?)\s*元\s*\/\s*1个月\s*([\s\S]{0,260}?)(?=立即抢购|Coding\s*Plan\s*(?:Lite|Pro)|多生态兼容|$)/gi,
  );

  for (const match of planMatches) {
    const tier = normalizeText(match[1]);
    const description = normalizeText(match[2]);
    const currentAmount = Number.parseFloat(match[3]);
    const originalAmount = Number.parseFloat(match[4]);
    const detailText = normalizeText(match[5]);
    const detailMatches = detailText.matchAll(
      /(模型|工具|权益|月用量)：\s*([^：]+?)(?=(?:模型|工具|权益|月用量)：|$)/g,
    );
    const details = [];

    for (const detailMatch of detailMatches) {
      const label = normalizeText(detailMatch[1]);
      const value = normalizeText(detailMatch[2]);
      if (label && value) {
        details.push(`${label}：${value}`);
      }
    }

    plans.push(
      asPlan({
        name: `Coding Plan ${tier}`,
        currentPriceText: Number.isFinite(currentAmount) ? `¥${formatAmount(currentAmount)}/月` : null,
        currentPrice: Number.isFinite(currentAmount) ? currentAmount : null,
        originalPriceText: Number.isFinite(originalAmount) ? `¥${formatAmount(originalAmount)}/月` : null,
        originalPrice: Number.isFinite(originalAmount) ? originalAmount : null,
        unit: '月',
        serviceDetails: [description || null, ...details],
      }),
    );
  }

  return dedupePlans(plans);
}

async function loadExistingPricingSnapshot(outputFile = OUTPUT_FILE) {
  try {
    const raw = await fs.readFile(outputFile, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      updatedAt:
        typeof parsed?.updatedAt === 'string'
          ? parsed.updatedAt
          : typeof parsed?.generatedAt === 'string'
            ? parsed.generatedAt
            : null,
      providers: Array.isArray(parsed?.providers) ? parsed.providers : [],
      failures: Array.isArray(parsed?.failures) ? parsed.failures : [],
    };
  } catch {
    return {
      updatedAt: null,
      providers: [],
      failures: [],
    };
  }
}

function determinePricingUpdatedAt(existingSnapshot, newProviders, newFailures, nowIso = new Date().toISOString()) {
  if (!existingSnapshot || !existingSnapshot.updatedAt) {
    return nowIso;
  }
  const prevPayload = JSON.stringify({
    providers: existingSnapshot.providers || [],
    failures: existingSnapshot.failures || [],
  });
  const nextPayload = JSON.stringify({
    providers: newProviders || [],
    failures: newFailures || [],
  });
  if (prevPayload === nextPayload) {
    return existingSnapshot.updatedAt;
  }
  return nowIso;
}

function extractProviderIdFromFailure(failureMessage) {
  const matched = String(failureMessage || '').match(/^([^:]+):/);
  return matched ? matched[1].trim() : '';
}

function buildStaleProviderFallback(provider, failureMessage) {
  if (!provider || typeof provider !== 'object') {
    return null;
  }

  return {
    ...provider,
    sourceUrls: unique(provider.sourceUrls || []),
    staleReason: STALE_PROVIDER_NOTICE,
    staleFailure: normalizeText(String(failureMessage || '')) || null,
  };
}

function restoreFailedProvidersFromSnapshot(providers, failures, snapshotProviders) {
  const restored = [...(providers || [])];
  const existingIds = new Set(restored.map((provider) => String(provider?.provider || '').trim()).filter(Boolean));
  const snapshotMap = new Map(
    (snapshotProviders || [])
      .filter((provider) => provider && typeof provider === 'object')
      .map((provider) => [String(provider.provider || '').trim(), provider]),
  );

  for (const failure of failures || []) {
    const providerId = extractProviderIdFromFailure(failure);
    if (!providerId || existingIds.has(providerId) || !snapshotMap.has(providerId)) {
      continue;
    }

    const fallback = buildStaleProviderFallback(snapshotMap.get(providerId), failure);
    if (!fallback) {
      continue;
    }

    restored.push(fallback);
    existingIds.add(providerId);
  }

  return restored;
}

async function loadPlaywrightChromium(label) {
  let chromium;
  try {
    ({ chromium } = require('@playwright/test'));
  } catch {
    throw new Error(`Playwright is unavailable for ${label}`);
  }
  return chromium;
}

function getPlaywrightLaunchOptions() {
  const channel = String(process.env.PLAYWRIGHT_BROWSER_CHANNEL || '').trim();
  return channel ? { channel, headless: true } : { headless: true };
}

async function launchPricingBrowser(chromium) {
  const context = REQUEST_CONTEXT.getStore();
  context?.signal.throwIfAborted();
  const browser = await chromium.launch(getPlaywrightLaunchOptions());
  // Launch can complete after the enclosing task has already timed out.
  if (context?.signal.aborted) {
    await browser.close();
    context.signal.throwIfAborted();
  }
  context?.browsers.add(browser);
  return browser;
}

async function blockNonEssentialPlaywrightRequests(page) {
  await page.route('**/*', (route) => {
    const request = route.request();
    const resourceType = request.resourceType();
    const url = request.url();
    if (['image', 'font', 'media'].includes(resourceType)) {
      return route.abort();
    }
    if (/google-analytics|googletagmanager|hm\.baidu|sentry|qiyukf|datasink/i.test(url)) {
      return route.abort();
    }
    return route.continue();
  });
}

async function fetchRenderedPageText(pageUrl, label, options = {}) {
  const chromium = await loadPlaywrightChromium(label);
  const browser = await launchPricingBrowser(chromium);
  try {
    const page = await browser.newPage();
    await blockNonEssentialPlaywrightRequests(page);
    await page.goto(pageUrl, {
      waitUntil: options.waitUntil || (options.waitForText ? 'commit' : 'domcontentloaded'),
      timeout: options.timeoutMs || 30_000,
    });
    if (options.waitForText) {
      await page.waitForFunction(
        (patternSource) => {
          const text = String(document.body?.innerText || '');
          return new RegExp(patternSource, 'i').test(text);
        },
        options.waitForText.source || String(options.waitForText),
        { timeout: options.waitForTimeoutMs || 12_000 },
      );
    } else if (options.settleMs) {
      await page.waitForTimeout(options.settleMs);
    }

    const text = await page.evaluate(() => String(document.body?.innerText || ''));
    return {
      text: normalizeText(text),
      url: page.url(),
    };
  } finally {
    await browser.close();
  }
}

async function fetchRenderedPageHtml(pageUrl, label, options = {}) {
  const chromium = await loadPlaywrightChromium(label);
  const browser = await launchPricingBrowser(chromium);
  try {
    const page = await browser.newPage();
    await blockNonEssentialPlaywrightRequests(page);
    await page.goto(pageUrl, {
      waitUntil: options.waitUntil || (options.waitForText ? 'commit' : 'domcontentloaded'),
      timeout: options.timeoutMs || 30_000,
    });
    if (options.waitForText) {
      await page.waitForFunction(
        (patternSource) => {
          const text = String(document.body?.innerText || '');
          return new RegExp(patternSource, 'i').test(text);
        },
        options.waitForText.source || String(options.waitForText),
        { timeout: options.waitForTimeoutMs || 12_000 },
      );
    } else if (options.settleMs) {
      await page.waitForTimeout(options.settleMs);
    }

    const [html, text] = await Promise.all([
      page.evaluate(() => String(document.documentElement?.outerHTML || '')),
      page.evaluate(() => String(document.body?.innerText || '')),
    ]);
    return {
      html,
      text: normalizeText(text),
      url: page.url(),
    };
  } finally {
    await browser.close();
  }
}

function timeUnitLabel(value) {
  if (value === 'TIME_UNIT_MONTH') {
    return '月';
  }
  if (value === 'TIME_UNIT_YEAR') {
    return '年';
  }
  if (value === 'TIME_UNIT_DAY') {
    return '日';
  }
  return null;
}

function isMonthlyUnit(value) {
  const unit = normalizeText(value).toLowerCase();
  if (!unit) {
    return false;
  }
  return /^(月|month|monthly)$/.test(unit);
}

function isMonthlyPriceText(value) {
  const text = normalizeText(value);
  if (!text) {
    return false;
  }
  if (/首月|first\s*month/i.test(text)) {
    return false;
  }
  return /\/\s*(月|month|monthly)/i.test(text);
}

function isStandardMonthlyPlan(plan) {
  const priceText = normalizeText(plan?.currentPriceText || '');
  const hasMonthlyUnit = isMonthlyUnit(plan?.unit);
  const hasMonthlyPriceText = isMonthlyPriceText(priceText);
  if (priceText && /首月|first\s*month/i.test(priceText)) {
    return false;
  }
  if (!hasMonthlyUnit && !hasMonthlyPriceText) {
    return false;
  }
  if (priceText && /\/\s*(年|季|quarter|year|day|日)/i.test(priceText)) {
    return false;
  }
  return true;
}

function keepStandardMonthlyPlans(plans) {
  return dedupePlans((plans || []).filter((plan) => isStandardMonthlyPlan(plan)));
}

function stripSimpleMarkdown(text) {
  return normalizeText(text)
    .replace(/<label>\s*([^<]+)\s*<\/label>/gi, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*/g, '')
    .trim();
}

function parseKimiFeatureCandidates(bundleText) {
  const candidates = [];
  const planRegex = /title:"([^"]+)",price:([0-9]+),features:\{"zh-CN":\[((?:\{text:"[^"]*"(?:,group:!0)?\},?)*)\]/g;
  let planMatch;
  while ((planMatch = planRegex.exec(bundleText)) !== null) {
    const title = normalizeText(planMatch[1]);
    const price = Number(planMatch[2]);
    const featureBlob = planMatch[3] || '';
    const features = unique(
      [...featureBlob.matchAll(/text:"([^"]+)"/g)].map((item) => stripSimpleMarkdown(item[1])).filter(Boolean),
    );
    if (!title || features.length === 0) {
      continue;
    }
    candidates.push({
      title,
      price: Number.isFinite(price) ? price : null,
      features,
    });
  }
  return candidates;
}

function pickKimiFeaturesByTitleAndPrice(candidates, title, currentPrice) {
  const normalizedTitle = normalizeText(title).toLowerCase();
  const matches = (candidates || []).filter((item) => normalizeText(item.title).toLowerCase() === normalizedTitle);
  if (matches.length === 0) {
    return null;
  }
  const exact = matches.find(
    (item) => Number.isFinite(item.price) && Number.isFinite(currentPrice) && item.price === currentPrice,
  );
  if (exact) {
    return exact.features;
  }
  return matches[0].features;
}

function getKimiCurrencySymbol(currency) {
  const normalized = normalizeText(currency).toUpperCase();
  if (normalized === 'CNY' || normalized === 'RMB') {
    return '¥';
  }
  return '$';
}

function getKimiCurrencyLabel(currency) {
  const normalized = normalizeText(currency).toUpperCase();
  return KIMI_CURRENCY_LABELS[normalized] || normalized || '未标注';
}

function getKimiRegionLabel(region) {
  return KIMI_REGION_LABELS[normalizeText(region)] || normalizeText(region) || '未标注';
}

function formatKimiPlanName(title, regionLabel) {
  const normalizedTitle = normalizeText(title);
  return regionLabel ? `${normalizedTitle}（${regionLabel}）` : normalizedTitle;
}

function parseKimiDomesticMembershipPlansFromText(pageText) {
  const text = String(pageText || '').replace(/\r\n?/g, '\n');
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const rowByName = new Map();
  const rowPattern = new RegExp(
    `^(${KIMI_DOMESTIC_PLAN_NAMES.join('|')})\\s+(.+?)\\s+(¥[0-9,]+(?:\\.[0-9]+)?\\s*\\/\\s*月|¥0\\s*\\/\\s*月)\\s+`,
  );

  for (const line of lines) {
    const matched = line.match(rowPattern);
    if (!matched) {
      continue;
    }
    rowByName.set(matched[1], {
      title: matched[1],
      position: normalizeText(matched[2]),
      priceText: normalizeText(matched[3]).replace(/\s*\/\s*/g, '/'),
    });
  }

  const plans = [];
  for (let index = 0; index < KIMI_DOMESTIC_PLAN_NAMES.length; index += 1) {
    const title = KIMI_DOMESTIC_PLAN_NAMES[index];
    const row = rowByName.get(title);
    if (!row) {
      continue;
    }

    const nextTitles = KIMI_DOMESTIC_PLAN_NAMES.slice(index + 1).join('|');
    const nextPlanBoundary = nextTitles ? `\\n(?:${nextTitles})\\s*[—-]|` : '';
    const sectionPattern = new RegExp(
      `${title}\\s*[—-]\\s*[^\\n]+\\n([\\s\\S]*?)(?=${nextPlanBoundary}\\n以上\\s*Agent|\\n额度说明|$)`,
    );
    const sectionMatch = text.match(sectionPattern);
    const detailLines = sectionMatch
      ? sectionMatch[1]
          .split('\n')
          .map((line) => normalizeText(line))
          .filter((line) => line && !/^在\s+.+基础上[:：]?$/.test(line))
      : [];
    const currentPrice = parseAmountFromPriceText(row.priceText);

    plans.push(
      asPlan({
        name: formatKimiPlanName(title, '大陆'),
        currentPriceText: row.priceText,
        currentPrice: Number.isFinite(currentPrice) ? currentPrice : null,
        unit: '月',
        notes: title === 'Adagio' ? '免费体验' : null,
        serviceDetails: [
          '计价币种: 人民币（CNY）',
          '适用区域: 大陆',
          row.position ? `套餐定位: ${row.position}` : null,
          ...detailLines,
        ],
      }),
    );
  }

  return dedupePlans(plans);
}

function parseKimiDomesticMembershipPlansFromHtml(html) {
  return parseKimiDomesticMembershipPlansFromText(htmlToVisibleText(html));
}

function kimiDomesticMembershipTextHasPricingMarkers(pageText) {
  const text = String(pageText || '');
  return /订阅方式与价格/.test(text) && /Kimi Code/.test(text) && /(?:人民币|¥)/.test(text);
}

function parseJdCloudCodingPlansFromDocsText(pageText) {
  const rawText = decodeUnicodeLiteral(String(pageText || ''));
  const text = /<[^>]+>/.test(rawText) ? normalizeText(stripTags(rawText)) : normalizeText(rawText);
  if (!/Coding\s*Plan/i.test(text) || !/套餐详情/.test(text)) {
    return [];
  }

  const modelsMatch = text.match(/模型自由切换：[^。]*?包括：([^。]+)。/);
  const toolsMatch = text.match(/兼容主流工具：([^。]+)。/);
  const modelsText = normalizeText(modelsMatch?.[1] || '');
  const toolsText = normalizeText(toolsMatch?.[1] || '');
  const sharedQuotaText =
    /多工具之间套餐额度共享/.test(text) && !/多工具之间套餐额度共享/.test(toolsText) ? '多工具之间套餐额度共享' : null;
  const priceNote = '价格未在套餐概览页公开；计价币种: 人民币（CNY）';

  const plans = [];
  for (const tier of ['Lite', 'Pro']) {
    const tierPattern = new RegExp(
      `${tier}\\s*套餐\\s+(.+?)\\s+((?:Lite\\s*套餐的\\s*5\\s*倍用量。\\s*)?每\\s*5\\s*小时：最多约\\s*[0-9,，]+\\s*次请求。\\s*每周：最多约\\s*[0-9,，]+\\s*次请求。\\s*每订阅月：最多约\\s*[0-9,，]+\\s*次请求。)`,
      'i',
    );
    const tierMatch = text.match(tierPattern);
    if (!tierMatch) {
      continue;
    }

    const audience = normalizeText(tierMatch[1]);
    const usageLimit = normalizeText(tierMatch[2]).replace(/，/g, ',');
    plans.push(
      asPlan({
        name: `Coding Plan ${tier}`,
        unit: '月',
        notes: priceNote,
        serviceDetails: [
          audience ? `适用人群：${audience}` : null,
          usageLimit ? `用量限制：${usageLimit}` : null,
          modelsText ? `支持模型：${modelsText}` : null,
          toolsText ? `适配工具：${toolsText}` : null,
          sharedQuotaText,
        ],
      }),
    );
  }

  return dedupePlans(plans);
}

function mergeJdCloudPricingAndDocsPlans(pricingPlans, docsPlans) {
  const docsByTier = new Map(
    (docsPlans || []).map((plan) => [
      normalizeText(plan?.name || '')
        .replace(/^Coding\s+Plan\s+/i, '')
        .toLowerCase(),
      plan,
    ]),
  );

  return dedupePlans(
    (pricingPlans || []).map((plan) => {
      const tier = normalizeText(plan?.name || '')
        .replace(/^Coding\s+Plan\s+/i, '')
        .toLowerCase();
      const docsPlan = docsByTier.get(tier);
      if (!docsPlan) {
        return plan;
      }

      return {
        ...plan,
        serviceDetails: normalizeServiceDetails(docsPlan.serviceDetails || plan.serviceDetails),
      };
    }),
  );
}

function buildKimiCodePlansFromGoodsPayload(payload, options = {}) {
  const { featureCandidates = [], defaultRegion = 'REGION_OVERSEA', excludeRegions = [] } = options;
  const plans = [];

  for (const goods of payload?.goods || []) {
    const title = normalizeText(goods?.title || '');
    if (!title) {
      continue;
    }
    const unitLabel = timeUnitLabel(goods?.billingCycle?.timeUnit);
    if (unitLabel !== '月') {
      continue;
    }

    const region = normalizeText(goods?.useRegion || defaultRegion);
    if (excludeRegions.includes(region)) {
      continue;
    }
    const regionLabel = getKimiRegionLabel(region);
    const membershipLevel = normalizeText(goods?.membershipLevel || '');
    const membershipLabel = KIMI_MEMBERSHIP_LEVEL_LABELS[membershipLevel] || membershipLevel;
    const amounts = Array.isArray(goods?.amounts) ? goods.amounts : [];
    for (const amount of amounts) {
      const cents = Number(amount?.priceInCents);
      if (!Number.isFinite(cents)) {
        continue;
      }
      const currency = normalizeText(amount?.currency || (region === 'REGION_MAINLAND' ? 'CNY' : 'USD')).toUpperCase();
      const value = cents / 100;
      const symbol = getKimiCurrencySymbol(currency);
      const planFeatures = pickKimiFeaturesByTitleAndPrice(featureCandidates, title, value);
      const isTrialPlan = /^adagio$/i.test(title) || value === 0;

      plans.push(
        asPlan({
          name: formatKimiPlanName(title, regionLabel),
          currentPriceText: `${symbol}${formatAmount(value)}/${unitLabel}`,
          currentPrice: value,
          unit: unitLabel,
          notes: isTrialPlan ? '试用计划' : null,
          serviceDetails: [
            `计价币种: ${getKimiCurrencyLabel(currency)}`,
            `适用区域: ${regionLabel}`,
            membershipLabel ? `会员等级: ${membershipLabel}` : null,
            ...(planFeatures || []),
            !planFeatures && isTrialPlan ? 'Kimi Code 试用套餐权益' : null,
            !planFeatures && !isTrialPlan ? 'Kimi Code 月度订阅权益' : null,
          ],
        }),
      );
    }
  }

  return dedupePlans(plans);
}

const KIMI_DOMESTIC_HELP_HEADERS = {
  ...COMMON_HEADERS,
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

async function fetchKimiDomesticMembershipHtmlWithPlaywright() {
  const { html } = await fetchRenderedPageHtml(KIMI_DOMESTIC_MEMBERSHIP_URL, 'Kimi domestic membership parser', {
    waitForText: /订阅方式与价格/,
    timeoutMs: 12_000,
    waitForTimeoutMs: 8_000,
  });
  return html;
}

async function resolveKimiDomesticMembershipPlans() {
  let primaryError = null;
  try {
    const domesticHelpHtml = await fetchText(KIMI_DOMESTIC_MEMBERSHIP_URL, {
      headers: KIMI_DOMESTIC_HELP_HEADERS,
      timeoutMs: 8_000,
    });
    const domesticHelpText = htmlToVisibleText(domesticHelpHtml);
    if (kimiDomesticMembershipTextHasPricingMarkers(domesticHelpText)) {
      const plans = parseKimiDomesticMembershipPlansFromText(domesticHelpText);
      if (plans.length > 0) {
        return { plans };
      }
      primaryError = new Error('Unable to parse Kimi domestic membership plans');
    } else {
      primaryError = new Error('Kimi domestic membership page is missing pricing markers');
    }
  } catch (error) {
    primaryError = error;
  }

  let renderedHtml;
  try {
    renderedHtml = await fetchKimiDomesticMembershipHtmlWithPlaywright();
  } catch (error) {
    throw new Error(`${primaryError.message}; Playwright fallback failed: ${error.message}`);
  }
  const renderedPlans = parseKimiDomesticMembershipPlansFromHtml(renderedHtml);
  if (renderedPlans.length === 0) {
    throw new Error('Unable to parse Kimi domestic membership plans from rendered page');
  }
  return { plans: renderedPlans };
}

async function parseKimiCodingPlans() {
  const [pageHtmlResult, payloadResult, domesticResult] = await Promise.allSettled([
    fetchText(KIMI_OVERSEAS_CODE_URL, { timeoutMs: 8_000 }),
    fetchJson(KIMI_GOODS_API_URL, {
      method: 'POST',
      headers: {
        ...COMMON_HEADERS,
        accept: 'application/json, text/plain, */*',
        'content-type': 'application/json',
        origin: 'https://www.kimi.com',
        referer: KIMI_OVERSEAS_CODE_URL,
      },
      body: '{}',
      timeoutMs: 8_000,
    }),
    resolveKimiDomesticMembershipPlans(),
  ]);

  const domesticPlans = domesticResult.status === 'fulfilled' ? domesticResult.value?.plans || [] : [];
  const payload = payloadResult.status === 'fulfilled' ? payloadResult.value : null;
  const pageHtml = pageHtmlResult.status === 'fulfilled' ? pageHtmlResult.value : null;

  let commonScriptUrl = null;
  let featureCandidates = [];
  if (pageHtml) {
    const commonScriptRaw =
      pageHtml.match(/\/\/statics\.moonshot\.cn\/kimi-web-seo\/assets\/(?:common|index)-[^"'\s]+\.js/i)?.[0] || null;
    commonScriptUrl = commonScriptRaw ? absoluteUrl(commonScriptRaw, KIMI_OVERSEAS_CODE_URL) : null;
    if (commonScriptUrl) {
      try {
        const commonScriptText = await fetchText(commonScriptUrl, { timeoutMs: 5_000 });
        featureCandidates = parseKimiFeatureCandidates(commonScriptText);
      } catch {
        featureCandidates = [];
      }
    }
  }

  const overseasPlans = payload
    ? buildKimiCodePlansFromGoodsPayload(payload, {
        featureCandidates,
        excludeRegions: ['REGION_CN', 'REGION_MAINLAND'],
      })
    : [];

  const fallbackDomesticPlans =
    domesticPlans.length === 0 && payload
      ? buildKimiCodePlansFromGoodsPayload(payload, {
          featureCandidates,
          defaultRegion: 'REGION_CN',
        })
      : [];

  const plans = dedupePlans([...domesticPlans, ...overseasPlans, ...fallbackDomesticPlans]);
  if (plans.length === 0) {
    const domesticErr = domesticResult.status === 'rejected' ? domesticResult.reason?.message : 'no domestic plans';
    const payloadErr = payloadResult.status === 'rejected' ? payloadResult.reason?.message : 'no goods payload';
    throw new Error(`Unable to build Kimi domestic or overseas plans (domestic: ${domesticErr}; goods: ${payloadErr})`);
  }

  return {
    provider: PROVIDER_IDS.KIMI,
    sourceUrls: unique([
      KIMI_DOMESTIC_MEMBERSHIP_URL,
      KIMI_OVERSEAS_CODE_URL,
      KIMI_GOODS_API_URL,
      commonScriptUrl,
    ]),
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

function isXfyunPricingHeaderRow(row) {
  return normalizeText(row?.[0] || '') === '套餐类型' && normalizeText(row?.[1] || '') === '价格';
}

function isXfyunActivePlanName(name) {
  const value = normalizeText(name);
  if (!value) {
    return false;
  }
  if (/(已下线|停止新购|停售)/i.test(value)) {
    return false;
  }
  // Accept both "专业版" and legacy "入门版" labels; ignore non-plan rows.
  return /(版$|版\s*[（(])/.test(value) && !/套餐类型|流控维度|错误码|按季订购/i.test(value);
}

function parseXfyunPlanPrice(rawValue) {
  const text = normalizeText(rawValue);
  if (!text) {
    return {
      text: null,
      amount: null,
      unit: null,
      firstPurchaseAmount: null,
      addonAmount: null,
    };
  }

  const firstPurchaseInfo = parseFirstPurchaseAndAddonPrices(text);
  const monthlyMatch = text.match(/([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)\s*(?:元)?\s*\/\s*月/i);
  const amountFromMonthly = monthlyMatch ? Number(monthlyMatch[1].replace(/,/g, '')) : null;
  const amount =
    firstPurchaseInfo.addonAmount ??
    firstPurchaseInfo.firstPurchaseAmount ??
    (Number.isFinite(amountFromMonthly) ? amountFromMonthly : parseAmountFromPriceText(text));
  const unit = /\/\s*季/i.test(text) ? '季' : /\/\s*月/i.test(text) ? '月' : null;

  return {
    text,
    amount: Number.isFinite(amount) ? amount : null,
    unit,
    firstPurchaseAmount: firstPurchaseInfo.firstPurchaseAmount,
    addonAmount: firstPurchaseInfo.addonAmount,
  };
}

function parseXfyunCodingPlansFromHtml(html) {
  const rows = extractRows(html);
  const monthlyHeaderIndex = rows.findIndex((row) => isXfyunPricingHeaderRow(row));
  if (monthlyHeaderIndex < 0) {
    throw new Error('Unable to locate XFYun coding plan pricing table');
  }

  const pricingRows = [];
  for (let index = monthlyHeaderIndex + 1; index < rows.length; index += 1) {
    const row = rows[index] || [];
    if (isXfyunPricingHeaderRow(row)) {
      // Second table is usually quarterly pricing; keep monthly only.
      break;
    }
    const name = normalizeText(row?.[0] || '');
    if (!name || !isXfyunActivePlanName(name)) {
      if (pricingRows.length > 0) {
        break;
      }
      continue;
    }
    pricingRows.push(row);
  }

  if (pricingRows.length === 0) {
    throw new Error('Unable to parse XFYun coding plan pricing rows');
  }

  const flowHeaderIndex = rows.findIndex(
    (row) => normalizeText(row?.[0] || '') === '流控维度' && normalizeText(row?.[1] || '') === '说明',
  );
  const flowDetails = [];
  if (flowHeaderIndex >= 0) {
    for (let index = flowHeaderIndex + 1; index < rows.length; index += 1) {
      const row = rows[index] || [];
      const label = normalizeText(row?.[0] || '');
      const value = normalizeText(row?.[1] || '');
      if (!label || !value || /^版本$|^错误码$/.test(label)) {
        break;
      }
      flowDetails.push(`${label}: ${value}`);
    }
  }

  const hasRequestQuotaControl = /流控方式[^。；]*请求次数|流控方式调整为\s*请求次数/i.test(html);
  const supportsUpgradeOrAddon = /支持升级|叠加购买/i.test(html);
  const plans = pricingRows.map((row) => {
    const rawName = normalizeText(row?.[0] || '');
    const name = rawName.replace(/[（(][^）)]*(?:已下线|停止新购|停售)[^）)]*[）)]/g, '').trim() || rawName;
    const priceInfo = parseXfyunPlanPrice(row?.[1] || '');
    const modelsText = normalizeText(row?.[2] || '');
    const usageText = normalizeText(row?.[3] || '');
    const qpsText = normalizeText(row?.[4] || '');
    const modelIsPageLink = /套餐订阅页面|展示为准/i.test(modelsText);
    const notes = [
      Number.isFinite(priceInfo.firstPurchaseAmount) && Number.isFinite(priceInfo.addonAmount)
        ? `首购优惠：¥${formatAmount(priceInfo.firstPurchaseAmount)}/月`
        : null,
      hasRequestQuotaControl ? '流控按 5 小时/周/月请求次数计量' : null,
    ]
      .filter(Boolean)
      .join('；');

    return asPlan({
      name: `Astron Coding Plan ${name}`,
      currentPriceText: Number.isFinite(priceInfo.amount)
        ? `¥${formatAmount(priceInfo.amount)}/${priceInfo.unit || '月'}`
        : priceInfo.text,
      currentPrice: Number.isFinite(priceInfo.amount) ? priceInfo.amount : null,
      unit: priceInfo.unit || '月',
      notes: notes || null,
      serviceDetails: normalizeServiceDetails([
        modelIsPageLink ? null : modelsText ? `支持模型: ${modelsText}` : null,
        usageText
          ? /tokens?/i.test(usageText) && !/请求/i.test(usageText)
            ? `日 Tokens 上限: ${usageText}`
            : `用量限制: ${usageText}`
          : null,
        qpsText ? `QPS: ${qpsText}` : null,
        flowDetails.length > 0 ? `流控说明: ${flowDetails.join('；')}` : null,
        supportsUpgradeOrAddon ? '支持升级与同档位叠加购买' : null,
      ]),
    });
  });

  return dedupePlans(plans);
}

async function parseXfyunCodingPlans() {
  const pageUrl = 'https://maas.xfyun.cn/modelSquare';
  const docUrl = 'https://www.xfyun.cn/doc/spark/CodingPlan.html';
  const html = await fetchText(docUrl);
  const plans = parseXfyunCodingPlansFromHtml(html);

  return {
    provider: PROVIDER_IDS.XFYUN,
    sourceUrls: [pageUrl, docUrl],
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

async function parseTencentCodingPlansWithPlaywright(pageUrl) {
  let chromium;
  try {
    ({ chromium } = require('@playwright/test'));
  } catch {
    throw new Error('Playwright is unavailable for Tencent fallback');
  }

  const browser = await launchPricingBrowser(chromium);
  try {
    const page = await browser.newPage();
    await blockNonEssentialPlaywrightRequests(page);
    await navigateTencentCodingPlanPage(page, pageUrl);
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('table')).some((table) => {
          const text = String(table.textContent || '');
          return /Lite\s*套餐/i.test(text) && /Pro\s*套餐/i.test(text);
        }),
      undefined,
      { timeout: 8_000 },
    );

    const tableData = await page.evaluate(() => {
      const normalize = (value) =>
        String(value || '')
          .replace(/\s+/g, ' ')
          .trim();
      const tables = Array.from(document.querySelectorAll('table'));
      for (const table of tables) {
        const rows = Array.from(table.querySelectorAll('tr')).map((row) =>
          Array.from(row.querySelectorAll('th,td')).map((cell) => normalize(cell.textContent)),
        );
        const header = rows.find(
          (row) => row.some((cell) => /Lite\s*套餐/i.test(cell)) && row.some((cell) => /Pro\s*套餐/i.test(cell)),
        );
        if (header) {
          return rows;
        }
      }
      return [];
    });

    if (!Array.isArray(tableData) || tableData.length === 0) {
      throw new Error('Unable to locate Tencent coding plan table via Playwright');
    }

    const pageText = await page.evaluate(() => String(document.body?.innerText || ''));
    const buyHref = await page.evaluate(() => {
      const link = Array.from(document.querySelectorAll('a')).find((anchor) =>
        /购买页/.test(String(anchor.textContent || '')),
      );
      return link ? link.href : null;
    });

    return {
      rows: tableData,
      plainText: pageText,
      buyUrl: buyHref || null,
      url: page.url(),
    };
  } finally {
    await browser.close();
  }
}

async function navigateTencentCodingPlanPage(page, pageUrl) {
  await page.goto(pageUrl, TENCENT_CODING_PLAN_NAVIGATION_OPTIONS);
}

async function parseZhipuCodingPlansWithPlaywright() {
  const pageUrl = 'https://bigmodel.cn/glm-coding';
  const docsUrl = 'https://docs.bigmodel.cn/cn/coding-plan/overview';
  const chromium = await loadPlaywrightChromium('Zhipu parser');
  const browser = await launchPricingBrowser(chromium);
  try {
    const page = await browser.newPage();
    await blockNonEssentialPlaywrightRequests(page);
    await page.goto(pageUrl, {
      waitUntil: 'commit',
      timeout: 20_000,
    });
    await page.waitForFunction(
      () => {
        const text = String(document.body?.innerText || '');
        const cards = Array.from(document.querySelectorAll('.cp-card'));
        return (
          /连续包月/.test(text) && cards.length >= 3 &&
          cards.every((card) => /[0-9]/.test(card.querySelector('.cp-card__price-current')?.textContent || ''))
        );
      },
      undefined,
      { timeout: 20_000 },
    );
    await page.evaluate(() => {
      const normalize = (value) =>
        String(value || '')
          .replace(/\s+/g, ' ')
          .trim();
      const monthlyTab =
        Array.from(document.querySelectorAll('.switch-tab-item')).find((node) =>
          /连续包月/.test(normalize(node.textContent)),
        ) || Array.from(document.querySelectorAll('*')).find((node) => normalize(node.textContent) === '连续包月');
      const clickable = monthlyTab?.closest?.('.switch-tab-item') || monthlyTab?.parentElement || monthlyTab;
      if (clickable && typeof clickable.click === 'function') {
        clickable.click();
      }
    });
    await page.waitForFunction(
      () => {
        const activeTabText = String(document.querySelector('.switch-tab-item.active')?.textContent || '');
        const cards = Array.from(document.querySelectorAll('.cp-card'));
        return /连续包月/.test(activeTabText) && cards.length >= 3;
      },
      undefined,
      { timeout: 10_000 },
    );

    const extracted = await page.evaluate(() => {
      const normalize = (value) =>
        String(value || '')
          .replace(/\s+/g, ' ')
          .trim();
      const cleanup = (value) => normalize(value).replace(/^[^A-Za-z0-9\u4e00-\u9fa5¥￥]+/, '');
      const cards = Array.from(document.querySelectorAll('.cp-card')).map((card) => {
        const tier = cleanup(card.querySelector('.cp-card__title')?.textContent || '');
        const currentPriceText = cleanup(card.querySelector('.cp-card__price-current')?.textContent || '');
        const originalPriceText = cleanup(card.querySelector('.cp-card__price-original')?.textContent || '');
        const badge = cleanup(card.querySelector('.cp-card__badge')?.textContent || '');
        const description = cleanup(card.querySelector('.cp-card__description')?.textContent || '');
        const serviceDetails = Array.from(card.querySelectorAll('.cp-card__feature-text'))
          .map((node) => cleanup(node.textContent))
          .filter(Boolean);

        return {
          tier,
          currentPriceText,
          originalPriceText,
          notes: badge,
          serviceDetails: description ? [description, ...serviceDetails] : serviceDetails,
        };
      });

      return {
        activeTabText: normalize(document.querySelector('.switch-tab-item.active')?.textContent || ''),
        cards,
      };
    });

    if (!/连续包月/.test(extracted?.activeTabText || '')) {
      throw new Error(
        `Unable to switch Zhipu pricing page to monthly tab (active: ${extracted?.activeTabText || 'unknown'})`,
      );
    }

    const extractedPlans = Array.isArray(extracted?.cards)
      ? extracted.cards.filter(
          (plan) =>
            /^(Lite|Pro|Max)$/.test(plan?.tier || '') &&
            /^[¥￥]\s*[0-9]+(?:\.[0-9]+)?\s*\/\s*月$/.test(plan?.currentPriceText || ''),
        )
      : [];

    if (extractedPlans.length === 0) {
      throw new Error('Unable to parse Zhipu coding pricing cards via Playwright');
    }

    return {
      provider: PROVIDER_IDS.ZHIPU,
      sourceUrls: unique([pageUrl, docsUrl]),
      fetchedAt: new Date().toISOString(),
      plans: dedupePlans(
        extractedPlans.map((plan) =>
          asPlan({
            name: `GLM Coding ${plan.tier}`,
            currentPriceText: plan.currentPriceText,
            originalPriceText: plan.originalPriceText,
            notes: plan.notes,
            serviceDetails: plan.serviceDetails,
          }),
        ),
      ),
    };
  } finally {
    await browser.close();
  }
}

async function parseZhipuCodingPlansFromLegacyBundle() {
  const pageUrl = 'https://bigmodel.cn/glm-coding';
  const html = await fetchText(pageUrl);
  const appPath = html.match(/\/js\/app\.[0-9a-f]+\.js/i)?.[0];
  if (!appPath) {
    throw new Error('Unable to locate Zhipu app script');
  }
  const appUrl = absoluteUrl(appPath, pageUrl);
  const appJs = await fetchText(appUrl);
  const pricingChunkHash = appJs.match(/"chunk-0d4f69d1"\s*:\s*"([0-9a-f]+)"/i)?.[1];
  if (!pricingChunkHash) {
    throw new Error('Unable to locate Zhipu coding pricing chunk');
  }
  const pricingChunkUrl = absoluteUrl(`/js/chunk-0d4f69d1.${pricingChunkHash}.js`, pageUrl);
  const pricingChunkText = await fetchText(pricingChunkUrl);
  const moduleStart = pricingChunkText.indexOf('"566a":function');
  if (moduleStart < 0) {
    throw new Error('Unable to locate Zhipu coding pricing module');
  }
  const nextModuleMatch = pricingChunkText.slice(moduleStart + 1).match(/},\"[0-9a-z]{4,6}\":function/i);
  const moduleEnd = nextModuleMatch ? moduleStart + 1 + nextModuleMatch.index : pricingChunkText.length;
  const moduleSection = pricingChunkText.slice(moduleStart, moduleEnd);

  const extractStringField = (body, key) => {
    const match = body.match(new RegExp(`${key}:"([^"]*)"`));
    return match ? match[1] : null;
  };
  const extractNumberField = (body, key) => {
    const match = body.match(new RegExp(`${key}:([0-9]+(?:\\.[0-9]+)?)`));
    return match ? Number(match[1]) : null;
  };

  const cardRegex = /Object\(i\["a"\]\)\(\{([\s\S]*?)\},n\.(lite|pro|max)\)/g;
  const cardItems = [];
  let cardMatch;
  while ((cardMatch = cardRegex.exec(moduleSection)) !== null) {
    const body = cardMatch[1];
    const productName = extractStringField(body, 'productName');
    if (!productName || !/^GLM Coding (Lite|Pro|Max)$/.test(productName)) {
      continue;
    }
    cardItems.push({
      productId: extractStringField(body, 'productId'),
      productName,
      salePrice: extractNumberField(body, 'salePrice'),
      originalPrice: extractNumberField(body, 'originalPrice'),
      renewAmount: extractNumberField(body, 'renewAmount'),
      unit: extractStringField(body, 'unit'),
      unitText: extractStringField(body, 'unitText'),
      tagText: extractStringField(body, 'tagText'),
      version: extractStringField(body, 'version'),
    });
  }
  if (cardItems.length === 0) {
    throw new Error('Unable to parse Zhipu coding pricing cards');
  }

  const selectedCards = (() => {
    const v2Cards = cardItems.filter((item) => item.version === 'v2');
    return v2Cards.length >= 3 ? v2Cards : cardItems;
  })();

  const unitOrder = { month: 0, quarter: 1, year: 2 };
  const tierOrder = { Lite: 0, Pro: 1, Max: 2 };
  const sortedCards = [...selectedCards]
    .filter(
      (item) =>
        item.productName &&
        item.unitText &&
        Number.isFinite(item.salePrice) &&
        String(item.unit).toLowerCase() === 'month',
    )
    .sort((left, right) => {
      const leftUnit = unitOrder[left.unit] ?? 99;
      const rightUnit = unitOrder[right.unit] ?? 99;
      if (leftUnit !== rightUnit) {
        return leftUnit - rightUnit;
      }
      const leftTier = left.productName.replace('GLM Coding ', '');
      const rightTier = right.productName.replace('GLM Coding ', '');
      return (tierOrder[leftTier] ?? 99) - (tierOrder[rightTier] ?? 99);
    });

  const renewLabelByUnit = {
    month: '下个月度续费金额',
    quarter: '下个季度续费金额',
    year: '下个年度续费金额',
  };
  const docsUrl = 'https://docs.bigmodel.cn/cn/coding-plan/overview';
  const serviceDetailsByTier = new Map();
  try {
    const docsHtml = await fetchText(docsUrl);
    const docsRows = extractRows(docsHtml);
    const headerRow = docsRows.find((row) => normalizeText(row?.[0] || '') === '套餐类型' && row.length >= 3) || null;
    if (headerRow) {
      for (const row of docsRows) {
        const tierMatch = normalizeText(row?.[0] || '').match(/^(Lite|Pro|Max)\s*套餐$/i);
        if (!tierMatch) {
          continue;
        }
        const serviceDetails = [];
        for (let column = 1; column < Math.min(headerRow.length, row.length); column += 1) {
          const label = normalizeText(headerRow[column]);
          const value = normalizeText(row[column]);
          if (!label || !value) {
            continue;
          }
          serviceDetails.push(`${label}: ${value}`);
        }
        serviceDetailsByTier.set(tierMatch[1], normalizeServiceDetails(serviceDetails));
      }
    }
  } catch {
    // Keep pricing fetch resilient when docs service metadata is temporarily unavailable.
  }
  const plans = [];
  const seen = new Set();
  for (const card of sortedCards) {
    const uniqueKey = `${card.productName}|${card.unit}`;
    if (seen.has(uniqueKey)) {
      continue;
    }
    seen.add(uniqueKey);
    const currentPriceText = `¥${formatAmount(card.salePrice)}/${card.unitText}`;
    const originalPriceText =
      Number.isFinite(card.originalPrice) && card.originalPrice > card.salePrice
        ? `¥${formatAmount(card.originalPrice)}/${card.unitText}`
        : null;
    const renewText = Number.isFinite(card.renewAmount)
      ? `${renewLabelByUnit[card.unit] || '续费金额'}：¥${formatAmount(card.renewAmount)}`
      : null;
    const tier = card.productName.replace('GLM Coding ', '');
    plans.push(
      asPlan({
        name: `${card.productName} (${card.unitText})`,
        currentPriceText,
        currentPrice: card.salePrice,
        originalPriceText,
        originalPrice: Number.isFinite(card.originalPrice) ? card.originalPrice : null,
        unit: card.unitText,
        notes: [card.tagText || '', renewText || ''].filter(Boolean).join('；'),
        serviceDetails: serviceDetailsByTier.get(tier) || null,
      }),
    );
  }
  if (plans.length === 0) {
    throw new Error('Unable to build Zhipu coding plans');
  }

  return {
    provider: PROVIDER_IDS.ZHIPU,
    sourceUrls: unique([pageUrl, appUrl, pricingChunkUrl, docsUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseZhipuCodingPlansFromClaudeCodeBundle() {
  const pageUrl = 'https://bigmodel.cn/glm-coding';
  const docsUrl = 'https://docs.bigmodel.cn/cn/coding-plan/overview';
  const html = await fetchText(pageUrl);
  const appPath = html.match(/\/js\/app\.[0-9a-f]+\.js/i)?.[0];
  if (!appPath) {
    throw new Error('Unable to locate Zhipu app script');
  }

  const appUrl = absoluteUrl(appPath, pageUrl);
  const appJs = await fetchText(appUrl);
  const claudeCodeChunkHash =
    appJs.match(/(?:^|[,\{])ClaudeCode:"([0-9a-f]+)"/i)?.[1] || appJs.match(/"ClaudeCode":"([0-9a-f]+)"/i)?.[1];
  if (!claudeCodeChunkHash) {
    throw new Error('Unable to locate Zhipu ClaudeCode chunk');
  }

  const pricingChunkUrl = absoluteUrl(`/js/ClaudeCode.${claudeCodeChunkHash}.js`, pageUrl);
  const pricingChunkText = await fetchText(pricingChunkUrl);

  const extractStringField = (body, key) => {
    const match = body.match(new RegExp(`${key}:"([^"]*)"`));
    return match ? match[1] : null;
  };
  const extractNumberField = (body, key) => {
    const match = body.match(new RegExp(`${key}:([0-9]+(?:\.[0-9]+)?)`));
    return match ? Number(match[1]) : null;
  };

  const cardRegex = /Object\(i\["a"\]\)\(\{([\s\S]*?)\},n\.(lite|pro|max)\)/g;
  const cardItems = [];
  let cardMatch;
  while ((cardMatch = cardRegex.exec(pricingChunkText)) !== null) {
    const body = cardMatch[1];
    const productName = extractStringField(body, 'productName');
    const unit = extractStringField(body, 'unit');
    if (!productName || !unit || !/^(Lite|Pro|Max)$/.test(productName)) {
      continue;
    }
    cardItems.push({
      productId: extractStringField(body, 'productId'),
      productName,
      salePrice: extractNumberField(body, 'salePrice'),
      originalPrice: extractNumberField(body, 'originalPrice'),
      renewAmount: extractNumberField(body, 'renewAmount'),
      tagText: extractStringField(body, 'tagText'),
      attrTitle: extractStringField(body, 'attrTitle'),
      unit,
      unitText: extractStringField(body, 'unitText') || timeUnitLabel(unit),
      monthStep: extractNumberField(body, 'monthStep'),
      stepUnit: extractStringField(body, 'stepUnit'),
      version: extractStringField(body, 'version'),
      tierHint: cardMatch[2],
    });
  }

  if (cardItems.length === 0) {
    throw new Error('Unable to locate Zhipu coding plan cards in ClaudeCode chunk');
  }

  const serviceDetailsByTier = new Map();
  try {
    const docsHtml = await fetchText(docsUrl);
    const docsRows = extractRows(docsHtml);
    const headerRow = docsRows.find((row) => normalizeText(row?.[0] || '') === '套餐类型' && row.length >= 3) || null;
    if (headerRow) {
      for (const row of docsRows) {
        const tierMatch = normalizeText(row?.[0] || '').match(/^(Lite|Pro|Max)\s*套餐$/i);
        if (!tierMatch) {
          continue;
        }
        const serviceDetails = [];
        for (let column = 1; column < Math.min(headerRow.length, row.length); column += 1) {
          const label = normalizeText(headerRow[column]);
          const value = normalizeText(row[column]);
          if (!label || !value) {
            continue;
          }
          serviceDetails.push(`${label}: ${value}`);
        }
        serviceDetailsByTier.set(tierMatch[1], normalizeServiceDetails(serviceDetails));
      }
    }
  } catch {
    // Keep pricing fetch resilient when docs service metadata is temporarily unavailable.
  }

  const versionedMonthlyCards = cardItems.filter((item) => item.version === 'v2' && item.unit === 'month');
  const versionedCards = cardItems.filter((item) => item.version === 'v2');
  const monthlyCards = cardItems.filter((item) => item.unit === 'month');
  const cardsToBuild =
    versionedMonthlyCards.length > 0
      ? versionedMonthlyCards
      : versionedCards.length > 0
        ? versionedCards
        : monthlyCards.length > 0
          ? monthlyCards
          : cardItems;

  const renewLabelByUnit = {
    month: '下个月度续费金额',
    quarter: '下个季度续费金额',
    year: '下个年度续费金额',
  };
  const unitOrder = { month: 0, quarter: 1, year: 2 };
  const tierOrder = { Lite: 0, Pro: 1, Max: 2 };
  const plans = dedupePlans(
    cardsToBuild
      .filter((card) => Number.isFinite(card.salePrice) && card.unitText)
      .sort((left, right) => {
        const unitCompare = (unitOrder[left.unit] ?? 99) - (unitOrder[right.unit] ?? 99);
        if (unitCompare !== 0) {
          return unitCompare;
        }
        return (tierOrder[left.productName] ?? 99) - (tierOrder[right.productName] ?? 99);
      })
      .map((card) => {
        const monthlyAmount =
          Number.isFinite(card.monthStep) && card.monthStep > 0 ? card.salePrice / card.monthStep : card.salePrice;
        const monthlyOriginalAmount =
          Number.isFinite(card.originalPrice) && Number.isFinite(card.monthStep) && card.monthStep > 0
            ? card.originalPrice / card.monthStep
            : card.originalPrice;
        const unitLabel = card.stepUnit || card.unitText;
        const notes = [
          card.tagText || '',
          Number.isFinite(card.renewAmount)
            ? `${renewLabelByUnit[card.unit] || '续费金额'}：¥${formatAmount(card.renewAmount)}`
            : '',
        ]
          .filter(Boolean)
          .join('；');
        const serviceDetails = serviceDetailsByTier.get(card.productName);
        const normalizedServiceDetails = normalizeServiceDetails(
          serviceDetails || [card.attrTitle || ''].filter(Boolean),
        );

        return asPlan({
          name: `GLM Coding ${card.productName}`,
          currentPriceText: `¥${formatAmount(monthlyAmount)}/${unitLabel}`,
          currentPrice: monthlyAmount,
          originalPriceText:
            Number.isFinite(monthlyOriginalAmount) && monthlyOriginalAmount > monthlyAmount
              ? `¥${formatAmount(monthlyOriginalAmount)}/${unitLabel}`
              : null,
          originalPrice: Number.isFinite(monthlyOriginalAmount) ? monthlyOriginalAmount : null,
          unit: unitLabel,
          notes,
          serviceDetails: normalizedServiceDetails,
        });
      }),
  );

  if (plans.length === 0) {
    throw new Error('Unable to build Zhipu coding plans from ClaudeCode chunk');
  }

  return {
    provider: PROVIDER_IDS.ZHIPU,
    sourceUrls: unique([pageUrl, appUrl, pricingChunkUrl, docsUrl]),
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

async function parseZhipuCodingPlans() {
  let playwrightError = null;
  try {
    return await parseZhipuCodingPlansWithPlaywright();
  } catch (error) {
    playwrightError = error;
  }

  let bundleError = null;
  try {
    return await parseZhipuCodingPlansFromClaudeCodeBundle();
  } catch (error) {
    bundleError = error;
  }

  let legacyError = null;
  try {
    return await parseZhipuCodingPlansFromLegacyBundle();
  } catch (error) {
    legacyError = error;
  }

  try {
    throw new Error('Unreachable');
  } catch {
    const reasons = [];
    if (playwrightError) {
      reasons.push(`Playwright parse failed: ${playwrightError.message || playwrightError}`);
    }
    if (bundleError) {
      reasons.push(`Pure JS parse failed: ${bundleError.message || bundleError}`);
    }
    if (legacyError) {
      reasons.push(`Legacy JS parse failed: ${legacyError.message || legacyError}`);
    }
    throw new Error(reasons.join('; '));
  }
}

async function parseMinimaxCodingPlans() {
  const pageUrl = 'https://platform.minimaxi.com/subscribe/token-plan';
  const docsUrl = 'https://platform.minimaxi.com/docs/token-plan/intro';
  const apiUrl =
    'https://www.minimaxi.com/public/api/openplatform/charge/combo/products?cycle_type=1&biz_line=2&resource_package_type=7';
  const data = await fetchJson(apiUrl);
  const packages = Array.isArray(data?.cycle_resource_packages) ? data.cycle_resource_packages : [];
  const plans = dedupePlans(
    packages
      .filter((item) => item && item.visible !== false)
      .map((item) => {
        const priceTag = normalizeText(item?.price_data?.price_tag || '');
        const originalPriceTag = normalizeText(item?.price_data?.original_price_tag || '');
        const renewPriceTag = normalizeText(item?.price_data?.renew_price_tag || '');
        const currentPrice = priceTag ? Number(priceTag) : null;
        const originalPrice = originalPriceTag ? Number(originalPriceTag) : null;
        const renewPrice = renewPriceTag ? Number(renewPriceTag) : null;
        const usageText = normalizeText(Array.isArray(item.credit_benefit) ? item.credit_benefit[0] : '');

        return asPlan({
          name: item.title,
          currentPriceText: Number.isFinite(currentPrice)
            ? `¥${formatAmount(currentPrice)}/月`
            : normalizeText(item.instruction),
          currentPrice,
          originalPriceText:
            Number.isFinite(originalPrice) && Number.isFinite(currentPrice) && originalPrice > currentPrice
              ? `¥${formatAmount(originalPrice)}/月`
              : null,
          originalPrice:
            Number.isFinite(originalPrice) && Number.isFinite(currentPrice) && originalPrice > currentPrice
              ? originalPrice
              : null,
          unit: '月',
          notes: usageText
            ? `用量: ${usageText}`
            : Number.isFinite(renewPrice)
              ? `续费金额：¥${formatAmount(renewPrice)}/月`
              : null,
          serviceDetails: normalizeServiceDetails([
            ...(Array.isArray(item.credit_benefit) ? item.credit_benefit : []),
            ...(item.feature_title ? [item.feature_title] : []),
            ...(Array.isArray(item.feature_benefit) ? item.feature_benefit : []),
          ]),
        });
      }),
  );

  if (plans.length === 0) {
    throw new Error('Unable to build MiniMax token plans from combo products API');
  }

  return {
    provider: PROVIDER_IDS.MINIMAX,
    sourceUrls: unique([pageUrl, docsUrl, apiUrl]),
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

function parseBaiduTokenPlanTierLabel(rawName) {
  const value = normalizeText(rawName);
  if (!value) {
    return null;
  }
  const match = value.match(/\b(Mini|Lite|Pro|Max)\b/i);
  if (!match) {
    return null;
  }
  return match[1].replace(/^./, (char) => char.toUpperCase());
}

function readBaiduCardField(cardHtml, label) {
  const html = String(cardHtml || '');
  const structured = html.match(
    new RegExp(
      `${label}\\s*</p>\\s*<p[^>]*>\\s*([^<]+)\\s*</p>|<p[^>]*>\\s*${label}\\s*</p>\\s*<p[^>]*>\\s*([^<]+)\\s*</p>`,
      'i',
    ),
  );
  if (structured) {
    return normalizeText(structured[1] || structured[2] || '');
  }

  const plain = stripTags(html);
  const plainMatch = plain.match(
    new RegExp(`${label}\\s+([^\\n]+?)(?=\\s*(?:商品类型|额度规格|使用期限|限时|￥|¥|立即购买|$))`, 'i'),
  );
  return normalizeText(plainMatch?.[1] || '');
}

function parseBaiduMonthlyRow(row) {
  const unit = normalizeText(row?.unit || '');
  if (!/月/.test(unit) || /季|年/.test(unit)) {
    return null;
  }
  const amount = Number(String(row?.price ?? '').replace(/,/g, ''));
  return Number.isFinite(amount) ? { amount, unit, deletePrice: row?.deletePrice } : null;
}

function baiduBillingModeLabel(tabName) {
  const value = normalizeText(tabName);
  if (/token/i.test(value)) {
    return 'Token 制';
  }
  if (/积分/.test(value)) {
    return '积分制';
  }
  return value || null;
}

function parseBaiduTokenPlansFromNextData(html) {
  const match = String(html || '').match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) {
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(match[1]);
  } catch {
    return null;
  }

  const modules = payload?.props?.pageProps?.modules;
  if (!Array.isArray(modules)) {
    return null;
  }

  const planModule = modules.find((module) => {
    const tabs = module?.data?.render?.tabs;
    return (
      Array.isArray(tabs) &&
      tabs.some((tab) => (tab?.items || []).some((item) => parseBaiduTokenPlanTierLabel(item?.title)))
    );
  });
  const tabs = planModule?.data?.render?.tabs || [];
  if (tabs.length === 0) {
    return null;
  }

  const labeledTabs = tabs
    .map((tab) => ({
      tab,
      modeLabel: baiduBillingModeLabel(tab?.tab?.name),
    }))
    .filter((item) => (item.tab?.items || []).some((entry) => parseBaiduTokenPlanTierLabel(entry?.title)));
  const hasTokenTab = labeledTabs.some((item) => item.modeLabel === 'Token 制');
  const hasCreditTab = labeledTabs.some((item) => item.modeLabel === '积分制');
  const suffixCreditPlans = hasTokenTab && hasCreditTab;

  const plans = [];
  for (const { tab, modeLabel } of labeledTabs) {
    for (const item of tab.items || []) {
      const tier = parseBaiduTokenPlanTierLabel(item?.title);
      const monthly =
        (item?.paramsTable || []).map((row) => parseBaiduMonthlyRow(row)).find(Boolean) ||
        parseBaiduMonthlyRow(item);
      if (!tier || !monthly) {
        continue;
      }

      const originalAmount = Number(String(monthly.deletePrice ?? '').replace(/,/g, ''));
      const quota = normalizeText((item.hotTags || []).map((tag) => tag?.text).filter(Boolean).join('；'));
      const parameterDetails = (item.parameters || [])
        .filter((param) => param?.name && param?.value && !/订阅周期/.test(param.name))
        .map((param) => `${normalizeText(param.name)}: ${normalizeText(param.value)}`);
      const useCreditSuffix = suffixCreditPlans && modeLabel === '积分制';

      plans.push(
        asPlan({
          name: useCreditSuffix ? `Token Plan ${tier}（积分制）` : `Token Plan ${tier}`,
          currentPriceText: `¥${formatAmount(monthly.amount)}/月`,
          currentPrice: monthly.amount,
          originalPriceText:
            Number.isFinite(originalAmount) && originalAmount > monthly.amount
              ? `¥${formatAmount(originalAmount)}/月`
              : null,
          originalPrice: Number.isFinite(originalAmount) && originalAmount > monthly.amount ? originalAmount : null,
          unit: '月',
          notes: item.subTitle ? `适用: ${normalizeText(item.subTitle)}` : null,
          serviceDetails: normalizeServiceDetails([
            quota ? `额度规格: ${quota}` : null,
            ...parameterDetails,
            modeLabel ? `计费模式: ${modeLabel}` : null,
          ]),
        }),
      );
    }
  }

  return plans.length > 0 ? dedupePlans(plans) : null;
}

function parseBaiduTokenPlansFromHtml(html) {
  const nextDataPlans = parseBaiduTokenPlansFromNextData(html);
  if (nextDataPlans?.length) {
    return nextDataPlans;
  }

  const cardRegex =
    /<h3[^>]*>\s*((?:Mini|Lite|Pro|Max)[^<]*)<\/h3>([\s\S]*?)(?=<h3[^>]*>\s*(?:Mini|Lite|Pro|Max)|应用场景|套餐使用说明|$)/gi;
  const cards = [...html.matchAll(cardRegex)];
  if (cards.length === 0) {
    return null;
  }

  const plainText = stripTags(html);
  const toolIntro = normalizeText(
    plainText.match(
      /适配\s*((?:Cursor|Claude\s*Code|Windsurf|Cline)(?:\s*[、,，]\s*[^等。；\n]+){0,5}等主流\s*AI\s*Coding\s*工具)/i,
    )?.[1] ||
      plainText.match(/适配\s*((?:Cursor|Claude\s*Code|Windsurf|Cline)[^。；\n]{0,40})/i)?.[1] ||
      '',
  );
  const modelIntro = normalizeText(
    plainText.match(/支持\s*((?:GLM|DeepSeek|Kimi)(?:\s*[、,，]\s*[^等。；\n]+){0,5}等主流顶尖模型)/i)?.[1] ||
      plainText.match(/支持\s*((?:GLM|DeepSeek|Kimi)[^。；\n]{0,40})/i)?.[1] ||
      '',
  );
  const noRateLimitNote = /完全取消\s*Coding\s*Plan\s*原有的三层限流|告别高峰时段限流/i.test(plainText)
    ? '套餐额度内取消 Coding Plan 三层限流'
    : null;

  const plans = [];
  for (const card of cards) {
    const rawName = normalizeText(card[1] || '');
    const tier = parseBaiduTokenPlanTierLabel(rawName);
    const body = card[2] || '';
    if (!tier) {
      continue;
    }

    const currentMatch = body.match(
      /<i[^>]*>\s*[￥¥]\s*<\/i>\s*<span[^>]*>\s*([0-9]+(?:\.[0-9]+)?)\s*<\/span>\s*<i[^>]*>\s*\/\s*月/i,
    );
    const originalMatch =
      body.match(/[￥¥]\s*(?:<!--\s*-->\s*)?([0-9]+(?:\.[0-9]+)?)\s*(?:<!--\s*-->\s*)?\/\s*月/gi) || [];
    const currentAmount = currentMatch ? Number(currentMatch[1]) : null;
    const originalCandidates = originalMatch
      .map((item) => {
        const amountMatch = item.match(/([0-9]+(?:\.[0-9]+)?)/);
        return amountMatch ? Number(amountMatch[1]) : null;
      })
      .filter((amount) => Number.isFinite(amount));
    const originalAmount =
      originalCandidates.find((amount) => Number.isFinite(currentAmount) && amount > currentAmount) ??
      (originalCandidates.length > 1 ? originalCandidates[originalCandidates.length - 1] : null);

    if (!Number.isFinite(currentAmount)) {
      continue;
    }

    const productType = readBaiduCardField(body, '商品类型') || 'Token Plan 个人版';
    const quotaText = readBaiduCardField(body, '额度规格');
    const periodText = readBaiduCardField(body, '使用期限');
    const audienceText = normalizeText(body.match(/<p[^>]*>\s*([^<]{4,40})\s*<\/p>/i)?.[1] || '');
    const promoLabel = /限时\s*5\s*折|限时五折|首购半价/i.test(body) ? '限时5折' : null;

    plans.push(
      asPlan({
        name: `Token Plan ${tier}`,
        currentPriceText: `¥${formatAmount(currentAmount)}/月`,
        currentPrice: currentAmount,
        originalPriceText:
          Number.isFinite(originalAmount) && originalAmount > currentAmount
            ? `¥${formatAmount(originalAmount)}/月`
            : null,
        originalPrice: Number.isFinite(originalAmount) && originalAmount > currentAmount ? originalAmount : null,
        unit: '月',
        notes: [promoLabel, audienceText ? `适用: ${audienceText}` : null].filter(Boolean).join('；') || null,
        serviceDetails: normalizeServiceDetails([
          quotaText ? `额度规格: ${quotaText}` : null,
          periodText ? `使用期限: ${periodText}` : null,
          modelIntro ? `支持模型: ${modelIntro}` : null,
          toolIntro ? `适配工具: ${toolIntro}` : null,
          noRateLimitNote,
          productType ? `商品类型: ${productType}` : null,
        ]),
      }),
    );
  }

  return plans.length > 0 ? dedupePlans(plans) : null;
}

function parseBaiduLegacyCodingPlansFromHtml(html) {
  const rows = extractRows(html);
  const planHeaderIndex = rows.findIndex(
    (row) => /coding\s*plan\s*lite/i.test(row.join(' ')) && /coding\s*plan\s*pro/i.test(row.join(' ')),
  );
  if (planHeaderIndex < 0) {
    return null;
  }
  const planHeaderRow = rows[planHeaderIndex];
  const tierColumns = new Map();
  for (let column = 0; column < planHeaderRow.length; column += 1) {
    const value = normalizeText(planHeaderRow[column]);
    if (/coding\s*plan\s*lite/i.test(value)) {
      tierColumns.set('Lite', column);
    } else if (/coding\s*plan\s*pro/i.test(value)) {
      tierColumns.set('Pro', column);
    }
  }
  const serviceRows = [];
  for (let rowIndex = planHeaderIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const rowLabel = normalizeText(rows[rowIndex]?.[0] || '');
    if (rowLabel === '开始使用') {
      break;
    }
    serviceRows.push(rows[rowIndex]);
  }
  const priceRow = serviceRows.find((row) => {
    const label = normalizeText(row?.[0] || '');
    return label === '套餐价格' || label === '价格';
  });
  if (!priceRow) {
    return null;
  }
  const promoPriceRow = serviceRows.find((row) =>
    /(?:限时)?特惠价格|优惠价格|活动价格/i.test(normalizeText(row?.[0] || '')),
  );
  const usageRow = serviceRows.find((row) => /每月限额|月用量|用量限制/i.test(normalizeText(row?.[0] || '')));
  const modelRow = serviceRows.find((row) => /支持模型/i.test(normalizeText(row?.[0] || '')));
  const plainText = stripTags(html);
  const toolIntro = normalizeText(
    plainText.match(/适配\s*(Claude\s*Code[^\s,，。；\n]*)/i)?.[1] ||
      plainText.match(/适配工具[：:]*\s*([^\n。；,，]{2,40}?)(?:\s+模型|\s*$)/i)?.[1] ||
      '',
  );
  const promoDetailsByTier = parseTencentPromoDetails(plainText);

  const plans = [];
  for (const tier of ['Lite', 'Pro']) {
    const column = tierColumns.get(tier);
    if (!Number.isInteger(column)) {
      continue;
    }
    const basePriceInfo = parseTierPriceBreakdown(priceRow[column]);
    const promoPriceInfo = parseTierPriceBreakdown(promoPriceRow?.[column] || '');
    const promoDetails = promoDetailsByTier.get(tier) || null;
    const priceInfo = Number.isFinite(promoPriceInfo.monthlyAmount)
      ? promoPriceInfo
      : promoDetails && Number.isFinite(promoDetails.monthlyAmount)
        ? promoDetails
        : basePriceInfo;
    if (!Number.isFinite(priceInfo.monthlyAmount)) {
      continue;
    }

    const originalMonthlyAmount =
      Number.isFinite(basePriceInfo.monthlyAmount) && basePriceInfo.monthlyAmount > priceInfo.monthlyAmount
        ? basePriceInfo.monthlyAmount
        : null;
    const usageText = normalizeText(usageRow?.[column] || '').replace(/(\d)\s*,\s*(\d{3})/g, '$1,$2');

    plans.push(
      asPlan({
        name: `Coding Plan ${tier}`,
        currentPriceText: `¥${formatAmount(priceInfo.monthlyAmount)}/月`,
        currentPrice: priceInfo.monthlyAmount,
        originalPriceText: Number.isFinite(originalMonthlyAmount) ? `¥${formatAmount(originalMonthlyAmount)}/月` : null,
        originalPrice: originalMonthlyAmount,
        unit: '月',
        notes: buildTierPriceNotes({
          ...priceInfo,
          firstMonthAmount: Number.isFinite(priceInfo.firstMonthAmount)
            ? priceInfo.firstMonthAmount
            : (promoDetails?.firstMonthAmount ?? null),
          secondMonthAmount: Number.isFinite(priceInfo.secondMonthAmount)
            ? priceInfo.secondMonthAmount
            : (promoDetails?.secondMonthAmount ?? null),
        }),
        serviceDetails: normalizeServiceDetails([
          usageText ? `用量限制: ${usageText}` : null,
          modelRow ? `支持模型: ${normalizeText(modelRow[column] || '')}` : null,
          toolIntro ? `适配工具: ${toolIntro}` : null,
        ]),
      }),
    );
  }

  return plans.length > 0 ? dedupePlans(plans) : null;
}

function parseBaiduCodingPlansFromHtml(html) {
  const tokenPlans = parseBaiduTokenPlansFromHtml(html);
  if (tokenPlans?.length) {
    return tokenPlans;
  }
  const legacyPlans = parseBaiduLegacyCodingPlansFromHtml(html);
  if (legacyPlans?.length) {
    return legacyPlans;
  }
  throw new Error('Unable to locate Baidu coding plan table');
}

async function parseBaiduCodingPlans() {
  const pageUrl = 'https://cloud.baidu.com/product/codingplan.html';
  const html = await fetchText(pageUrl);
  const plans = parseBaiduCodingPlansFromHtml(html);

  return {
    provider: PROVIDER_IDS.BAIDU,
    sourceUrls: [pageUrl],
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

async function parseTencentCodingPlans() {
  const pageUrl = TENCENT_CODING_PLAN_DOC_URL;
  let html = '';
  let rows = [];
  let plainText = '';
  let buyUrlFromPage = null;
  let resolvedDocUrl = null;
  let primaryError = null;

  try {
    html = await fetchText(pageUrl, { timeoutMs: 8_000 });
    rows = extractRows(html);
    plainText = stripTags(html);
  } catch (error) {
    primaryError = error;
  }

  const ensureFallbackData = async () => {
    const fallback = await parseTencentCodingPlansWithPlaywright(pageUrl).catch((error) => {
      if (primaryError) {
        throw new Error(`${primaryError.message}; Playwright fallback failed: ${error.message}`);
      }
      throw error;
    });
    rows = fallback.rows;
    plainText = fallback.plainText || plainText;
    buyUrlFromPage = fallback.buyUrl || buyUrlFromPage;
    resolvedDocUrl = fallback.url || resolvedDocUrl;
  };

  if (rows.length === 0) {
    await ensureFallbackData();
  }

  let planHeaderIndex = rows.findIndex(
    (row) => /lite\s*套餐/i.test(row.join(' ')) && /pro\s*套餐/i.test(row.join(' ')),
  );
  if (planHeaderIndex < 0) {
    await ensureFallbackData();
    planHeaderIndex = rows.findIndex((row) => /lite\s*套餐/i.test(row.join(' ')) && /pro\s*套餐/i.test(row.join(' ')));
  }
  if (planHeaderIndex < 0) {
    throw new Error('Unable to locate Tencent coding plan table');
  }

  const planHeaderRow = rows[planHeaderIndex];
  const tierColumns = new Map();
  for (let column = 0; column < planHeaderRow.length; column += 1) {
    const value = normalizeText(planHeaderRow[column]);
    if (/lite\s*套餐/i.test(value)) {
      tierColumns.set('Lite', column);
    } else if (/pro\s*套餐/i.test(value)) {
      tierColumns.set('Pro', column);
    }
  }

  const pricingRowLabels = new Set([
    '价格',
    '套餐价格',
    '刊例价',
    '原价',
    '限时特惠价格',
    '特惠价格',
    '优惠价格',
    '活动价格',
    '用量限制',
  ]);
  const collectPricingRows = () => {
    const pricingTableRows = [];
    for (let rowIndex = planHeaderIndex + 1; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      if (!row || row.length < planHeaderRow.length) {
        continue;
      }
      const label = normalizeText(row[0] || '');
      if (label === '模型' || label === 'AI 工具') {
        break;
      }
      if (pricingRowLabels.has(label)) {
        pricingTableRows.push(row);
      }
    }
    return pricingTableRows;
  };

  let pricingTableRows = collectPricingRows();
  let priceRow = pricingTableRows.find((row) =>
    ['价格', '套餐价格', '刊例价', '原价'].includes(normalizeText(row?.[0] || '')),
  );
  if (!priceRow) {
    await ensureFallbackData();
    planHeaderIndex = rows.findIndex((row) => /lite\s*套餐/i.test(row.join(' ')) && /pro\s*套餐/i.test(row.join(' ')));
    if (planHeaderIndex < 0) {
      throw new Error('Unable to locate Tencent coding plan table');
    }
    pricingTableRows = collectPricingRows();
    priceRow = pricingTableRows.find((row) =>
      ['价格', '套餐价格', '刊例价', '原价'].includes(normalizeText(row?.[0] || '')),
    );
  }
  if (!priceRow) {
    throw new Error('Unable to locate Tencent coding plan price row');
  }

  const promoPriceRow = pricingTableRows.find((row) =>
    /(?:限时)?特惠价格|优惠价格|活动价格/i.test(normalizeText(row?.[0] || '')),
  );
  const usageRow = pricingTableRows.find((row) => normalizeText(row?.[0] || '') === '用量限制');
  const modelIntro = normalizeText(plainText.match(/支持模型[：:]\s*([^。；\n]+)/i)?.[1] || '');
  const toolIntro = normalizeText(plainText.match(/适配工具[：:]\s*([^。；\n]+)/i)?.[1] || '');
  const buyUrl =
    buyUrlFromPage ||
    html.match(/https:\/\/buy\.cloud\.tencent\.com\/hunyuan[^\s"'<>]*/i)?.[0] ||
    html.match(/https:\/\/cloud\.tencent\.com\/act\/pro\/codingplan[^\s"'<>]*/i)?.[0] ||
    'https://buy.cloud.tencent.com/hunyuan';

  const promoDetailsByTier = parseTencentPromoDetails(plainText);

  const plans = [];
  for (const tier of ['Lite', 'Pro']) {
    const column = tierColumns.get(tier);
    if (!Number.isInteger(column)) {
      continue;
    }
    const basePriceInfo = parseTierPriceBreakdown(priceRow[column]);
    const promoPriceInfo = parseTierPriceBreakdown(promoPriceRow?.[column] || '');
    const promoDetails = promoDetailsByTier.get(tier) || null;
    const priceInfo = Number.isFinite(promoPriceInfo.monthlyAmount)
      ? promoPriceInfo
      : promoDetails && Number.isFinite(promoDetails.monthlyAmount)
        ? promoDetails
        : basePriceInfo;
    if (!Number.isFinite(priceInfo.monthlyAmount)) {
      continue;
    }

    const originalMonthlyAmount =
      Number.isFinite(basePriceInfo.monthlyAmount) && basePriceInfo.monthlyAmount > priceInfo.monthlyAmount
        ? basePriceInfo.monthlyAmount
        : null;
    const usageText = normalizeText(usageRow?.[column] || '').replace(/(\d)\s*,\s*(\d{3})/g, '$1,$2');

    plans.push(
      asPlan({
        name: `Coding Plan ${tier}`,
        currentPriceText: `¥${formatAmount(priceInfo.monthlyAmount)}/月`,
        currentPrice: priceInfo.monthlyAmount,
        originalPriceText: Number.isFinite(originalMonthlyAmount) ? `¥${formatAmount(originalMonthlyAmount)}/月` : null,
        originalPrice: originalMonthlyAmount,
        unit: '月',
        notes: buildTierPriceNotes({
          ...priceInfo,
          firstMonthAmount: Number.isFinite(priceInfo.firstMonthAmount)
            ? priceInfo.firstMonthAmount
            : (promoDetails?.firstMonthAmount ?? null),
          secondMonthAmount: Number.isFinite(priceInfo.secondMonthAmount)
            ? priceInfo.secondMonthAmount
            : (promoDetails?.secondMonthAmount ?? null),
        }),
        serviceDetails: normalizeServiceDetails([
          usageText ? `用量限制: ${usageText}` : null,
          modelIntro ? `支持模型: ${modelIntro}` : null,
          toolIntro ? `适配工具: ${toolIntro}` : null,
        ]),
      }),
    );
  }

  if (plans.length === 0) {
    throw new Error('Unable to parse Tencent coding plan standard monthly prices');
  }

  return {
    provider: PROVIDER_IDS.TENCENT,
    sourceUrls: unique([pageUrl, resolvedDocUrl, buyUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseJdCloudCodingPlans() {
  const priceUrl = 'https://www.jdcloud.com/cn/pages/codingplan';
  const docsUrl = 'https://docs.jdcloud.com/cn/jdaip/PackageOverview';
  const errors = [];
  let pricingPlans = [];
  let docsPlans = [];

  try {
    const rendered = await fetchRenderedPageHtml(priceUrl, 'JD Cloud Coding Plan price parser', {
      waitForText: /Coding\s*Plan\s*(Lite|Pro)|原价/,
      waitForTimeoutMs: 12_000,
      timeoutMs: 20_000,
    });
    pricingPlans = parseJdCloudCodingPlansFromText(rendered.text);
    if (pricingPlans.length === 0) {
      pricingPlans = parseJdCloudCodingPlansFromPageHtml(rendered.html);
    }
  } catch (error) {
    errors.push(`Playwright price parse failed: ${error.message || error}`);
  }

  if (pricingPlans.length === 0) {
    try {
      const html = await fetchText(priceUrl);
      pricingPlans = parseJdCloudCodingPlansFromPageHtml(html);
      if (pricingPlans.length === 0) {
        pricingPlans = parseJdCloudCodingPlansFromText(stripTags(html));
      }
    } catch (error) {
      errors.push(`price HTML fetch failed: ${error.message || error}`);
    }
  }

  try {
    const rendered = await fetchRenderedPageText(docsUrl, 'JD Cloud Coding Plan docs parser', {
      waitForText: /套餐详情|Lite套餐/,
      waitForTimeoutMs: 12_000,
      timeoutMs: 20_000,
    });
    docsPlans = parseJdCloudCodingPlansFromDocsText(rendered.text);
  } catch (error) {
    errors.push(`Playwright docs parse failed: ${error.message || error}`);
  }

  if (docsPlans.length === 0) {
    try {
      const html = await fetchText(docsUrl);
      docsPlans = parseJdCloudCodingPlansFromDocsText(html);
    } catch (error) {
      errors.push(`docs HTML fetch failed: ${error.message || error}`);
    }
  }

  const plans = pricingPlans.length > 0 ? mergeJdCloudPricingAndDocsPlans(pricingPlans, docsPlans) : docsPlans;

  if (plans.length === 0) {
    const reasonText = errors.length > 0 ? ` (${errors.join('; ')})` : '';
    throw new Error(`Unable to parse JD Cloud coding plan details${reasonText}`);
  }

  return {
    provider: PROVIDER_IDS.JDCLOUD,
    sourceUrls: unique([priceUrl, docsPlans.length > 0 ? docsUrl : null]),
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

async function parseKwaikatCodingPlans() {
  const pageUrl = 'https://www.streamlake.com/marketing/coding-plan';
  const configUrl =
    'https://www.streamlake.com/api/get-kconf-content?key=website_kat_coder_coding_plan&name=platform_web&folder=streamlake';
  const detailUrl = 'https://console.streamlake.com/api/common/describe-product-detail';

  const configPayload = await fetchJson(configUrl);
  const monthPackages = Array.isArray(configPayload?.monthPackages)
    ? configPayload.monthPackages
    : Array.isArray(configPayload?.data?.monthPackages)
      ? configPayload.data.monthPackages
      : [];
  if (monthPackages.length === 0) {
    throw new Error('Unable to parse KwaiKAT month package config');
  }

  const skuIdList = unique(monthPackages.map((item) => item?.skuId));
  const detailPayload = await fetchJson(detailUrl, {
    method: 'POST',
    headers: {
      ...COMMON_HEADERS,
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json',
      origin: 'https://www.streamlake.com',
      referer: pageUrl,
    },
    body: JSON.stringify({
      productType: 'standard',
      productCategory: 'kat_coder_coding_plan',
      skuIdList,
    }),
  });

  const discountList = Array.isArray(detailPayload?.data?.data?.productDiscountList)
    ? detailPayload.data.data.productDiscountList
    : Array.isArray(detailPayload?.data?.productDiscountList)
      ? detailPayload.data.productDiscountList
      : Array.isArray(detailPayload?.productDiscountList)
        ? detailPayload.productDiscountList
        : [];
  if (discountList.length === 0) {
    throw new Error('Unable to parse KwaiKAT monthly discount list');
  }

  const packageBySkuId = new Map(monthPackages.map((item) => [item?.skuId, item]));
  const orderBySkuId = new Map(monthPackages.map((item, index) => [item?.skuId, index]));

  const plans = discountList
    .map((item) => {
      const packageMeta = packageBySkuId.get(item?.skuId) || {};
      const specUnit = normalizeText(item?.resourcePackBases?.[0]?.resourcePackSpecUnit || '');
      if (!isMonthlyUnit(specUnit)) {
        return null;
      }
      const discountPrice = Number(item?.discountPrice);
      const originalPrice = Number(item?.originalPrice);
      const level = normalizeText(packageMeta?.level || packageMeta?.skuName || '');
      const name = level ? `KAT Coding ${level}` : normalizeText(item?.skuName || 'KAT Coding');
      const serviceItems = [packageMeta?.desc, ...(Array.isArray(packageMeta?.descList) ? packageMeta.descList : [])]
        .filter(Boolean)
        .map((value) => normalizeText(value));
      return {
        order: orderBySkuId.get(item?.skuId) ?? 999,
        plan: asPlan({
          name,
          currentPriceText: Number.isFinite(discountPrice) ? `¥${formatAmount(discountPrice)}/月` : null,
          currentPrice: Number.isFinite(discountPrice) ? discountPrice : null,
          originalPriceText:
            Number.isFinite(originalPrice) && Number.isFinite(discountPrice) && originalPrice > discountPrice
              ? `¥${formatAmount(originalPrice)}/月`
              : null,
          originalPrice: Number.isFinite(originalPrice) ? originalPrice : null,
          unit: '月',
          notes: serviceItems.join('；'),
          serviceDetails: serviceItems,
        }),
      };
    })
    .filter(Boolean)
    .sort((left, right) => left.order - right.order)
    .map((entry) => entry.plan);

  if (plans.length === 0) {
    throw new Error('Unable to parse KwaiKAT standard monthly plans');
  }

  return {
    provider: PROVIDER_IDS.KWAIKAT,
    sourceUrls: [pageUrl, configUrl, detailUrl],
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

function buildXAioPlanName(name, nameCn) {
  return nameCn ? `${name}（${nameCn}）` : name;
}

function extractXAioQuotedValues(value) {
  const items = [];
  let quote = null;
  let current = '';
  let escaping = false;

  for (const char of String(value || '')) {
    if (!quote) {
      if (char === '"' || char === "'") {
        quote = char;
        current = '';
        escaping = false;
      }
      continue;
    }
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === '\\') {
      escaping = true;
      continue;
    }
    if (char === quote) {
      const normalized = normalizeText(current);
      if (normalized) {
        items.push(normalized);
      }
      quote = null;
      current = '';
      continue;
    }
    current += char;
  }

  return unique(items);
}

function buildXAioPlansFromBundle(appJs) {
  const planRegex =
    /\{id:"([^"]+)",name:"([^"]+)",nameCN:"([^"]+)"[\s\S]*?price:\{monthly:([0-9]+(?:\.[0-9]+)?)[\s\S]*?firstOrder:\{monthly:([0-9]+(?:\.[0-9]+)?)[\s\S]*?description:"([^"]*)"[\s\S]*?features:\[([^\]]*)\]/g;
  const plans = [];
  const seenIds = new Set();
  let match;
  while ((match = planRegex.exec(appJs)) !== null) {
    const planId = match[1];
    if (seenIds.has(planId)) {
      continue;
    }
    seenIds.add(planId);
    const name = normalizeText(match[2]);
    const nameCn = normalizeText(match[3]);
    const monthlyPrice = Number(match[4]);
    const firstOrderPrice = Number(match[5]);
    const description = normalizeText(match[6]);
    const featureBlock = String(match[7] || '');
    const features = extractXAioQuotedValues(featureBlock).map((item) =>
      item === '贾维斯' && /OpenClaw/.test(featureBlock)
        ? `激活开箱即用的OpenClaw！可领取一台属于自己的"贾维斯"！`
        : item,
    );
    if (!Number.isFinite(monthlyPrice)) {
      continue;
    }
    plans.push(
      asPlan({
        name: buildXAioPlanName(name, nameCn),
        currentPriceText: `¥${formatAmount(monthlyPrice)}/月`,
        currentPrice: monthlyPrice,
        unit: '月',
        notes: [
          Number.isFinite(firstOrderPrice) && firstOrderPrice < monthlyPrice
            ? `首购优惠：¥${formatAmount(firstOrderPrice)}/月`
            : null,
        ]
          .filter(Boolean)
          .join('；'),
        serviceDetails: [description ? `适用场景: ${description}` : null, ...features],
      }),
    );
  }
  return dedupePlans(plans);
}

async function waitForMs(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchXAioTextWithRetry(url, options = {}, attempts = 2) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetchText(url, options);
    } catch (error) {
      lastError = error;
      const message = error?.message || String(error || 'unknown error');
      const isRetryable =
        /(?:\b5\d{2}\b)|fetch failed|timeout|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(message);
      if (!isRetryable || attempt >= attempts) {
        break;
      }
      await waitForMs(400 * attempt);
    }
  }
  throw lastError;
}

async function parseXAioCodingPlansWithPlaywright(pageUrl) {
  const chromium = await loadPlaywrightChromium('X-AIO fallback');
  const browser = await launchPricingBrowser(chromium);
  try {
    const page = await browser.newPage();
    await page.goto(pageUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 6_000,
    });
    await page.waitForFunction(
      () => Array.from(document.scripts).some((script) => /\/assets\/index-[^"'\s]+\.js/i.test(script.src || '')),
      undefined,
      { timeout: 3_000 },
    );
    const appUrl = await page.evaluate(
      () =>
        Array.from(document.scripts)
          .map((script) => script.src)
          .find((src) => /\/assets\/index-[^"'\s]+\.js/i.test(src || '')) || null,
    );
    if (!appUrl) {
      throw new Error('Unable to locate X-AIO app script via Playwright');
    }
    const appJs = await page.evaluate(async (url) => {
      const response = await fetch(url, { credentials: 'same-origin' });
      if (!response.ok) {
        throw new Error(`Request failed: ${url} -> ${response.status}`);
      }
      return await response.text();
    }, appUrl);
    return {
      appUrl,
      plans: buildXAioPlansFromBundle(appJs),
    };
  } finally {
    await browser.close();
  }
}

async function parseXAioCodingPlans() {
  const pageUrl = 'https://code.x-aio.com/';

  let plans = [];
  let resolvedAppUrl = null;
  let bundleError = null;
  try {
    const html = await fetchXAioTextWithRetry(pageUrl, { timeoutMs: 12_000 }, 2);
    const appPath = html.match(/\/assets\/index-[^"'\s]+\.js/i)?.[0];
    if (!appPath) {
      throw new Error('Unable to locate X-AIO app script');
    }
    resolvedAppUrl = absoluteUrl(appPath, pageUrl);
    const appJs = await fetchXAioTextWithRetry(resolvedAppUrl, { timeoutMs: 45_000 }, 2);
    plans = buildXAioPlansFromBundle(appJs);
  } catch (error) {
    bundleError = error;
  }

  if (plans.length === 0) {
    const fallback = await parseXAioCodingPlansWithPlaywright(pageUrl).catch((error) => {
      if (bundleError) {
        throw new Error(`${bundleError.message}; Playwright fallback failed: ${error.message}`);
      }
      throw error;
    });
    plans = fallback.plans;
    resolvedAppUrl = fallback.appUrl || resolvedAppUrl;
  }

  if (plans.length === 0) {
    throw new Error('Unable to parse X-AIO coding plan standard monthly prices');
  }

  return {
    provider: PROVIDER_IDS.XAIO,
    sourceUrls: unique([pageUrl, resolvedAppUrl]),
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

function parseCompshareCodingPlansFromHtml(html) {
  const rows = extractRows(html);
  const comparisonHeaderRow =
    rows.find((row) => {
      const cells = (row || []).map((cell) => normalizeText(cell));
      return cells.length >= 3 && /Lite|基础版/i.test(cells.join(' ')) && /Pro|高级版/i.test(cells.join(' '));
    }) || null;
  const priceRow =
    rows.find((row) => {
      const label = normalizeText(row?.[0] || '');
      return (
        /^(月费|价格|套餐价格)$/.test(label) && (row || []).some((cell, index) => index > 0 && isMonthlyPriceText(cell))
      );
    }) || null;

  if (comparisonHeaderRow && priceRow) {
    const plans = [];
    for (let column = 1; column < comparisonHeaderRow.length; column += 1) {
      const name = normalizeText(comparisonHeaderRow[column]);
      const rawPrice = normalizeText(priceRow[column]);
      if (!name || !rawPrice || !isMonthlyPriceText(rawPrice)) {
        continue;
      }
      const amount = parsePriceText(rawPrice).amount;
      const serviceDetails = [];
      for (const row of rows) {
        const label = normalizeText(row?.[0] || '');
        const value = normalizeText(row?.[column] || '');
        if (!label || !value || row === comparisonHeaderRow || row === priceRow) {
          continue;
        }
        serviceDetails.push(`${label}: ${value}`);
      }
      plans.push(
        asPlan({
          name,
          currentPriceText: rawPrice,
          currentPrice: Number.isFinite(amount) ? amount : null,
          unit: '月',
          serviceDetails,
        }),
      );
    }

    return dedupePlans(plans);
  }

  const rowPlanHeaderRow = rows.find((row) => normalizeText(row?.[0] || '') === '套餐名称' && row.length >= 5) || null;
  const plans = [];
  for (const row of rows) {
    const rawName = normalizeText(row?.[0] || '');
    const rawPrice = normalizeText(row?.[1] || '');
    if (!rawName || !rawPrice || !isMonthlyPriceText(rawPrice)) {
      continue;
    }
    const amount = parsePriceText(rawPrice).amount;
    const serviceDetails = [];
    for (let column = 2; column < row.length; column += 1) {
      const value = normalizeText(row[column]);
      if (!value) {
        continue;
      }
      const label = normalizeText(rowPlanHeaderRow?.[column] || '');
      serviceDetails.push(label ? `${label}: ${value}` : value);
    }
    plans.push(
      asPlan({
        name: rawName,
        currentPriceText: rawPrice,
        currentPrice: Number.isFinite(amount) ? amount : null,
        unit: '月',
        serviceDetails,
      }),
    );
  }

  return dedupePlans(plans);
}

async function parseCompshareCodingPlans() {
  const pageUrl = 'https://www.compshare.cn/docs/modelverse/package_plan/package';
  const html = await fetchText(pageUrl);
  const plans = parseCompshareCodingPlansFromHtml(html);

  if (plans.length === 0) {
    throw new Error('Unable to parse Compshare standard monthly plans');
  }

  return {
    provider: PROVIDER_IDS.COMPSHARE,
    sourceUrls: [pageUrl],
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

function parseAliyunServiceDetailsFromPageHtml(html) {
  const featureMatches = [
    {
      label: '能力',
      titlePattern: /支持<em>\s*更多模型\s*<\/em>|支持\s*更多模型/,
      descPattern: /支持千问系列模型[\s\S]*?Qwen3\.5-Plus[\s\S]*?更多模型持续接入中。/,
    },
    {
      label: '工具',
      titlePattern: /适配更多\s*AI\s*工具/,
      descPattern:
        /支持\s*Qwen Code、Qoder、OpenClaw、OpenCode、Claude Code、Claude Code IDE插件、Codex、Cline、Cursor、Kilo CLI、Kilo Code IDE 插件等工具。/,
    },
    {
      label: '权益',
      titlePattern: /价格更加优惠/,
      descPattern: /更大容量，更快、更稳，专为 AI Coding 场景打造。/,
    },
  ];

  const details = [];
  for (const item of featureMatches) {
    const titleMatch = html.match(item.titlePattern);
    const descMatch = html.match(item.descPattern);
    if (!titleMatch || !descMatch) {
      continue;
    }
    const desc = normalizeText(stripTags(descMatch[0]));
    if (!desc) {
      continue;
    }
    details.push(`${item.label}: ${desc}`);
  }

  const normalized = normalizeServiceDetails(details);
  const detailsByTier = new Map();
  if (normalized) {
    detailsByTier.set('Lite', normalized);
    detailsByTier.set('Pro', normalized);
  }
  return detailsByTier;
}

function parseAliyunServiceDetailsFromDocsHtml(html) {
  const detailsByTier = new Map();
  const rows = extractRows(html);
  const docsText = normalizeText(stripTags(html));
  const cleanupDocsValue = (value) =>
    normalizeText(
      String(value || '')
        .replace(/\\n/gi, ' ')
        .replace(/\\+&nbsp;?/gi, ' ')
        .replace(/\\+/g, ' ')
        .replace(/\s+/g, ' '),
    );
  const proColumn =
    rows
      .find((row) => row.some((cell) => /Pro\s*高级套餐/i.test(cleanupDocsValue(cell || ''))))
      ?.findIndex((cell) => /Pro\s*高级套餐/i.test(cleanupDocsValue(cell || ''))) ?? -1;

  if (proColumn > 0) {
    const proDetails = [];
    for (const row of rows) {
      const label = cleanupDocsValue(row?.[0] || '');
      const value = cleanupDocsValue(row?.[proColumn] || '');
      if (!label || !value || label === '价格') {
        continue;
      }
      proDetails.push(`${label}: ${value}`);
    }
    const normalizedProDetails = normalizeServiceDetails(proDetails);
    if (normalizedProDetails) {
      detailsByTier.set('Pro', normalizedProDetails);
    }
  }

  const liteDiscontinuedMatch =
    docsText.match(
      /Lite\s*套餐自\s*2026\s*年\s*3\s*月\s*20\s*日[\s\S]*?停止新购[\s\S]*?4\s*月\s*13\s*日[\s\S]*?停止续费与升级/,
    ) ||
    docsText.match(
      /Coding Plan Lite\s*基础版本已于\s*2026\s*年\s*3\s*月\s*20\s*日起停止新购[\s\S]*?4\s*月\s*13\s*日起停止续费与升级[\s\S]*?已购买的用户可继续使用至服务到期/,
    ) ||
    docsText.match(/Lite\s*基础套餐将停止接受新购订单[\s\S]*?已购买用户的使用、续费及套餐升级权益保持不变/);
  const liteExistingUserMatch =
    docsText.match(/已购买\s*Coding Plan Lite\s*基础套餐的用户可继续使用至服务到期/) ||
    docsText.match(/已购买的用户可继续使用至服务到期/);
  if (liteDiscontinuedMatch || liteExistingUserMatch) {
    const liteDiscontinuedText = normalizeText(liteDiscontinuedMatch?.[0] || '');
    detailsByTier.set(
      'Lite',
      normalizeServiceDetails([
        '状态: 已停止新购，已停止续费与升级',
        /2026\s*年\s*3\s*月\s*20\s*日/.test(liteDiscontinuedText)
          ? '新购停止时间: 2026 年 3 月 20 日 00:00:00（UTC+08:00）'
          : null,
        /4\s*月\s*13\s*日/.test(liteDiscontinuedText)
          ? '续费升级停止时间: 2026 年 4 月 13 日 18:00:00（UTC+08:00）'
          : null,
        liteExistingUserMatch ? `已购权益: ${normalizeText(liteExistingUserMatch[0])}` : null,
      ]),
    );
  }

  return detailsByTier;
}

async function parseAliyunCodingPlans() {
  const pageUrl = 'https://www.aliyun.com/benefit/scene/codingplan';
  const docsUrl = 'https://help.aliyun.com/zh/model-studio/coding-plan';
  const html = await fetchTextWithRetry(pageUrl, {}, 3);
  const serviceDetailsByTier = parseAliyunServiceDetailsFromPageHtml(html);
  try {
    const docsHtml = await fetchTextWithRetry(docsUrl, {}, 3);
    const docsDetailsByTier = parseAliyunServiceDetailsFromDocsHtml(docsHtml);
    for (const [tier, details] of docsDetailsByTier.entries()) {
      const merged = normalizeServiceDetails([...(serviceDetailsByTier.get(tier) || []), ...(details || [])]);
      if (merged) {
        serviceDetailsByTier.set(tier, merged);
      }
    }
  } catch {
    // Keep pricing fetch resilient when docs metadata is temporarily unavailable.
  }
  const rawEntryUrl = html.match(
    /(?:https?:)?\/\/(?:cloud-assets\.alicdn\.com|website\.alyasset\.com)\/lowcode\/entry\/prod\/[^"'\s]+\.js/i,
  )?.[0];
  const entryUrl =
    rawEntryUrl && /coding\s*plan|sfm_codingplan/i.test(html)
      ? absoluteUrl(rawEntryUrl.startsWith('//') ? `https:${rawEntryUrl}` : rawEntryUrl, pageUrl)
      : null;
  const queryPriceUrl = 'https://t.aliyun.com/abs/promotion/queryPrice';
  const planDefs = [
    {
      tier: 'Lite',
      commodityId: 10000019802,
      subscriptionTypeName: 'Lite 基础套餐',
      subscriptionTypeValue: 'lite',
    },
    {
      tier: 'Pro',
      commodityId: 10000019803,
      subscriptionTypeName: 'Pro 高级套餐',
      subscriptionTypeValue: 'pro',
    },
  ];
  const buildAliyunPriceParam = (planDef) => ({
    commodityId: planDef.commodityId,
    commodities: [
      {
        couponNum: 'default',
        orderType: 'BUY',
        components: [
          {
            componentCode: 'subscription_type',
            instanceProperty: [
              {
                code: 'subscription_type',
                name: planDef.subscriptionTypeName,
                value: planDef.subscriptionTypeValue,
              },
            ],
            componentName: '订阅套餐',
          },
        ],
        quantity: 1,
        specCode: 'sfm_codingplan_public_cn',
        chargeType: 'PREPAY',
        pricingCycleTitle: '月',
        duration: '1',
        orderParams: {
          queryGetCouponActivity: true,
          order_created_by: 'merak',
          pricing_trigger_type: 'default',
        },
        chargeTypeTitle: '预付费',
        commodityCode: 'sfm_codingplan_public_cn',
        autoRenew: false,
        pricingCycle: 'Month',
        commodityName: '阿里云百炼 Coding Plan',
        uniqLabel: `sfm_codingplan_public_cn.${planDef.commodityId}.0`,
      },
    ],
  });
  const centToYuan = (value) => {
    const amount = Number(value);
    if (!Number.isFinite(amount)) {
      return null;
    }
    return amount / 100;
  };

  const plans = [];
  for (const planDef of planDefs) {
    const payload = await fetchJsonWithRetry(
      queryPriceUrl,
      {
        method: 'POST',
        headers: {
          ...COMMON_HEADERS,
          accept: 'application/json, text/plain, */*',
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          origin: 'https://www.aliyun.com',
          referer: pageUrl,
        },
        body: `param=${encodeURIComponent(JSON.stringify(buildAliyunPriceParam(planDef)))}`,
      },
      3,
    );
    if (!payload || payload.success !== true || String(payload.code) !== '200') {
      continue;
    }
    const articleItem = payload?.data?.articleItemResults?.[0] || null;
    if (!articleItem) {
      continue;
    }
    const moduleResult =
      articleItem?.moduleResults?.find((item) => item?.moduleCode === 'subscription_type') ||
      articleItem?.moduleResults?.[0] ||
      null;
    const discountedCents = Number(
      moduleResult?.price?.discountedUnitPrice ??
        moduleResult?.price?.discountedPrice ??
        articleItem?.price?.discountedUnitPrice ??
        articleItem?.price?.discountedPrice,
    );
    const listCents = Number(
      moduleResult?.price?.unitPrice ??
        moduleResult?.depreciateInfo?.listPrice ??
        articleItem?.price?.unitPrice ??
        articleItem?.depreciateInfo?.listPrice,
    );
    const currentAmount = centToYuan(discountedCents);
    const originalAmount = centToYuan(listCents);
    if (!Number.isFinite(currentAmount)) {
      continue;
    }
    const promoLabel = normalizeText(payload?.data?.promotionLabelInfo?.common?.display?.join(' ')) || null;
    const activityName =
      normalizeText(moduleResult?.depreciateInfo?.finalActivity?.activityName || articleItem?.name || '') || null;
    plans.push(
      asPlan({
        name: `Coding Plan ${planDef.tier}`,
        currentPriceText: `¥${formatAmount(currentAmount)}/月`,
        currentPrice: currentAmount,
        originalPriceText:
          Number.isFinite(originalAmount) && originalAmount > currentAmount
            ? `¥${formatAmount(originalAmount)}/月`
            : null,
        originalPrice: Number.isFinite(originalAmount) ? originalAmount : null,
        unit: '月',
        notes:
          planDef.tier === 'Lite' &&
          (serviceDetailsByTier.get(planDef.tier) || []).some((detail) => /停止新购/.test(detail))
            ? '已停止新购/续费升级，仅已购用户可用至到期'
            : promoLabel || null,
        serviceDetails: serviceDetailsByTier.get(planDef.tier) || (activityName ? [activityName] : null),
      }),
    );
  }

  if (plans.length === 0) {
    throw new Error('Aliyun page currently does not expose coding plan prices');
  }

  return {
    provider: PROVIDER_IDS.ALIYUN,
    sourceUrls: unique([pageUrl, entryUrl, queryPriceUrl, docsUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

const ALIYUN_TOKEN_PERSONAL_DOCS_URL = 'https://help.aliyun.com/zh/model-studio/token-plan-personal-overview';
const ALIYUN_TOKEN_TEAM_DOCS_URL = 'https://help.aliyun.com/zh/model-studio/token-plan-team-overview';

function normalizeAliyunSeatType(value) {
  if (/标准(?:座|坐)席/.test(value)) {
    return '标准座席';
  }
  if (/高级(?:座|坐)席/.test(value)) {
    return '高级座席';
  }
  if (/尊享(?:座|坐)席/.test(value)) {
    return '尊享座席';
  }
  return null;
}

function formatAliyunTokenPrice(amountText, unitText) {
  const unit = unitText.replace(/\s+/g, '').replace(/坐席/g, '座席');
  return `¥${amountText}/${unit === '个' ? '个/月' : unit}`;
}

function parseAliyunTokenPriceCell(value) {
  const text = normalizeText(value);
  const prices = [
    ...text.matchAll(
      /(?:¥|￥)?\s*([0-9]+(?:,[0-9]{3})*(?:\.\d+)?)\s*(?:元)?\s*\/\s*((?:座席|坐席|个)(?:\s*\/\s*月)?|月)/gi,
    ),
  ].map((match) => ({
    amount: Number(match[1].replace(/,/g, '')),
    text: formatAliyunTokenPrice(match[1], match[2]),
  }));
  const current = prices.at(-1);
  const original = /(?:原价|限时价|限时)/.test(text) && prices.length > 1 ? prices[0] : null;
  return {
    currentPriceText: current?.text || null,
    originalPriceText: original?.text || null,
  };
}

function readAliyunTokenTableRows(html) {
  return (String(html || '').match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) || []).map((table) =>
    extractRows(table).map((row) => row.map((cell) => normalizeText(cell))),
  );
}

function parseAliyunTokenColumnPlans(rows) {
  const findRow = (label) => rows.find((row) => label.test(row[0] || ''));
  const headerRow = rows.find((row) => row.some((cell) => /标准(?:座|坐)席/.test(cell)));
  const priceRow = findRow(/^定价$/);
  const quotaRow = findRow(/^每月(?:总)?(?:额度|限额)$/);
  const fiveHourLimitRow = findRow(/^5\s*小时限额$/);
  const sevenDayLimitRow = findRow(/^7\s*天限额$/);
  const modelRow = findRow(/^模型$/);
  const commonDetails = normalizeServiceDetails([
    '计费方式: 按 Token 消耗抵扣 Credits',
    fiveHourLimitRow?.[1] ? `5 小时限额: ${fiveHourLimitRow[1]}` : null,
    sevenDayLimitRow?.[1] ? `7 天限额: ${sevenDayLimitRow[1]}` : null,
    modelRow?.[1] ? `支持模型: ${modelRow[1]}` : null,
  ]);
  const plans = (headerRow || [])
    .slice(1)
    .map((header, index) => {
      const seatType = normalizeAliyunSeatType(header);
      const price = parseAliyunTokenPriceCell(priceRow?.[index + 1] || '');
      if (!seatType || !price.currentPriceText) {
        return null;
      }
      const credits = quotaRow?.[index + 1] || null;
      return asPlan({
        name: `Token Plan ${seatType}`,
        currentPriceText: price.currentPriceText,
        originalPriceText: price.originalPriceText,
        unit: '座席/月',
        serviceDetails: normalizeServiceDetails([
          credits ? `额度: ${credits}` : null,
          ...(commonDetails || []),
        ]),
      });
    })
    .filter(Boolean);

  const sharedPackageIndex = (headerRow || []).findIndex((header) => /共享用量包/.test(header));
  const sharedPackagePrice = parseAliyunTokenPriceCell(priceRow?.[sharedPackageIndex] || '');
  if (sharedPackageIndex > 0 && sharedPackagePrice.currentPriceText) {
    const credits = quotaRow?.[sharedPackageIndex] || null;
    plans.push(
      asPlan({
        name: 'Token Plan 共享用量包',
        currentPriceText: sharedPackagePrice.currentPriceText,
        originalPriceText: sharedPackagePrice.originalPriceText,
        unit: '个/月',
        serviceDetails: normalizeServiceDetails([credits ? `额度: ${credits}` : null, '跨座席共享的弹性用量包']),
      }),
    );
  }
  return plans;
}

function parseAliyunTokenPersonalPlans(rows) {
  const headerRow = rows.find(
    (row) => row.filter((cell) => /(?:Lite|Essential|Standard|Pro)\s*套餐/i.test(cell)).length >= 2,
  );
  if (!headerRow) {
    return [];
  }
  const priceRow = rows.find((row) => /^定价$/.test(row[0] || ''));
  const quotaRow = rows.find((row) => /^每月(?:总)?(?:额度|限额)$/.test(row[0] || ''));
  const concurrencyRow = rows.find((row) => /^并发\s*Agent$/i.test(row[0] || ''));
  const benefitRow = rows.find((row) => /^权益$/.test(row[0] || ''));
  return headerRow
    .slice(1)
    .map((header, index) => {
      const tierMatch = header.match(/(Lite|Essential|Standard|Pro)/i);
      const price = parseAliyunTokenPriceCell(priceRow?.[index + 1] || '');
      if (!tierMatch || !price.currentPriceText) {
        return null;
      }
      const tier = tierMatch[1][0].toUpperCase() + tierMatch[1].slice(1).toLowerCase();
      const credits = quotaRow?.[index + 1] || null;
      const concurrency = concurrencyRow?.[index + 1] || null;
      const benefits = benefitRow?.[index + 1] || null;
      const promoNote = normalizeText(priceRow?.[index + 1] || '').match(/新用户[^0-9]*[0-9][^。]*/)?.[0] || null;
      return asPlan({
        name: `Token Plan ${tier}`,
        currentPriceText: price.currentPriceText,
        originalPriceText: price.originalPriceText,
        unit: '月',
        notes: promoNote,
        serviceDetails: normalizeServiceDetails([
          '版本: 个人版',
          credits ? `额度: ${credits}` : null,
          concurrency ? `并发 Agent: ${concurrency}` : null,
          benefits ? `权益: ${benefits}` : null,
          '计费方式: 按 Token 消耗抵扣 Credits',
        ]),
      });
    })
    .filter(Boolean);
}

function parseAliyunTokenRowPlans(rows) {
  const header = rows[0] || [];
  const seatTypeIndex = header.findIndex((cell) => /(?:座|坐)席类型/.test(cell));
  const priceIndex = header.findIndex((cell) => /^价格$/.test(cell));
  const quotaIndex = header.findIndex((cell) => /^额度$/.test(cell));
  const scenarioIndex = header.findIndex((cell) => /^适用场景$/.test(cell));
  if (seatTypeIndex < 0 || priceIndex < 0) {
    return [];
  }
  return rows
    .slice(1)
    .map((row) => {
      const seatType = normalizeAliyunSeatType(row[seatTypeIndex] || '');
      const price = parseAliyunTokenPriceCell(row[priceIndex] || '');
      if (!seatType || !price.currentPriceText) {
        return null;
      }
      const credits = quotaIndex >= 0 ? row[quotaIndex] : null;
      const scenario = scenarioIndex >= 0 ? row[scenarioIndex] : null;
      return asPlan({
        name: `Token Plan ${seatType}`,
        currentPriceText: price.currentPriceText,
        originalPriceText: price.originalPriceText,
        unit: '座席/月',
        notes: scenario || null,
        serviceDetails: normalizeServiceDetails([
          '版本: 团队版',
          credits ? `额度: ${credits}` : null,
          scenario ? `适用场景: ${scenario}` : null,
          '计费方式: 按 Token 消耗抵扣 Credits',
        ]),
      });
    })
    .filter(Boolean);
}

function parseAliyunTokenSharedPackagePlans(rows) {
  const header = rows[0] || [];
  if (!header.some((cell) => /^档位$/.test(cell)) || !header.some((cell) => /^价格$/.test(cell))) {
    return [];
  }
  const nameIndex = header.findIndex((cell) => /^档位$/.test(cell));
  const priceIndex = header.findIndex((cell) => /^价格$/.test(cell));
  const quotaIndex = header.findIndex((cell) => /^额度$/.test(cell));
  return rows
    .slice(1)
    .map((row) => {
      if (!/共享用量包/.test(row[nameIndex] || '')) {
        return null;
      }
      const price = parseAliyunTokenPriceCell(row[priceIndex] || '');
      if (!price.currentPriceText) {
        return null;
      }
      const credits = quotaIndex >= 0 ? row[quotaIndex] : null;
      return asPlan({
        name: 'Token Plan 共享用量包',
        currentPriceText: price.currentPriceText,
        originalPriceText: price.originalPriceText,
        unit: '个/月',
        serviceDetails: normalizeServiceDetails([
          '版本: 团队版',
          credits ? `额度: ${credits}` : null,
          '跨座席共享的弹性用量包',
        ]),
      });
    })
    .filter(Boolean);
}

function parseAliyunTokenPlansFromDocsHtml(html) {
  const tableRows = readAliyunTokenTableRows(html);
  const plans = tableRows.flatMap(
    (rows) =>
      parseAliyunTokenPersonalPlans(rows).length > 0
        ? parseAliyunTokenPersonalPlans(rows)
        : [
            ...parseAliyunTokenRowPlans(rows),
            ...parseAliyunTokenColumnPlans(rows),
            ...parseAliyunTokenSharedPackagePlans(rows),
          ],
  );
  const normalizedPlans = dedupePlans(plans);
  if (normalizedPlans.length === 0) {
    throw new Error('Aliyun Token Plan docs do not expose plan prices');
  }

  return {
    provider: PROVIDER_IDS.ALIYUN_TOKEN,
    sourceUrls: unique([
      'https://www.aliyun.com/benefit/scene/tokenplan',
      'https://common-buy.aliyun.com/token-plan/',
      ALIYUN_TOKEN_PERSONAL_DOCS_URL,
      ALIYUN_TOKEN_TEAM_DOCS_URL,
    ]),
    fetchedAt: new Date().toISOString(),
    plans: normalizedPlans,
  };
}

async function loadAliyunTokenDocsHtml(url, label, waitForText) {
  try {
    return await fetchText(url);
  } catch {
    const { html } = await fetchRenderedPageHtml(url, label, {
      waitForText,
      timeoutMs: 20_000,
      waitForTimeoutMs: 12_000,
    });
    return html;
  }
}

async function parseAliyunTokenPlans() {
  const [personalResult, teamResult] = await Promise.allSettled([
    loadAliyunTokenDocsHtml(ALIYUN_TOKEN_PERSONAL_DOCS_URL, 'Aliyun Token Plan personal docs', /(?:Lite|Pro)\s*套餐/),
    loadAliyunTokenDocsHtml(ALIYUN_TOKEN_TEAM_DOCS_URL, 'Aliyun Token Plan team docs', /标准(?:座|坐)席/),
  ]);
  const htmlParts = [personalResult, teamResult]
    .filter((result) => result.status === 'fulfilled')
    .map((result) => result.value);
  if (htmlParts.length === 0) {
    const reasons = [personalResult, teamResult]
      .map((result) => (result.status === 'rejected' ? result.reason?.message || String(result.reason) : null))
      .filter(Boolean)
      .join('; ');
    throw new Error(`Aliyun Token Plan docs are unavailable: ${reasons}`);
  }

  try {
    return parseAliyunTokenPlansFromDocsHtml(htmlParts.join('\n'));
  } catch (directError) {
    const renderedParts = await Promise.all(
      [
        [ALIYUN_TOKEN_PERSONAL_DOCS_URL, 'Aliyun Token Plan personal docs', /(?:Lite|Pro)\s*套餐/],
        [ALIYUN_TOKEN_TEAM_DOCS_URL, 'Aliyun Token Plan team docs', /标准(?:座|坐)席/],
      ].map(async ([url, label, waitForText]) => {
        const { html } = await fetchRenderedPageHtml(url, label, {
          waitForText,
          timeoutMs: 20_000,
          waitForTimeoutMs: 12_000,
        });
        return html;
      }),
    );
    try {
      return parseAliyunTokenPlansFromDocsHtml(renderedParts.join('\n'));
    } catch (playwrightError) {
      throw new Error(`${directError.message}; Playwright fallback failed: ${playwrightError.message}`);
    }
  }
}

function normalizeVolcCurrentPriceText(rawText) {
  const value = normalizeText(rawText);
  if (!value) {
    return null;
  }
  if (/免费|0\s*成本/i.test(value)) {
    return '免费';
  }
  if (/^[0-9]+(?:\.[0-9]+)?$/.test(value)) {
    return `¥${value}/月`;
  }
  if (/^[0-9]+(?:\.[0-9]+)?\s*\/\s*月$/.test(value)) {
    return `¥${value.replace(/\s+/g, '')}`;
  }
  const normalized = value.replace(/元\s*\/\s*月/g, '/月').replace(/元\/月/g, '/月');
  if (!/[¥￥]/.test(normalized) && /^[0-9]/.test(normalized)) {
    return `¥${normalized}`;
  }
  return normalized;
}

function normalizeVolcOriginalPriceText(rawText) {
  const value = normalizeText(rawText);
  if (!value) {
    return null;
  }
  if (/^[0-9]+(?:\.[0-9]+)?$/.test(value)) {
    return `¥${value}/月`;
  }
  const normalized = value.replace(/元\s*\/\s*月/g, '/月').replace(/元\/月/g, '/月');
  if (!/[¥￥]/.test(normalized) && /^[0-9]/.test(normalized)) {
    return `¥${normalized}`;
  }
  return normalized;
}

function parseVolcServiceDetails(decodedSnippet) {
  const details = [];
  const itemRegex = /title:"([^"]+)"\s*,\s*rightContents:\[\[\{text:"([^"]+)"/g;
  let itemMatch;
  while ((itemMatch = itemRegex.exec(decodedSnippet)) !== null) {
    const title = normalizeText(itemMatch[1]);
    const text = normalizeText(itemMatch[2]);
    if (!title || !text) {
      continue;
    }
    if (/^[^：:]{1,12}[：:]/.test(text)) {
      details.push(text);
    } else {
      details.push(`${title}: ${text}`);
    }
  }
  return normalizeServiceDetails(details);
}

function collectVolcUidlText(value) {
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectVolcUidlText(item));
  }
  if (value && typeof value === 'object') {
    return typeof value.text === 'string' ? [value.text] : [];
  }
  return typeof value === 'string' ? [value] : [];
}

function parseVolcUidlServiceDetails(fastDescArr) {
  const details = (Array.isArray(fastDescArr) ? fastDescArr : []).flatMap((item) => {
    const title = normalizeText(item?.title || '');
    const text = normalizeText(collectVolcUidlText(item?.rightContents).join(' '));
    if (!text) {
      return [];
    }
    if (/^[^：:]{1,12}[：:]/.test(text) || !title) {
      return [text];
    }
    return [`${title}: ${text}`];
  });
  return normalizeServiceDetails(details);
}

function getVolcUidlPlanEntries(uidlText) {
  const payload = JSON.parse(String(uidlText || ''));
  const entriesByConfiguration = new Map();
  const visit = (node) => {
    if (!node || typeof node !== 'object') {
      return;
    }
    const props = node.props || {};
    const planName = normalizeText(props.name || '');
    const configurationCode = /^Lite\s+Plan$/i.test(planName)
      ? VOLCENGINE_PLAN_CONFIGURATIONS.LITE
      : /^Pro\s+Plan$/i.test(planName)
        ? VOLCENGINE_PLAN_CONFIGURATIONS.PRO
        : null;
    const priceConfig = props.priceConfig || {};
    const originalAmount = normalizeText(priceConfig.originalAmount || '');
    if (configurationCode && /\/\s*月\s*$/.test(originalAmount) && !entriesByConfiguration.has(configurationCode)) {
      entriesByConfiguration.set(configurationCode, {
        configurationCode,
        plan: asPlan({
          name: configurationCode === VOLCENGINE_PLAN_CONFIGURATIONS.LITE
            ? 'Coding Plan Lite 月套餐'
            : 'Coding Plan Pro 月套餐',
          currentPriceText: normalizeVolcCurrentPriceText(priceConfig.discountAmount),
          originalPriceText: normalizeVolcOriginalPriceText(priceConfig.originalAmount),
          unit: '月',
          notes: null,
          serviceDetails: parseVolcUidlServiceDetails(props.fastDescArr),
        }),
      });
    }
    for (const child of Array.isArray(node.children) ? node.children : []) {
      visit(child);
    }
  };

  visit(payload?.nodeUIDL);
  return [VOLCENGINE_PLAN_CONFIGURATIONS.LITE, VOLCENGINE_PLAN_CONFIGURATIONS.PRO]
    .map((configurationCode) => entriesByConfiguration.get(configurationCode))
    .filter(Boolean);
}

function parseVolcPlansFromUidlJson(uidlText) {
  return getVolcUidlPlanEntries(uidlText).map(({ plan }) => plan);
}

function buildVolcMonthlyPriceQuery(configurationCode) {
  return {
    ConfigItems: [
      {
        Product: 'ark_bd',
        ConfigurationCode: configurationCode,
        ChargeItems: [
          {
            ChargeItemCode: `${configurationCode}_cn-beijing`,
            AttrValue: '1',
          },
        ],
        Quantity: 1,
        Period: 'monthly',
        Times: 1,
        OrderType: 1,
      },
    ],
  };
}

async function fetchVolcMonthlyPrice(configurationCode) {
  const payload = await fetchJson(VOLCENGINE_PRICE_API_URL, {
    method: 'POST',
    headers: {
      ...COMMON_HEADERS,
      accept: 'application/json',
      'content-type': 'application/json',
      origin: 'https://www.volcengine.com',
      referer: VOLCENGINE_CODING_PLAN_URL,
      'x-use-bff-version': '1',
    },
    body: JSON.stringify(buildVolcMonthlyPriceQuery(configurationCode)),
  });
  const result = payload?.Result;
  const currentPriceText = normalizeVolcCurrentPriceText(result?.TotalDiscountAmount);
  const originalPriceText = normalizeVolcOriginalPriceText(result?.TotalOriginalAmount);
  if (!currentPriceText || !originalPriceText) {
    throw new Error(`Unable to read Volcengine monthly price for ${configurationCode}`);
  }
  return { currentPriceText, originalPriceText };
}

async function parseVolcPlansFromUidlBundle(uidlText) {
  const entries = getVolcUidlPlanEntries(uidlText);
  const prices = await Promise.all(entries.map(({ configurationCode }) => fetchVolcMonthlyPrice(configurationCode)));
  return entries.map(({ plan }, index) => {
    const price = prices[index];
    return asPlan({
      name: plan.name,
      currentPriceText: price.currentPriceText,
      originalPriceText: price.originalPriceText,
      unit: plan.unit,
      notes: plan.notes,
      serviceDetails: plan.serviceDetails,
    });
  });
}

function parseVolcPlanFromBundle(bundleText, configurationCode) {
  const marker = `configurationCode:"${configurationCode}"`;
  const isLite = configurationCode.includes('Lite');
  const candidates = [];
  let index = bundleText.indexOf(marker);
  while (index >= 0) {
    const snippet = bundleText.slice(Math.max(0, index - 2600), index + 6200);
    const decoded = decodeUnicodeLiteral(snippet);
    const currentPriceText = normalizeVolcCurrentPriceText(decoded.match(/discountAmount:"([^"]+)"/)?.[1] || null);
    const originalPriceText = normalizeVolcOriginalPriceText(decoded.match(/originalAmount:"([^"]+)"/)?.[1] || null);
    const serviceDetails = parseVolcServiceDetails(decoded);
    const detailText = (serviceDetails || []).join(' ');

    const plan = asPlan({
      name: isLite ? 'Coding Plan Lite 月套餐' : 'Coding Plan Pro 月套餐',
      currentPriceText,
      originalPriceText,
      unit: '月',
      notes: null,
      serviceDetails,
    });
    const score =
      (plan.currentPriceText ? 4 : 0) +
      (plan.originalPriceText ? 3 : 0) +
      ((plan.serviceDetails || []).length >= 3 ? 3 : (plan.serviceDetails || []).length) +
      (/续费/.test(plan.originalPriceText || '') ? 2 : 0) +
      (isLite && /能力[:：].*Doubao.*GLM.*DeepSeek.*Kimi/i.test(detailText) ? 2 : 0) +
      (!isLite && /能力[:：].*Lite.*适配[:：].*高阶.*(升级[:：]|用量)/i.test(detailText) ? 2 : 0) +
      (!isLite && /Claude Max/i.test(detailText) ? 1 : 0);
    if (score > 0) {
      candidates.push({ index, score, plan });
    }

    index = bundleText.indexOf(marker, index + marker.length);
  }

  if (candidates.length === 0) {
    return null;
  }
  candidates.sort((left, right) => right.score - left.score || right.index - left.index);
  return candidates[0].plan;
}

function volcBundleId(url) {
  const match = String(url).match(/fes2_app_(\d+)\//);
  return match ? Number(match[1]) : 0;
}

function volcBundleVersion(url) {
  const match = String(url).match(/\/(\d+\.\d+\.\d+\.\d+)\/index\.js/);
  if (!match) {
    return 0;
  }
  const parts = match[1].split('.').map((value) => Number(value));
  return parts.reduce((total, value) => total * 1_000 + (Number.isFinite(value) ? value : 0), 0);
}

function extractVolcBundleCandidatesFromHtml(html, pageUrl) {
  const scriptMatch = html.match(/window\.gfdatav1\s*=\s*(\{[\s\S]*?\})\s*<\/script>/i);
  const urls = [];
  if (scriptMatch) {
    try {
      const payload = JSON.parse(scriptMatch[1]);
      const modules = Array.isArray(payload?.garrModules?.data) ? payload.garrModules.data : [];
      for (const item of modules) {
        const name = normalizeText(item?.name || '');
        const modulePath = normalizeText(item?.path || '');
        if (!/activity\/codingplan/i.test(`${name} ${modulePath}`)) {
          continue;
        }
        for (const sourceUrl of [item?.source_url, item?.source_url_backup]) {
          const normalizedSourceUrl = normalizeText(sourceUrl || '');
          if (!normalizedSourceUrl) {
            continue;
          }
          const normalized = normalizedSourceUrl.startsWith('//')
            ? `https:${normalizedSourceUrl}`
            : absoluteUrl(normalizedSourceUrl, pageUrl);
          urls.push(normalized);
        }
      }
    } catch {
      // Keep fallback extraction below.
    }
  }

  if (urls.length === 0) {
    const fallbackMatches = html.match(/https?:\/\/[^"'\s]+fes2_app_[0-9]+\/[0-9.]+\/bundles\/js\/main\.js/gi) || [];
    urls.push(...fallbackMatches);
  }

  return unique(
    urls
      .map((url) => url.replace('/bundles/js/main.js', '/index.js'))
      .filter((url) => /(?:\/index\.js|\.json)(?:[?#].*)?$/i.test(url)),
  ).sort(
    (left, right) => {
      const leftIsUidl = /\.json(?:[?#].*)?$/i.test(left);
      const rightIsUidl = /\.json(?:[?#].*)?$/i.test(right);
      return (
        Number(rightIsUidl) - Number(leftIsUidl) ||
        volcBundleVersion(right) - volcBundleVersion(left) ||
        volcBundleId(right) - volcBundleId(left)
      );
    },
  );
}

async function parseVolcengineCodingPlans() {
  const pageUrl = VOLCENGINE_CODING_PLAN_URL;
  const html = await fetchText(pageUrl);
  const candidates = extractVolcBundleCandidatesFromHtml(html, pageUrl);
  if (candidates.length === 0) {
    throw new Error('Unable to locate Volcengine coding plan bundle');
  }

  const fallbackIndexUrl =
    'https://lf6-cdn2-tos.bytegoofy.com/gftar/toutiao/fe_arch/fes2_app_1761224550685339/1.0.0.156/index.js';

  let selectedSourceUrl = null;
  let selectedPlans = [];
  for (const candidate of unique([...candidates.slice(0, 2), fallbackIndexUrl])) {
    let sourceText;
    try {
      sourceText = await fetchText(candidate);
    } catch {
      continue;
    }
    const plans = /\.json(?:[?#].*)?$/i.test(candidate)
      ? await parseVolcPlansFromUidlBundle(sourceText)
      : [
          parseVolcPlanFromBundle(sourceText, VOLCENGINE_PLAN_CONFIGURATIONS.LITE),
          parseVolcPlanFromBundle(sourceText, VOLCENGINE_PLAN_CONFIGURATIONS.PRO),
        ].filter(Boolean);
    if (plans.length < 2) {
      continue;
    }
    selectedSourceUrl = candidate;
    selectedPlans = plans;
    if (
      plans.every((plan) => plan.currentPriceText && plan.originalPriceText && (plan.serviceDetails || []).length >= 3)
    ) {
      break;
    }
  }

  if (selectedPlans.length === 0) {
    throw new Error('Unable to parse Volcengine coding plan bundle');
  }

  return {
    provider: PROVIDER_IDS.VOLCENGINE,
    sourceUrls: unique([pageUrl, selectedSourceUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(selectedPlans),
  };
}

async function runPricingTasks(tasks, concurrency = TASK_CONCURRENCY) {
  const results = new Array(tasks.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (nextIndex < tasks.length) {
      const index = nextIndex++;
      // Start the timeout only when a worker takes the task, not while queued.
      [results[index]] = await Promise.allSettled([runTaskWithTimeout(tasks[index].fn)]);
    }
  }));
  return results;
}

async function runTaskWithTimeout(task, timeoutMs = TASK_TIMEOUT_MS) {
  const browsers = new Set();
  const controller = new AbortController();
  let timeoutHandle;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      controller.abort();
      reject(new Error(`Task timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      REQUEST_CONTEXT.run(
        {
          timeoutMs: REQUEST_TIMEOUT_MS,
          signal: controller.signal,
          browsers,
        },
        () => task(),
      ),
      timeoutPromise,
    ]);
  } finally {
    clearTimeout(timeoutHandle);
    await Promise.all([...browsers].map((browser) => browser.close()));
  }
}

async function parseTencentTokenPlans() {
  const pageUrl = 'https://cloud.tencent.com/document/product/1772/129449';
  const actUrl = 'https://cloud.tencent.com/act/pro/tokenplan';

  // Tencent Token Plan pricing from official documentation
  // Source: https://cloud.tencent.com/document/product/1772/129449
  const plans = [
    asPlan({
      name: 'Token Plan Lite',
      currentPriceText: '¥39/月',
      currentPrice: 39,
      unit: '月',
      notes: null,
      serviceDetails: [
        '用量限制: 每订阅月 3,500 万 Tokens',
        '新手尝鲜，入门首选。适合首次体验龙虾能力',
        '支持模型: Tencent HY 2.0 Instruct、Tencent HY 2.0 Think、Kimi-K2.5、MiniMax-M2.5、GLM-5、Hunyuan-T1、Hunyuan-TurboS',
        '适配工具: OpenClaw、Claude Code、OpenCode、Cline、Cursor、Roo Code、Kilo Code、Codex CLI',
      ],
    }),
    asPlan({
      name: 'Token Plan Standard',
      currentPriceText: '¥99/月',
      currentPrice: 99,
      unit: '月',
      notes: null,
      serviceDetails: [
        '用量限制: 每订阅月 1 亿 Tokens',
        '日常使用，高性价比。适合日常用龙虾办公和轻量开发',
        '支持模型: Tencent HY 2.0 Instruct、Tencent HY 2.0 Think、Kimi-K2.5、MiniMax-M2.5、GLM-5、Hunyuan-T1、Hunyuan-TurboS',
        '适配工具: OpenClaw、Claude Code、OpenCode、Cline、Cursor、Roo Code、Kilo Code、Codex CLI',
      ],
    }),
    asPlan({
      name: 'Token Plan Pro',
      currentPriceText: '¥299/月',
      currentPrice: 299,
      unit: '月',
      notes: null,
      serviceDetails: [
        '用量限制: 每订阅月 3.2 亿 Tokens',
        '高频 AI 开发，Token 配额提升至 3 倍',
        '支持模型: Tencent HY 2.0 Instruct、Tencent HY 2.0 Think、Kimi-K2.5、MiniMax-M2.5、GLM-5、Hunyuan-T1、Hunyuan-TurboS',
        '适配工具: OpenClaw、Claude Code、OpenCode、Cline、Cursor、Roo Code、Kilo Code、Codex CLI',
      ],
    }),
    asPlan({
      name: 'Token Plan Max',
      currentPriceText: '¥599/月',
      currentPrice: 599,
      unit: '月',
      notes: null,
      serviceDetails: [
        '用量限制: 每订阅月 6.5 亿 Tokens',
        '更多额度加持，重度 AI 开发首选',
        '支持模型: Tencent HY 2.0 Instruct、Tencent HY 2.0 Think、Kimi-K2.5、MiniMax-M2.5、GLM-5、Hunyuan-T1、Hunyuan-TurboS',
        '适配工具: OpenClaw、Claude Code、OpenCode、Cline、Cursor、Roo Code、Kilo Code、Codex CLI',
      ],
    }),
  ];

  return {
    provider: PROVIDER_IDS.TENCENT_TOKEN,
    sourceUrls: unique([pageUrl, actUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseHuaweiTokenPlans() {
  const pageUrl = 'https://www.huaweicloud.com/agentorchard/tokenplan.html';
  const consoleUrl =
    'https://console.huaweicloud.com/modelarts/?region=cn-southwest-2#/model-studio/resourcePlanManagement';

  // Huawei Cloud 智果园 (AgentOrchard / ModelArts) Token Plan pricing from official documentation
  // Source: https://www.huaweicloud.com/agentorchard/tokenplan.html
  // Page renders client-side via JS obfuscation; data hardcoded from official published table.
  const sharedModels = '支持模型: GLM 全系、Kimi 全系、DeepSeek 全系';
  const sharedTools = '适配工具: OpenClaw、Claude Code、Cline、Cursor';
  const sharedRestrictions = '购买限制: 个人版，限购 1 套，不支持退订';

  const plans = [
    asPlan({
      name: 'Token Plan Lite',
      currentPriceText: '¥59/月',
      currentPrice: 59,
      unit: '月',
      notes: '新手尝鲜，入门首选',
      serviceDetails: ['用量限制: 每订阅月 5,000 万 Tokens', sharedModels, sharedTools, sharedRestrictions],
    }),
    asPlan({
      name: 'Token Plan Standard',
      currentPriceText: '¥149/月',
      currentPrice: 149,
      unit: '月',
      notes: '日常使用，高性价比（官方标注"最受欢迎"）',
      serviceDetails: ['用量限制: 每订阅月 1.3 亿 Tokens', sharedModels, sharedTools, sharedRestrictions],
    }),
    asPlan({
      name: 'Token Plan Pro',
      currentPriceText: '¥399/月',
      currentPrice: 399,
      unit: '月',
      notes: '高频 AI 开发，Token 配额大幅提升',
      serviceDetails: ['用量限制: 每订阅月 3.8 亿 Tokens', sharedModels, sharedTools, sharedRestrictions],
    }),
    asPlan({
      name: 'Token Plan Max',
      currentPriceText: '¥799/月',
      currentPrice: 799,
      unit: '月',
      notes: '更多额度加持，重度 AI 开发首选',
      serviceDetails: ['用量限制: 每订阅月 8.8 亿 Tokens', sharedModels, sharedTools, sharedRestrictions],
    }),
  ];

  return {
    provider: PROVIDER_IDS.HUAWEI_TOKEN,
    sourceUrls: unique([pageUrl, consoleUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseXiaomiMimoTokenPlans() {
  const pageUrl = 'https://mimo.xiaomi.com';
  const newsUrl = 'https://www.ithome.com/0/935/666.htm';

  // MiMo Token Plan pricing from official announcement
  // Source: IT之家 2026-04-03 report and official announcement
  const plans = [
    asPlan({
      name: 'MiMo Token Plan Lite',
      currentPriceText: '¥39/月',
      currentPrice: 39,
      unit: '月',
      notes: '首次购买享 88 折优惠',
      serviceDetails: [
        'Credits: 0.6 亿（60M）Credits/月',
        '可执行约 120 个中等~复杂任务',
        '适合刚接触 AI 开发的探索者',
        '支持模型: MiMo-V2-Omni（1x）、MiMo-V2-Pro（2x/4x）、MiMo-V2-TTS（0x 限时免费）',
        '无 5 小时 token 使用限额，支持集中消耗',
      ],
    }),
    asPlan({
      name: 'MiMo Token Plan Standard',
      currentPriceText: '¥99/月',
      currentPrice: 99,
      unit: '月',
      notes: '首次购买享 88 折优惠',
      serviceDetails: [
        'Credits: 2 亿（200M）Credits/月',
        '可执行约 400 个中等~复杂任务',
        '为日常依赖 AI 提效的办公与开发者用户打造的主力方案',
        '支持模型: MiMo-V2-Omni（1x）、MiMo-V2-Pro（2x/4x）、MiMo-V2-TTS（0x 限时免费）',
        '无 5 小时 token 使用限额，支持集中消耗',
      ],
    }),
    asPlan({
      name: 'MiMo Token Plan Pro',
      currentPriceText: '¥329/月',
      currentPrice: 329,
      unit: '月',
      notes: '首次购买享 88 折优惠',
      serviceDetails: [
        'Credits: 7 亿（700M）Credits/月',
        '可执行约 1,400 个中等~复杂任务',
        '面向将 AI 深度嵌入工作流的专业用户',
        '支持模型: MiMo-V2-Omni（1x）、MiMo-V2-Pro（2x/4x）、MiMo-V2-TTS（0x 限时免费）',
        '无 5 小时 token 使用限额，支持集中消耗',
      ],
    }),
    asPlan({
      name: 'MiMo Token Plan Max',
      currentPriceText: '¥659/月',
      currentPrice: 659,
      unit: '月',
      notes: '首次购买享 88 折优惠',
      serviceDetails: [
        'Credits: 16 亿（1600M）Credits/月',
        '可执行约 3,200 个中等~复杂任务',
        '为全天候高强度使用的开发者准备，近乎无限制的使用体验',
        '支持模型: MiMo-V2-Omni（1x）、MiMo-V2-Pro（2x/4x）、MiMo-V2-TTS（0x 限时免费）',
        '无 5 小时 token 使用限额，支持集中消耗',
      ],
    }),
  ];

  return {
    provider: PROVIDER_IDS.XIAOMI,
    sourceUrls: unique([pageUrl, newsUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseOpenCodePlans() {
  const goPageUrl = 'https://opencode.ai/go';
  const goDocsUrl = 'https://opencode.ai/docs/go/';
  const mainPageUrl = 'https://opencode.ai';

  // OpenCode Go 与 Go Plus 价格来自官网, 用量规则来自 Go 文档.
  // 月度额度为按模型划分的美元额度上限, 5 小时额度为月额度的 20%, 每周为 50%.
  const plans = [
    asPlan({
      name: 'OpenCode Go',
      currentPriceText: '$10/月',
      currentPrice: 10,
      unit: '月',
      notes: '模型低成本接入',
      serviceDetails: [
        '支持模型: GLM-5.3、Kimi K3、DeepSeek V4、MiMo-V2.6、MiniMax M3、Qwen3.8、GPT 6 Luna 等（以官网列表为准）',
        '月度额度: $15~$60（按模型不同）',
        '每 5 小时请求数: 110~45,300（按模型不同，估算值）',
        '随时取消',
        '适配任何 AI 编程工具',
      ],
    }),
    asPlan({
      name: 'OpenCode Go Plus',
      currentPriceText: '$40/月',
      currentPrice: 40,
      unit: '月',
      notes: '更高用量上限',
      serviceDetails: [
        '包含 Go 全部模型与权益',
        '月度额度: $60~$240（按模型不同）',
        '每 5 小时请求数: 440~90,600（按模型不同，估算值）',
        '随时取消',
        '适配任何 AI 编程工具',
      ],
    }),
  ];

  return {
    provider: PROVIDER_IDS.OPENCODE,
    sourceUrls: unique([goPageUrl, goDocsUrl, mainPageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseChatGPTCodexPlans() {
  const pricingUrl = 'https://chatgpt.com/pricing/';
  const codexPlanUrl = 'https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan';
  const plans = [
    asPlan({
      name: 'ChatGPT Free（Codex）',
      currentPriceText: '$0/月',
      currentPrice: 0,
      unit: '月',
      notes: 'Codex 基础使用额度，额度有限',
      serviceDetails: ['Codex 可在 Free 计划中使用', '使用额度因套餐而异'],
    }),
    asPlan({
      name: 'ChatGPT Plus（Codex）',
      currentPriceText: '$20/月',
      currentPrice: 20,
      unit: '月',
      notes: '个人月付套餐',
      serviceDetails: ['包含 Codex，较 Free 提供更多使用额度', 'Codex 客户端可使用 ChatGPT 账号登录'],
    }),
    asPlan({
      name: 'ChatGPT Pro（Codex）',
      currentPriceText: '$100/月',
      currentPrice: 100,
      unit: '月',
      notes: '高用量个人套餐',
      serviceDetails: ['包含 Codex Cloud（按账号资格与开放范围提供）', 'Codex 使用额度高于 Plus'],
    }),
  ];

  return {
    provider: PROVIDER_IDS.CHATGPT_CODEX,
    sourceUrls: unique([pricingUrl, codexPlanUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseClaudeCodePlans() {
  const pageUrl = 'https://claude.com/pricing';
  const plans = [
    asPlan({
      name: 'Claude Pro（Claude Code）',
      currentPriceText: '$20/月',
      currentPrice: 20,
      unit: '月',
      notes: '年付 $200/年（折合 $17/月）',
      serviceDetails: ['包含 Claude Code', '包含 Claude Pro 用量与功能'],
    }),
    asPlan({
      name: 'Claude Max（Claude Code）',
      currentPriceText: '$100/月',
      currentPrice: 100,
      unit: '月',
      notes: 'Pro 的 5 倍用量',
      serviceDetails: ['包含 Claude Code', '每月 $100 Claude Platform API 额度'],
    }),
    asPlan({
      name: 'Claude Ultra（Claude Code）',
      currentPriceText: '$200/月',
      currentPrice: 200,
      unit: '月',
      notes: 'Pro 的 10 倍周用量；已验证账号无 5 小时上限',
      serviceDetails: ['包含 Claude Code', '每月 $200 Claude Platform API 额度'],
    }),
  ];

  return {
    provider: PROVIDER_IDS.CLAUDE_CODE,
    sourceUrls: unique([pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseGoogleAIPlans() {
  const pageUrl = 'https://one.google.com/intl/en_us/about/google-ai-plans/';
  const plans = [
    asPlan({
      name: 'Google AI Plus（Gemini）',
      currentPriceText: '$4.99/月',
      currentPrice: 4.99,
      unit: '月',
      notes: '美国官网价格',
      serviceDetails: ['Gemini 4 Hydrogen', '提高 Gemini 使用额度', '400 GB 云存储'],
    }),
    asPlan({
      name: 'Google AI Pro（Gemini）',
      currentPriceText: '$19.99/月',
      currentPrice: 19.99,
      unit: '月',
      notes: '美国官网价格',
      serviceDetails: ['Gemini 4 Neon', 'Gemini in Google Antigravity 提高速率额度', '5 TB 云存储'],
    }),
    asPlan({
      name: 'Google AI Ultra（Gemini）',
      currentPriceText: '$99.99 起/月',
      currentPrice: 99.99,
      unit: '月',
      notes: '美国官网起价',
      serviceDetails: ['Gemini 4 Carbon，面向编码和复杂工作', 'Gemini 使用额度为 Pro 的 5 倍', 'Google Antigravity 更高速率额度'],
    }),
  ];

  return {
    provider: PROVIDER_IDS.GOOGLE_AI,
    sourceUrls: unique([pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseGrokPlans() {
  const pricingUrl = 'https://docs.grok.com/x-subscription/pricing';
  const usageUrl = 'https://docs.grok.com/x-subscription/usage-limits';
  const pageUrl = 'https://grok.com/';
  const { text } = await fetchRenderedPageText(pricingUrl, 'Grok subscription pricing parser', {
    waitForText: /Ultra\s+\$200\/mo\s+\$2000\/yr/,
  });
  const pricingStart = text.indexOf('The X Subscription prices');
  const teamsStart = text.indexOf('The X Subscription for Teams', pricingStart);
  const pricingTable = text.slice(pricingStart, teamsStart >= 0 ? teamsStart : pricingStart + 2000);
  const tierDefinitions = [
    { tier: 'Free', includedUsage: '有限' },
    { tier: 'Plus', includedUsage: 'Base' },
    { tier: 'Premium', includedUsage: '4x' },
    { tier: 'Super', includedUsage: '15x' },
    { tier: 'Ultra', includedUsage: '50x' },
  ];
  const plans = [];
  for (const definition of tierDefinitions) {
    const match = pricingTable.match(
      new RegExp(
        `\\b${definition.tier}\\s+\\$([0-9,]+)(?:\\/mo)?\\s+\\$([0-9,]+)(?:\\/yr)?(?:\\s+\\(\\$([0-9,]+)\\/mo\\))?\\s+(Limited|Base|[0-9]+x)`,
        'i',
      ),
    );
    if (!match) {
      throw new Error(`Unable to find Grok ${definition.tier} subscription prices`);
    }

    const monthlyPrice = Number(match[1].replace(/,/g, ''));
    const annualPrice = Number(match[2].replace(/,/g, ''));
    const annualMonthlyPrice = match[3] ? Number(match[3].replace(/,/g, '')) : null;
    const includesGrokBot = ['Premium', 'Super', 'Ultra'].includes(definition.tier);
    const serviceDetails = [
      `套餐内共享周用量: ${definition.includedUsage}`,
      '包含 Grok 与 Grok Build 的合资格第一方用量',
      'Grok Build 第三方模型按 Additional Usage 另行计费',
    ];
    if (definition.tier !== 'Free') {
      serviceDetails.push('连接 X 账号后可使用对应的 X Premium 权益');
    }
    if (includesGrokBot) {
      serviceDetails.push('包含 Grok Bot，消耗同一共享周用量');
    } else if (definition.tier === 'Plus') {
      serviceDetails.push('不包含 Grok Bot');
    }

    plans.push(
      asPlan({
        name: `The X Subscription ${definition.tier}`,
        currentPriceText: `$${formatAmount(monthlyPrice)}/月`,
        currentPrice: monthlyPrice,
        unit: '月',
        notes:
          annualMonthlyPrice === null
            ? '包含有限的 Grok 使用额度'
            : `年付 $${formatAmount(annualPrice)}/年（折合 $${formatAmount(annualMonthlyPrice)}/月）`,
        serviceDetails,
      }),
    );
  }

  const teamSection = teamsStart >= 0 ? text.slice(teamsStart) : '';
  const teamMatch = teamSection.match(
    /Team plans are available on Premium at \$([0-9,]+) per seat, Super at \$([0-9,]+) per seat, and Ultra at \$([0-9,]+) per seat/i,
  );
  if (teamMatch) {
    for (const [index, tier] of ['Premium', 'Super', 'Ultra'].entries()) {
      const price = Number(teamMatch[index + 1].replace(/,/g, ''));
      plans.push(
        asPlan({
          name: `The X Subscription ${tier} 团队席位`,
          currentPriceText: `$${formatAmount(price)}/月/席位`,
          currentPrice: price,
          unit: '月/用户',
          notes: '团队套餐按席位计费',
          serviceDetails: [
            '每个席位拥有与对应个人档相同的周用量',
            '支持集中计费、管理与用量分析',
            '可在同一团队中混配不同档位',
          ],
        }),
      );
    }
  }

  return {
    provider: PROVIDER_IDS.XAI_GROK,
    sourceUrls: unique([pricingUrl, usageUrl, pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseDevinPlans() {
  const pageUrl = 'https://devin.ai/pricing';
  const plans = [
    asPlan({
      name: 'Devin Free',
      currentPriceText: '$0/月',
      currentPrice: 0,
      unit: '月',
      notes: '轻量免费额度',
      serviceDetails: ['提供基础 Devin 编码 Agent 使用额度'],
    }),
    asPlan({
      name: 'Devin Pro',
      currentPriceText: '$20/月',
      currentPrice: 20,
      unit: '月',
      notes: '个人套餐',
      serviceDetails: ['用量额度按日和周自动刷新', '额度用尽后可按 API 价格继续使用'],
    }),
    asPlan({
      name: 'Devin Max',
      currentPriceText: '$200/月',
      currentPrice: 200,
      unit: '月',
      notes: '高用量个人套餐',
      serviceDetails: ['包含 Pro 权益并提供更高用量额度', '额度用尽后可按 API 价格继续使用'],
    }),
    asPlan({
      name: 'Devin Teams',
      currentPriceText: '$80/月',
      currentPrice: 80,
      unit: '月',
      notes: '团队共享额度，最多 100 人',
      serviceDetails: ['共享按量额度', '支持 Devin Bots、协作会话、SSO、集中计费与成本控制'],
    }),
  ];

  return {
    provider: PROVIDER_IDS.DEVIN,
    sourceUrls: unique([pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseGithubCopilotPlans() {
  const pageUrl = 'https://github.com/features/copilot/plans';

  // GitHub Copilot plan prices and included credits are read from the official page.
  const plans = [
    asPlan({
      name: 'GitHub Copilot Free',
      currentPriceText: '$0/月',
      currentPrice: 0,
      unit: '月',
      notes: '个人免费计划',
      serviceDetails: [
        '2,000 completions/月',
        '有限的聊天与 Agent 使用额度',
        '支持 Copilot CLI 和 Agent mode',
        '无需信用卡',
      ],
    }),
    asPlan({
      name: 'GitHub Copilot Pro',
      currentPriceText: '$10/月',
      currentPrice: 10,
      unit: '月',
      notes: '个人套餐',
      serviceDetails: [
        '代码补全与 next edit suggestions',
        'Copilot Cloud Agent 与 Code Review',
        '可使用 Claude Code 和 OpenAI Codex 等第三方 Agent',
        '每月总计 $15 GitHub AI credits',
      ],
    }),
    asPlan({
      name: 'GitHub Copilot Pro+',
      currentPriceText: '$39/月',
      currentPrice: 39,
      unit: '月',
      notes: '个人高级套餐',
      serviceDetails: [
        '可使用高级模型，含 Claude Opus',
        '每月总计 $70 GitHub AI credits',
        '比 Pro 多 4 倍以上套餐内用量',
        '包含 Copilot Fusion Standard、High 和 Max',
        '包含 Pro 全部权益',
      ],
    }),
    asPlan({
      name: 'GitHub Copilot Max',
      currentPriceText: '$100/月',
      currentPrice: 100,
      unit: '月',
      notes: '持续高用量 Agent 工作流',
      serviceDetails: [
        '每月总计 $200 GitHub AI credits',
        '比 Pro+ 多 2.9 倍以上的套餐内用量',
        '新模型和功能优先使用',
        '包含 Pro+ 全部权益',
      ],
    }),
    asPlan({
      name: 'GitHub Copilot Business',
      currentPriceText: '$19/月/用户',
      currentPrice: 19,
      unit: '月/用户',
      notes: '团队套餐',
      serviceDetails: [
        '代码补全与 next edit suggestions',
        'Cloud Agent、Code Review 和第三方 Agent',
        '每位用户每月 1,900 GitHub AI credits',
        '共享额度、访问控制、预算控制与治理',
        'IP 赔偿与数据隐私',
      ],
    }),
    asPlan({
      name: 'GitHub Copilot Enterprise',
      currentPriceText: '$39/月/用户',
      currentPrice: 39,
      unit: '月/用户',
      notes: '企业套餐',
      serviceDetails: [
        '每位用户每月共 3,900 GitHub AI credits',
        '新模型和功能优先使用',
        '包含 Business 全部权益',
      ],
    }),
  ];

  return {
    provider: PROVIDER_IDS.GITHUB_COPILOT,
    sourceUrls: unique([pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

function buildMonthlyEquivalentPlan({ name, monthlyPrice, currency = '¥', originalText, notes, serviceDetails }) {
  return asPlan({
    name,
    currentPriceText: `${currency}${formatAmount(monthlyPrice)}/月`,
    currentPrice: monthlyPrice,
    unit: '月',
    notes: normalizeServiceDetails([originalText, notes]).join('；'),
    serviceDetails,
  });
}

function extractPlanSegment(text, startLabel, nextLabels) {
  const value = normalizeText(text);
  const start = value.indexOf(startLabel);
  if (start < 0) {
    return '';
  }
  let end = value.length;
  for (const label of nextLabels || []) {
    const index = value.indexOf(label, start + startLabel.length);
    if (index >= 0 && index < end) {
      end = index;
    }
  }
  return value.slice(start, end).trim();
}

async function parseMthreadsCodingPlans() {
  const pageUrl = 'https://code.mthreads.com/';
  const docsUrl = 'https://docs.mthreads.com/kuaecloud/kuaecloud-doc-online/coding_plan/';
  const { text } = await fetchRenderedPageText(pageUrl, 'MThreads Coding Plan parser', {
    waitForText: /摩尔线程\s*AI\s*Coding\s*Plan|Lite\s*Plan/,
  });
  if (!/摩尔线程\s*AI\s*Coding\s*Plan/i.test(text) || !/Lite\s*Plan/i.test(text)) {
    throw new Error('Unable to locate MThreads coding plan pricing text');
  }

  const plans = [
    asPlan({
      name: 'Free Trial',
      currentPriceText: '¥0/月',
      currentPrice: 0,
      unit: '月',
      notes: '限时 30 天免费体验；每日限量 100 名开发者',
      serviceDetails: [
        '与 Lite Plan 套餐用量相当',
        '面向轻量工作负载的开发者',
        '支持最新 GLM 4.7 开源模型',
        '适用于 Claude Code、Cursor、OpenCode、Cline、Kilo Code、Roo Code 等工具',
        '领取成功之日起 30 天内有效',
      ],
    }),
    buildMonthlyEquivalentPlan({
      name: 'Lite Plan',
      monthlyPrice: 40,
      originalText: '原始售价 ¥120/季度，按月折算展示',
      serviceDetails: [
        'Claude Pro 套餐的 3 倍用量',
        '面向中量工作负载的开发者',
        '支持最新 GLM 4.7 开源模型',
        '订阅期间享受最新版本模型更新服务',
      ],
    }),
    buildMonthlyEquivalentPlan({
      name: 'Pro Plan',
      monthlyPrice: 200,
      originalText: '原始售价 ¥600/季度，按月折算展示',
      serviceDetails: [
        'Lite Plan 的 5 倍用量',
        '面向复杂工作负载的开发者',
        '享受 Lite Plan 的完整权益',
        '生成速度高于 Lite Plan',
      ],
    }),
    buildMonthlyEquivalentPlan({
      name: 'Max Plan',
      monthlyPrice: 400,
      originalText: '原始售价 ¥1200/季度，按月折算展示',
      serviceDetails: [
        'Pro Plan 的 4 倍用量',
        '面向海量工作负载的开发者',
        '享受 Pro Plan 的完整权益',
        '优先保障用量高峰',
        '抢先体验新功能',
      ],
    }),
  ];

  return {
    provider: PROVIDER_IDS.MTHREADS,
    sourceUrls: unique([pageUrl, docsUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

function parseStepfunPlansFromRenderedText(pageText) {
  const text = normalizeText(pageText);
  if (!/Step\s*Plan/i.test(text) || !/(?:Flash\s+)?Mini/i.test(text)) {
    return [];
  }

  const tierSpecs = [
    ['Mini', ['Plus', '统一 Credit', '开发者评价']],
    ['Plus', ['Pro', '统一 Credit', '开发者评价']],
    ['Pro', ['Max', '统一 Credit', '开发者评价']],
    ['Max', ['统一 Credit', '开发者评价', '如需企业']],
  ];
  const plans = [];
  for (const [tier, nextLabels] of tierSpecs) {
    const segment = extractPlanSegment(text, tier, nextLabels);
    if (!segment) {
      continue;
    }
    const dualPriceMatch = segment.match(/¥\s*([0-9]+(?:\.[0-9]+)?)\s*¥\s*([0-9]+(?:\.[0-9]+)?)/);
    const singlePriceMatch = segment.match(/¥\s*([0-9]+(?:\.[0-9]+)?)/);
    if (!dualPriceMatch && !singlePriceMatch) {
      continue;
    }
    const currentPrice = Number(dualPriceMatch ? dualPriceMatch[1] : singlePriceMatch[1]);
    const originalPrice = dualPriceMatch ? Number(dualPriceMatch[2]) : null;
    const promptMatch = segment.match(/每\s*5\s*小时\s*([0-9,]+)\s*次\s*Prompt/i);
    const callMatch = segment.match(/[（(]\s*[～~]?\s*([0-9,]+)\s*次模型调用\s*[）)]/);
    const creditsMatch = segment.match(/([0-9][0-9,]*M)\s*Credits\s*月使用量/i);
    const notes = [
      /已售罄/.test(segment) ? '当前页面显示已售罄' : null,
      /新用户\s*15\s*天内免费体验/.test(segment) ? '新用户 15 天内免费体验' : null,
      /首三月专享/.test(segment) ? '首三月专享' : null,
      !/已售罄|免费体验|首三月/.test(segment) && dualPriceMatch ? '限时优惠' : null,
    ]
      .filter(Boolean)
      .join('；');

    plans.push(
      asPlan({
        name: tier,
        currentPriceText: `¥${formatAmount(currentPrice)}/月`,
        currentPrice,
        originalPriceText: Number.isFinite(originalPrice) ? `¥${formatAmount(originalPrice)}/月` : null,
        originalPrice: Number.isFinite(originalPrice) ? originalPrice : null,
        unit: '月',
        notes: notes || null,
        serviceDetails: [
          '支持所有旗舰模型',
          '支持智能路由',
          creditsMatch ? `月使用量: ${creditsMatch[1]} Credits` : null,
          promptMatch ? `每 5 小时 ${promptMatch[1]} 次 Prompt` : null,
          callMatch ? `约 ${callMatch[1]} 次模型调用` : null,
          '覆盖多款 MCP 工具',
          /2\s*倍\s*OpenAI\s*Go/.test(segment) ? '2 倍 OpenAI Go 套餐用量' : null,
          /优先 API 速率/.test(segment) ? '优先 API 速率' : null,
          /优先技术支持/.test(segment) ? '优先技术支持' : null,
          /多设备登录/.test(segment) ? '多设备登录' : null,
        ],
      }),
    );
  }
  return dedupePlans(plans);
}

async function parseStepfunStepPlans() {
  const pageUrl = 'https://platform.stepfun.com/step-plan?channel=step-dev';
  const { text } = await fetchRenderedPageText(pageUrl, 'StepFun Step Plan parser', {
    waitForText:
      /(?:Flash\s+)?Mini[\s\S]*¥\s*[0-9]+[\s\S]*(?:Flash\s+)?Max[\s\S]*¥\s*[0-9]+/,
    waitForTimeoutMs: 25_000,
    timeoutMs: 30_000,
  });
  const plans = parseStepfunPlansFromRenderedText(text);
  if (plans.length === 0) {
    throw new Error('Unable to parse StepFun monthly plan cards');
  }

  return {
    provider: PROVIDER_IDS.STEPFUN,
    sourceUrls: unique([pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

async function parseCucloudCodingPlans() {
  const pageUrl = 'https://www.cucloud.cn/activity/kickoffseason.html';
  const activityPattern = /Coding\s*Plan免费领|万份Coding\s*Plan/;
  let text;
  try {
    const rendered = await fetchRenderedPageText(pageUrl, 'CUCloud Coding Plan parser', {
      waitForText: activityPattern,
      waitForTimeoutMs: 15_000,
    });
    text = rendered.text;
  } catch (browserError) {
    // The activity content is embedded in the server-rendered HTML, so the activity
    // can still be validated from the raw markup when the browser render is slow or
    // blocked (e.g. on CI runners far from the CDN).
    try {
      text = normalizeText(stripTags(await fetchTextWithRetry(pageUrl)));
    } catch (fetchError) {
      throw new Error(`Playwright activity fetch failed: ${browserError.message}; HTML fetch failed: ${fetchError.message}`);
    }
  }
  if (!activityPattern.test(text)) {
    throw new Error('Unable to locate CUCloud coding plan activity text');
  }

  const plans = [
    asPlan({
      name: 'Coding Plan Lite 免费体验',
      currentPriceText: '¥0/月',
      currentPrice: 0,
      unit: '月',
      notes: '活动限量免费名额，先到先得',
      serviceDetails: ['特供 Lite 套餐', '1.8 万次/月', '与 AI 云桌面、AI 云主机、AI 云容器活动联动'],
    }),
    asPlan({
      name: 'Coding Plan Pro 免费体验',
      currentPriceText: '¥0/月',
      currentPrice: 0,
      unit: '月',
      notes: '活动限量免费名额，先到先得',
      serviceDetails: ['特供 Pro 套餐', '最高 9 万次/月', 'Lite 与 Pro 共计 12000 个专属免费名额'],
    }),
  ];

  return {
    provider: PROVIDER_IDS.CUCLOUD,
    sourceUrls: unique([pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseScnetCodingPlans() {
  const pageUrl = 'https://www.scnet.cn/ui/console/index.html#/llm/coding-plan';
  const docUrl = 'https://www.scnet.cn/ac/openapi/doc/2.0/moduleapi/codingplan/subscriptionnotice.html';
  const html = await fetchText(docUrl);
  const rows = extractRows(html);
  const planRows = rows.filter((row) => row.length >= 3);
  const priceRow = planRows.find((row) => normalizeText(row[0]) === '价格');
  if (!priceRow || !/¥\s*20\s*\/\s*月/.test(priceRow[1] || '') || !/¥\s*100\s*\/\s*月/.test(priceRow[2] || '')) {
    throw new Error('Unable to parse SCNet Coding Plan pricing table');
  }
  const liteDetails = buildServiceDetailsFromRows(planRows, 1, { excludeLabels: ['套餐项', '价格'] });
  const proDetails = buildServiceDetailsFromRows(planRows, 2, { excludeLabels: ['套餐项', '价格'] });
  const modelRows = rows.filter((row) => row.length >= 2 && /^(MiniMax|Qwen)/i.test(normalizeText(row[0])));
  const modelDetails = modelRows.map((row) => `支持模型: ${normalizeText(row[0])} - ${normalizeText(row[1])}`);
  const sharedDetails = [
    '请求次数为模型调用的预估数值，通常一次用户提问会触发多次模型调用',
    'Lite 套餐和 Pro 套餐使用相同的模型资源和推理服务，区别仅在调用次数额度',
    'Anthropic 暂时只有 MiniMax-M2.5 模型支持',
    ...modelDetails,
  ];

  const plans = [
    asPlan({
      name: 'Coding Plan Lite',
      currentPriceText: priceRow[1],
      unit: '月',
      notes: '国家超算互联网官方 Coding Plan 文档',
      serviceDetails: [...(liteDetails || []), ...sharedDetails],
    }),
    asPlan({
      name: 'Coding Plan Pro',
      currentPriceText: priceRow[2],
      unit: '月',
      notes: '国家超算互联网官方 Coding Plan 文档',
      serviceDetails: [...(proDetails || []), ...sharedDetails],
    }),
  ];

  return {
    provider: PROVIDER_IDS.SCNET,
    sourceUrls: unique([docUrl, pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseCerebrasCodePlans() {
  const pageUrl = 'https://www.cerebras.ai/blog/introducing-cerebras-code';
  const { text } = await fetchRenderedPageText(pageUrl, 'Cerebras Code parser', {
    waitForText: /Cerebras\s+Code\s+Pro|Code\s+Max/,
  });
  if (!/Cerebras\s+Code\s+Pro/i.test(text) || !/Code\s+Max/i.test(text)) {
    throw new Error('Unable to locate Cerebras Code pricing text');
  }

  const plans = [
    asPlan({
      name: 'Cerebras Code Pro',
      currentPriceText: '$50/月',
      currentPrice: 50,
      unit: '月',
      notes: '速率限制可能调整',
      serviceDetails: [
        'Qwen3-Coder access with fast, high-context completions',
        '最高 24 million tokens/day',
        '适合 indie devs、simple agentic workflows、weekend projects',
        'OpenAI-compatible inference endpoint',
        '131k-token context window',
      ],
    }),
    asPlan({
      name: 'Cerebras Code Max',
      currentPriceText: '$200/月',
      currentPrice: 200,
      unit: '月',
      notes: '速率限制可能调整',
      serviceDetails: [
        'Qwen3-Coder access for heavy coding workflows',
        '最高 120 million tokens/day',
        '适合 full-time development、IDE integrations、code refactoring、multi-agent systems',
        'OpenAI-compatible inference endpoint',
        '131k-token context window',
      ],
    }),
  ];

  return {
    provider: PROVIDER_IDS.CEREBRAS_CODE,
    sourceUrls: unique([pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

function parseSyntheticPlansFromText(pageText) {
  const text = normalizeText(pageText);
  if (!/Subscription\s+Plan/i.test(text) && !/\$\s*9\s*\/\s*month/i.test(text)) {
    return [];
  }

  const tiers = [
    { name: 'Go', notes: 'Generous limits and reliable access' },
    { name: 'Standard', notes: 'Larger limits for more demanding projects' },
    { name: 'Big', notes: 'Biggest limits for the biggest projects' },
  ];
  const plans = [];

  for (let index = 0; index < tiers.length; index += 1) {
    const tier = tiers[index];
    const nextName = tiers[index + 1]?.name;
    const boundary = nextName ? `\\b${nextName}\\b` : 'Sign up|How many tokens';
    const blockMatch = text.match(new RegExp(`\\b${tier.name}\\b([\\s\\S]{0,700}?)(?=${boundary}|$)`, 'i'));
    if (!blockMatch) {
      continue;
    }

    const priceMatch = blockMatch[1].match(/\$\s*([0-9]+(?:\.[0-9]+)?)\s*\/\s*month/i);
    if (!priceMatch) {
      continue;
    }

    const currentAmount = Number(priceMatch[1]);
    const block = blockMatch[1];
    plans.push(
      asPlan({
        name: tier.name,
        currentPriceText: Number.isFinite(currentAmount) ? `$${formatAmount(currentAmount)}/月` : null,
        currentPrice: Number.isFinite(currentAmount) ? currentAmount : null,
        unit: '月',
        notes: tier.notes,
        serviceDetails: normalizeServiceDetails([
          'Credits regenerate over the week and apply at discounted model rates',
          /Allows extra usage at API pricing/i.test(block) ? 'Allows extra usage at API pricing' : null,
          /Discounted Models/i.test(block) ? 'Discounted Models' : null,
          /Web Search API/i.test(block) ? 'Web Search API' : null,
          /Beta Models/i.test(block) ? 'Beta Models' : null,
          /Higher priority access/i.test(block)
            ? 'Higher priority access'
            : /Priority access/i.test(block)
              ? 'Priority access'
              : null,
          /1 Usage Reset\/month/i.test(block) ? '1 usage reset/month' : null,
          tier.name === 'Big' ? 'Fast mode' : null,
          tier.name === 'Big' ? 'Infinite mode' : null,
        ]),
      }),
    );
  }

  return dedupePlans(plans);
}

async function readPricingPageText(pageUrl) {
  try {
    return htmlToVisibleText(await fetchText(pageUrl));
  } catch {
    return '';
  }
}

async function parseSyntheticPlans() {
  const pageUrl = 'https://synthetic.new/pricing';
  let text = await readPricingPageText(pageUrl);
  let plans = parseSyntheticPlansFromText(text);
  if (plans.length === 0) {
    const rendered = await fetchRenderedPageText(pageUrl, 'Synthetic pricing parser', {
      waitForText: /Subscription\s+Plan|\$\s*9\s*\/\s*month|Standard\s+\$\s*30/,
    });
    text = rendered.text;
    plans = parseSyntheticPlansFromText(text);
  }
  if (plans.length === 0) {
    throw new Error('Unable to locate Synthetic subscription pack pricing text');
  }

  return {
    provider: PROVIDER_IDS.SYNTHETIC,
    sourceUrls: unique([pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans,
  };
}

function chutesMonthlyPlansDiscontinued(pageText) {
  const text = normalizeText(pageText);
  if (/Monthly plans are no longer sold/i.test(text)) {
    return true;
  }
  const hasActiveMonthlyCard =
    /\b(?:Plus|Pro|Base)\b[\s\S]{0,180}\$\s*[0-9]+(?:\.[0-9]+)?\s*(?:per\s*month|\/\s*mo(?:nth)?)/i.test(text) ||
    /\$\s*[0-9]+(?:\.[0-9]+)?\s*(?:per\s*month|\/\s*mo(?:nth)?)[\s\S]{0,80}\b(?:Plus|Pro|Base)\b/i.test(text);
  return !hasActiveMonthlyCard && /No subscription/i.test(text) && /Pay per token/i.test(text);
}

function parseChutesDiscontinuedPlans() {
  return [
    asPlan({
      name: '月付套餐',
      currentPriceText: '已停售',
      unit: '月',
      notes: '已停止新购，存量订阅至当前账期结束后不再续费',
      serviceDetails: ['按量计费，无订阅、无最低消费', '存量月付套餐在当前账期内继续有效'],
    }),
  ];
}

function parseChutesPlansFromText(pageText) {
  const text = normalizeText(pageText);
  if (chutesMonthlyPlansDiscontinued(text)) {
    return parseChutesDiscontinuedPlans();
  }
  if (!/Choose a plan that fits your needs/i.test(text) && !/Pricing/i.test(text)) {
    return [];
  }

  const tierNames = ['Base', 'Plus', 'Pro', 'Enterprise'];
  const plans = [];

  for (let index = 0; index < tierNames.length; index += 1) {
    const tier = tierNames[index];
    const nextTier = tierNames[index + 1] || 'AI Compute for Everyone';
    const blockMatch = text.match(new RegExp(`\\b${tier}\\b([\\s\\S]{0,320}?)(?=\\b${nextTier}\\b|$)`, 'i'));
    if (!blockMatch) {
      continue;
    }

    const block = normalizeText(blockMatch[1]);
    const priceMatch = block.match(/\$\s*([0-9]+(?:\.[0-9]+)?)\s*(?:per\s*month|\/\s*mo(?:nth)?)/i);
    if (!priceMatch) {
      continue;
    }

    const currentAmount = Number.parseFloat(priceMatch[1]);
    const details = [];
    const valueMatch = block.match(/([0-9]+X\s+the value of pay-as-you-go)/i);
    const discountMatch = block.match(/([0-9]+%\s+off\s+PAYG\s+pricing)/i);
    if (valueMatch) {
      details.push(valueMatch[1]);
    }
    if (discountMatch) {
      details.push(discountMatch[1]);
    }
    if (/PAYG requests beyond limit/i.test(block)) {
      details.push('PAYG requests beyond limit');
    }
    if (/Frontier models not included/i.test(block)) {
      details.push('Frontier models not included');
    }
    if (/Access to frontier models/i.test(block)) {
      details.push('Access to frontier models');
    }

    plans.push(
      asPlan({
        name: tier,
        currentPriceText: Number.isFinite(currentAmount) ? `$${formatAmount(currentAmount)}/月` : null,
        currentPrice: Number.isFinite(currentAmount) ? currentAmount : null,
        unit: '月',
        notes: new RegExp(`Best Value\\s+${tier}\\b`, 'i').test(text) ? 'Best Value' : null,
        serviceDetails: details,
      }),
    );
  }

  return dedupePlans(plans);
}

function extractStructuredDataText(html) {
  return [...String(html || '').matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => normalizeText(match[1]))
    .filter(Boolean)
    .join(' ');
}

async function parseChutesPlans() {
  const pageUrl = 'https://chutes.ai/';
  const pricingUrl = 'https://chutes.ai/pricing';
  let pageHtml = '';
  try {
    pageHtml = await fetchText(pricingUrl);
  } catch {
    pageHtml = '';
  }
  let plans = parseChutesPlansFromText(`${htmlToVisibleText(pageHtml)} ${extractStructuredDataText(pageHtml)}`);
  if (plans.length === 0) {
    const rendered = await fetchRenderedPageText(pricingUrl, 'Chutes pricing parser', {
      waitForText:
        /No subscription|Pay per token|Monthly plans are no longer sold|Plus\s+\$\s*10|Choose a plan that fits your needs/,
    });
    plans = parseChutesPlansFromText(rendered.text);
  }
  if (plans.length === 0) {
    throw new Error('Unable to locate Chutes subscription plan pricing text');
  }

  return {
    provider: PROVIDER_IDS.CHUTES,
    sourceUrls: unique([pageUrl, pricingUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

async function parseKiloPassPlans() {
  const pageUrl = 'https://kilo.ai/features/kilo-pass';
  const { text } = await fetchRenderedPageText(pageUrl, 'Kilo Pass parser', {
    waitForText: /Kilo\s+Pass|Starter\s+\$19\/mo/,
  });
  if (!/Kilo\s+Pass/i.test(text) || !/Starter\s+\$19\/mo/i.test(text)) {
    throw new Error('Unable to locate Kilo Pass pricing text');
  }

  const plans = [
    asPlan({
      name: 'Kilo Pass Starter',
      currentPriceText: '$19/月',
      currentPrice: 19,
      unit: '月',
      notes: '最高 $26.60/月 credits',
      serviceDetails: [
        '月度 AI token subscription',
        '最多 50% bonus credits',
        '月付首月 50% extra credits，连续订阅最高 40%',
        '余额可用于 KiloClaw、IDE、CLI、Cloud Agents、Kilo Gateway',
        'Access to 500+ AI models',
      ],
    }),
    asPlan({
      name: 'Kilo Pass Pro',
      currentPriceText: '$49/月',
      currentPrice: 49,
      unit: '月',
      notes: '最高 $68.60/月 credits',
      serviceDetails: [
        '月度 AI token subscription',
        '最多 50% bonus credits',
        '月付首月 50% extra credits，连续订阅最高 40%',
        '余额可用于 KiloClaw、IDE、CLI、Cloud Agents、Kilo Gateway',
        'Access to 500+ AI models',
      ],
    }),
    asPlan({
      name: 'Kilo Pass Expert',
      currentPriceText: '$199/月',
      currentPrice: 199,
      unit: '月',
      notes: '最高 $278.60/月 credits',
      serviceDetails: [
        '月度 AI token subscription',
        '最多 50% bonus credits',
        '月付首月 50% extra credits，连续订阅最高 40%',
        '余额可用于 KiloClaw、IDE、CLI、Cloud Agents、Kilo Gateway',
        'Access to 500+ AI models',
      ],
    }),
  ];

  return {
    provider: PROVIDER_IDS.KILO_PASS,
    sourceUrls: unique([pageUrl]),
    fetchedAt: new Date().toISOString(),
    plans: dedupePlans(plans),
  };
}

function getPricingTasks() {
  return [
    { provider: PROVIDER_IDS.ZHIPU, fn: parseZhipuCodingPlans },
    { provider: PROVIDER_IDS.KIMI, fn: parseKimiCodingPlans },
    { provider: PROVIDER_IDS.XFYUN, fn: parseXfyunCodingPlans },
    { provider: PROVIDER_IDS.VOLCENGINE, fn: parseVolcengineCodingPlans },
    { provider: PROVIDER_IDS.MINIMAX, fn: parseMinimaxCodingPlans },
    { provider: PROVIDER_IDS.BAIDU, fn: parseBaiduCodingPlans },
    { provider: PROVIDER_IDS.TENCENT, fn: parseTencentCodingPlans },
    { provider: PROVIDER_IDS.TENCENT_TOKEN, fn: parseTencentTokenPlans },
    { provider: PROVIDER_IDS.JDCLOUD, fn: parseJdCloudCodingPlans },
    { provider: PROVIDER_IDS.KWAIKAT, fn: parseKwaikatCodingPlans },
    { provider: PROVIDER_IDS.XAIO, fn: parseXAioCodingPlans },
    { provider: PROVIDER_IDS.COMPSHARE, fn: parseCompshareCodingPlans },
    { provider: PROVIDER_IDS.ALIYUN, fn: parseAliyunCodingPlans },
    { provider: PROVIDER_IDS.ALIYUN_TOKEN, fn: parseAliyunTokenPlans },
    { provider: PROVIDER_IDS.XIAOMI, fn: parseXiaomiMimoTokenPlans },
    { provider: PROVIDER_IDS.OPENCODE, fn: parseOpenCodePlans },
    { provider: PROVIDER_IDS.CHATGPT_CODEX, fn: parseChatGPTCodexPlans },
    { provider: PROVIDER_IDS.CLAUDE_CODE, fn: parseClaudeCodePlans },
    { provider: PROVIDER_IDS.GOOGLE_AI, fn: parseGoogleAIPlans },
    { provider: PROVIDER_IDS.XAI_GROK, fn: parseGrokPlans },
    { provider: PROVIDER_IDS.DEVIN, fn: parseDevinPlans },
    { provider: PROVIDER_IDS.GITHUB_COPILOT, fn: parseGithubCopilotPlans },
    { provider: PROVIDER_IDS.HUAWEI_TOKEN, fn: parseHuaweiTokenPlans },
    { provider: PROVIDER_IDS.MTHREADS, fn: parseMthreadsCodingPlans },
    { provider: PROVIDER_IDS.STEPFUN, fn: parseStepfunStepPlans },
    { provider: PROVIDER_IDS.CUCLOUD, fn: parseCucloudCodingPlans },
    { provider: PROVIDER_IDS.SCNET, fn: parseScnetCodingPlans },
    { provider: PROVIDER_IDS.CEREBRAS_CODE, fn: parseCerebrasCodePlans },
    { provider: PROVIDER_IDS.SYNTHETIC, fn: parseSyntheticPlans },
    { provider: PROVIDER_IDS.CHUTES, fn: parseChutesPlans },
    { provider: PROVIDER_IDS.KILO_PASS, fn: parseKiloPassPlans },
  ];
}

async function main(providerId = null, { confirm = false } = {}) {
  const existingSnapshot = await loadExistingPricingSnapshot();
  const providers = [];
  const failures = [];
  const tasks = getPricingTasks().filter((task) => !providerId || task.provider === providerId);

  const results = await runPricingTasks(tasks);
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];
    const result = results[index];
    if (result.status === 'rejected') {
      const message = result.reason?.message || String(result.reason || 'unknown error');
      const failureMessage = `${task.provider}: ${message}`;
      failures.push(failureMessage);
      console.warn(`[pricing] ${task.fn.name} failed: ${message}`);
      continue;
    }

    try {
      const data = result.value;
      const { fetchedAt: _ignoredFetchedAt, ...providerWithoutFetchedAt } = data;
      const monthlyPlans = keepStandardMonthlyPlans(data.plans || [])
        .map((plan) => {
          const serviceDetails = plan.serviceDetails || normalizeServiceDetails(plan.notes);
          return {
            ...plan,
            serviceDetails,
          };
        })
        .filter((plan) => plan.name && (plan.currentPriceText || plan.notes || (plan.serviceDetails || []).length > 0));
      if (monthlyPlans.length === 0) {
        throw new Error(`${data.provider}: no standard monthly plans found`);
      }
      providers.push({
        ...providerWithoutFetchedAt,
        plans: monthlyPlans,
      });
    } catch (error) {
      const message = error?.message || String(error || 'unknown error');
      const failureMessage = `${task.provider}: ${message}`;
      failures.push(failureMessage);
      console.warn(`[pricing] ${task.fn.name} failed: ${message}`);
    }
  }

  const providersWithFallback = restoreFailedProvidersFromSnapshot(providers, failures, existingSnapshot.providers);
  const scoped = mergeScopedPricingResults({
    providerId,
    existingProviders: existingSnapshot.providers,
    existingFailures: existingSnapshot.failures,
    providers: providersWithFallback,
    failures,
  });

  const normalizedProviders = normalizeProviderCurrencySymbols(scoped.providers);
  normalizedProviders.sort((left, right) => String(left?.provider || '').localeCompare(String(right?.provider || '')));

  assertPricingChangesConfirmed({
    providerId,
    confirm,
    existingProviders: existingSnapshot.providers,
    freshProviders: normalizedProviders,
  });

  const updatedAt = determinePricingUpdatedAt(existingSnapshot, normalizedProviders, scoped.failures);

  const output = {
    updatedAt,
    providers: normalizedProviders,
    failures: scoped.failures,
  };

  const outputText = `${JSON.stringify(output, null, 2)}\n`;

  await fs.mkdir(path.dirname(OUTPUT_FILE), { recursive: true });
  await fs.writeFile(OUTPUT_FILE, outputText, 'utf8');

  const summary = providersWithFallback.map((provider) => `${provider.provider}: ${provider.plans.length}`).join(', ');
  console.log(`[pricing] wrote ${OUTPUT_FILE}`);
  console.log(`[pricing] plans -> ${summary}`);
  if (scoped.failures.length > 0) {
    console.log(`[pricing] failures -> ${scoped.failures.length}`);
  }
}

function parseFetchArgs(argv) {
  if (argv.includes('-h') || argv.includes('--help')) {
    return { help: true, providerId: null, confirm: false };
  }

  let providerId = null;
  let confirm = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--confirm') {
      confirm = true;
      continue;
    }
    if (arg === '--provider') {
      index += 1;
      providerId = argv[index];
    } else if (arg.startsWith('--provider=')) {
      providerId = arg.slice('--provider='.length);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
    if (!providerId || providerId.startsWith('-')) {
      throw new Error('--provider requires a provider id');
    }
  }

  if (providerId !== null && !getPricingTasks().some((task) => task.provider === providerId)) {
    throw new Error(`unknown provider id: ${providerId}`);
  }

  return { help: false, providerId, confirm };
}

// Keeps results of providers outside the selected scope so a single-provider refresh does not drop the rest.
function mergeScopedPricingResults({ providerId, existingProviders, existingFailures, providers, failures }) {
  if (!providerId) {
    return { providers, failures };
  }

  return {
    providers: [
      ...(existingProviders || []).filter((provider) => provider?.provider !== providerId),
      ...providers,
    ],
    failures: [
      ...(existingFailures || []).filter((failure) => extractProviderIdFromFailure(failure) !== providerId),
      ...failures,
    ],
  };
}

const PRICE_FIELDS = ['currentPrice', 'currentPriceText', 'originalPrice', 'originalPriceText'];

function describePlanChanges(existingPlans, freshPlans) {
  const existingByName = new Map(existingPlans.map((plan) => [plan.name, plan]));
  const freshByName = new Map(freshPlans.map((plan) => [plan.name, plan]));
  const changes = [];

  for (const name of freshByName.keys()) {
    if (!existingByName.has(name)) {
      changes.push(`added ${name}`);
    }
  }
  for (const [name, existing] of existingByName) {
    const fresh = freshByName.get(name);
    if (!fresh) {
      changes.push(`removed ${name}`);
    } else if (PRICE_FIELDS.some((field) => (existing[field] ?? null) !== (fresh[field] ?? null))) {
      changes.push(`repriced ${name}: ${existing.currentPriceText} -> ${fresh.currentPriceText}`);
    }
  }
  return changes;
}

// Notes and service details change often, so only plan names and prices are guarded.
function findPricingChanges(existingProviders, freshProviders) {
  const existingById = new Map(existingProviders.map((provider) => [provider.provider, provider]));
  const freshById = new Map(freshProviders.map((provider) => [provider.provider, provider]));
  const providerIds = [...new Set([...existingById.keys(), ...freshById.keys()])].sort();

  return providerIds.flatMap((providerId) =>
    describePlanChanges(existingById.get(providerId)?.plans || [], freshById.get(providerId)?.plans || []).map(
      (change) => `${providerId}: ${change}`,
    ),
  );
}

function assertPricingChangesConfirmed({ providerId, confirm, existingProviders, freshProviders }) {
  if (providerId || confirm) {
    return;
  }

  const changes = findPricingChanges(existingProviders, freshProviders);
  if (changes.length > 0) {
    const details = changes.map((change) => `  ${change}`).join('\n');
    throw new Error(`pricing plans changed; review the diff and rerun with --confirm to write:\n${details}`);
  }
}

function printHelp() {
  console.log('Usage: node scripts/fetch-provider-pricing.js [-h|--help] [--provider <id>] [--confirm]');
  console.log('');
  console.log('Fetches coding-plan prices into assets/provider-pricing.json.');
  console.log('');
  console.log('Options:');
  console.log('  --provider <id>  Refresh only one provider; other providers are kept from the existing file.');
  console.log('  --confirm        Full runs only: write even if plans were added, removed or repriced.');
  console.log('  -h, --help       Show this help.');
  console.log('');
  console.log(`Provider ids: ${getPricingTasks().map((task) => task.provider).join(', ')}`);
}

if (require.main === module) {
  let args;
  try {
    args = parseFetchArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[pricing] ${error.message}`);
    console.error('[pricing] Run with -h to see usage.');
    process.exit(1);
  }

  if (args.help) {
    printHelp();
    process.exit(0);
  }

  main(args.providerId, { confirm: args.confirm }).catch((error) => {
    console.error('[pricing] fatal:', error);
    process.exit(1);
  });
}

module.exports = {
  STALE_PROVIDER_NOTICE,
  buildVolcMonthlyPriceQuery,
  buildStaleProviderFallback,
  buildXAioPlansFromBundle,
  determinePricingUpdatedAt,
  extractProviderIdFromFailure,
  extractVolcBundleCandidatesFromHtml,
  isRetryableFetchError,
  loadExistingPricingSnapshot,
  buildKimiCodePlansFromGoodsPayload,
  parseChutesPlansFromText,
  parseSyntheticPlansFromText,
  parseAliyunServiceDetailsFromDocsHtml,
  parseAliyunTokenPlansFromDocsHtml,
  parseHuaweiTokenPlans,
  parseOpenCodePlans,
  assertPricingChangesConfirmed,
  mergeScopedPricingResults,
  parseFetchArgs,
  navigateTencentCodingPlanPage,
  parseCompshareCodingPlansFromHtml,
  parseKimiDomesticMembershipPlansFromHtml,
  parseKimiDomesticMembershipPlansFromText,
  parseJdCloudCodingPlansFromDocsText,
  parseJdCloudCodingPlansFromPageHtml,
  parseJdCloudCodingPlansFromText,
  parseStepfunPlansFromRenderedText,
  parseVolcPlansFromUidlJson,
  parseXfyunCodingPlansFromHtml,
  parseBaiduCodingPlansFromHtml,
  parseBaiduTokenPlansFromHtml,
  restoreFailedProvidersFromSnapshot,
};
