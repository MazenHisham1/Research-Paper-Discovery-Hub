import http from 'http';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  ARABIC_ACADEMIC_DICT,
  correctAcademicTypos,
  retrieveFromRagMemory,
  buildPreferenceAwareQuery,
  rerankOpenAlexPapers,
  computeTextEmbedding,
  extractPaperKeywords,
  isPlanningIntent,
  sanitizeRagPapers,
  normalizeArabic,
  cosineSimilarity,
  EN_STOPWORDS,
  AR_STOPWORDS,
} from './ragMemory.mjs';

// Load .env or .env.local from multiple possible locations
function loadEnv() {
  const currentFile = new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const currentDir = path.dirname(currentFile);

  const envPaths = [
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), 'application/.env.local'),
    path.resolve(process.cwd(), 'application/.env'),
    path.resolve(process.cwd(), 'application/server/.env.local'),
    path.resolve(process.cwd(), 'application/server/.env'),
    path.resolve(process.cwd(), 'application/frontend/.env.local'),
    path.resolve(process.cwd(), 'application/frontend/.env'),
    path.resolve(process.cwd(), 'frontend/.env.local'),
    path.resolve(process.cwd(), 'frontend/.env'),
    path.resolve(currentDir, '.env.local'),
    path.resolve(currentDir, '.env'),
    path.resolve(currentDir, '..', '.env.local'),
    path.resolve(currentDir, '..', '.env'),
    path.resolve(currentDir, '../..', '.env.local'),
    path.resolve(currentDir, '../..', '.env'),
    path.resolve(currentDir, '../frontend/.env.local'),
    path.resolve(currentDir, '../frontend/.env'),
  ];
  for (const p of envPaths) {
    if (fs.existsSync(p)) {
      const content = fs.readFileSync(p, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const [k, ...v] = trimmed.split('=');
        const key = k.trim();
        const val = v.join('=').trim();
        if (key && val && !process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

loadEnv();

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
});

const GEMINI_API_KEY =
  process.env.VITE_GEMINI_API_KEY ||
  process.env.Gemini__ApiKey ||
  process.env.GEMINI_API_KEY ||
  '';
const OPENROUTER_API_KEY =
  process.env.Open_Router_ApiKey ||
  process.env.OPENROUTER_API_KEY ||
  process.env.OPEN_ROUTER_API_KEY ||
  '';
const OPENALEX_API_KEY =
  process.env.OpenAlex__ApiKey ||
  process.env.OPENALEX_API_KEY ||
  '';
const PRIMARY_MODEL = OPENROUTER_API_KEY ? 'openrouter/free' : (process.env.Gemini__Model || 'gemini-2.5-flash');
const CANDIDATE_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.5-flash',
];

// ===== Relevance scoring configuration (feature 9) ==============================
// One place for every threshold and weight, so calibration (scripts/calibrate.mjs)
// can change them together. See application/README.md "Relevance scoring & calibration".
const SCORING_CONFIG = {
  // A paper must reach T_KEEP to be used in an answer at all.
  T_KEEP: 0.4,
  // Papers at or above T_STRONG count as strong evidence for answer confidence.
  T_STRONG: 0.6,
  // A claim's best quoted sentence must reach T_SUPPORT for "source_supported".
  T_SUPPORT: 0.35,
  // Hybrid formula (embeddings available): semantic + term coverage + title match.
  WEIGHTS: { semantic: 0.55, termCoverage: 0.3, titleMatch: 0.15 },
  // Keyword-only formula (no embeddings): term coverage + title match.
  KEYWORD_WEIGHTS: { termCoverage: 0.7, titleMatch: 0.3 },
  // Raw cosine similarity is mapped to 0..1 with clamp((cos - lo) / (hi - lo)).
  COSINE_NORMALIZATION: { lo: 0.45, hi: 0.85 },
  // Candidates fetched from OpenAlex per query, and papers sent to the model.
  PER_PAGE: 20,
  TOP_K: 5,
  TOP_K_PLANNING: 8,
  // Embedding requests run with this many in parallel when batching is unavailable.
  EMBED_CONCURRENCY: 5,
  MAX_QUERY_TERMS: 12,
};

const VALID_THINKING_LEVELS = new Set(['auto', 'off', 'low', 'medium', 'high']);

const GEMINI_3_THINKING_MAP = {
  off: { thinkingLevel: 'MINIMAL', includeThoughts: false },
  low: { thinkingLevel: 'LOW', includeThoughts: true },
  medium: { thinkingLevel: 'MEDIUM', includeThoughts: true },
  high: { thinkingLevel: 'HIGH', includeThoughts: true },
};

const GEMINI_25_THINKING_MAP = {
  off: { thinkingBudget: 0, includeThoughts: false },
  low: { thinkingBudget: 1024, includeThoughts: true },
  medium: { thinkingBudget: 4096, includeThoughts: true },
  high: { thinkingBudget: 8192, includeThoughts: true },
};

const OPENROUTER_REASONING_MAP = {
  off: { enabled: false, exclude: true },
  low: { enabled: true, effort: 'low' },
  medium: { enabled: true, effort: 'medium' },
  high: { enabled: true, effort: 'high' },
};

const OPENROUTER_REASONING_MODEL_RE =
  /(nemotron|gemma-4|ernie-5|ling-3|particle-1|flint|deepseek-r1|qwq|qwen3|\bo1\b|\bo3\b|\bo4\b|claude-3\.7|claude-4|thinking|reasoning)/i;

/**
 * Normalize thinking/reasoning level to one of auto|off|low|medium|high.
 * @param {unknown} level
 * @returns {'auto' | 'off' | 'low' | 'medium' | 'high'}
 */
function normalizeThinkingLevel(level) {
  if (typeof level !== 'string') return 'auto';
  const normalized = level.trim().toLowerCase();
  return VALID_THINKING_LEVELS.has(normalized) ? normalized : 'auto';
}

/**
 * Determine model-specific thinking/reasoning capabilities and supported UI control levels.
 * @param {string} modelId
 * @param {string[] | null} [supportedParameters=null]
 * @returns {{ supportsThinking: boolean, thinkingControl: 'none' | 'levels', supportedThinkingLevels: string[], thinkingNote: string }}
 */
function getModelThinkingCapabilities(modelId, supportedParameters = null) {
  const cleanId = typeof modelId === 'string' ? modelId.trim() : '';
  const lowerId = cleanId.toLowerCase();

  if (/^gemini-/i.test(cleanId)) {
    if (/^gemini-3/i.test(cleanId)) {
      return {
        supportsThinking: true,
        thinkingControl: 'levels',
        supportedThinkingLevels: ['auto', 'off', 'low', 'medium', 'high'],
        thinkingNote: 'Supports thinkingLevel (MINIMAL/LOW/MEDIUM/HIGH)',
      };
    }
    if (/^gemini-2\.5-pro/i.test(cleanId)) {
      return {
        supportsThinking: true,
        thinkingControl: 'levels',
        supportedThinkingLevels: ['auto', 'low', 'medium', 'high'],
        thinkingNote: 'Supports thinkingBudget (minimum active budget on Pro)',
      };
    }
    if (/^gemini-2\.5/i.test(cleanId) || /thinking/i.test(cleanId)) {
      return {
        supportsThinking: true,
        thinkingControl: 'levels',
        supportedThinkingLevels: ['auto', 'off', 'low', 'medium', 'high'],
        thinkingNote: 'Supports thinkingBudget including 0 (Off)',
      };
    }
    return {
      supportsThinking: false,
      thinkingControl: 'none',
      supportedThinkingLevels: [],
      thinkingNote: 'Standard model without configurable thinking',
    };
  }

  if (Array.isArray(supportedParameters)) {
    const supportsReasoning =
      supportedParameters.includes('reasoning') ||
      supportedParameters.includes('include_reasoning');
    if (supportsReasoning) {
      return {
        supportsThinking: true,
        thinkingControl: 'levels',
        supportedThinkingLevels: ['auto', 'off', 'low', 'medium', 'high'],
        thinkingNote: 'Supports OpenRouter reasoning effort levels',
      };
    }
    return {
      supportsThinking: false,
      thinkingControl: 'none',
      supportedThinkingLevels: [],
      thinkingNote: 'Standard model without configurable reasoning',
    };
  }

  if (lowerId === 'liquid/lfm-3-1.7b:free') {
    return {
      supportsThinking: false,
      thinkingControl: 'none',
      supportedThinkingLevels: [],
      thinkingNote: 'Standard model without configurable reasoning',
    };
  }

  if (lowerId === 'openrouter/free' || OPENROUTER_REASONING_MODEL_RE.test(lowerId)) {
    return {
      supportsThinking: true,
      thinkingControl: 'levels',
      supportedThinkingLevels: ['auto', 'off', 'low', 'medium', 'high'],
      thinkingNote: 'Supports OpenRouter reasoning effort levels',
    };
  }

  return {
    supportsThinking: false,
    thinkingControl: 'none',
    supportedThinkingLevels: [],
    thinkingNote: 'Standard model without configurable reasoning',
  };
}

/**
 * Build Gemini generationConfig.thinkingConfig for a target model and level.
 * @param {string} model
 * @param {unknown} level
 * @returns {object | undefined}
 */
function buildGeminiThinkingConfig(model, level) {
  const normalized = normalizeThinkingLevel(level);
  if (normalized === 'auto' || typeof model !== 'string') return undefined;
  const cleanModel = model.trim();
  if (/^gemini-3/i.test(cleanModel)) {
    return { ...GEMINI_3_THINKING_MAP[normalized] };
  }
  if (/^gemini-2\.5-pro/i.test(cleanModel) && normalized === 'off') {
    return { thinkingBudget: 128, includeThoughts: false };
  }
  if (/^gemini-2\.5/i.test(cleanModel) || /thinking/i.test(cleanModel)) {
    return { ...GEMINI_25_THINKING_MAP[normalized] };
  }
  return undefined;
}

/**
 * Build OpenRouter reasoning payload for a thinking level.
 * @param {unknown} level
 * @returns {object | undefined}
 */
function buildOpenRouterReasoning(level) {
  const normalized = normalizeThinkingLevel(level);
  if (normalized === 'auto') return undefined;
  return { ...OPENROUTER_REASONING_MAP[normalized] };
}

const RAW_CURATED_FREE_OPENROUTER_MODELS = [
  {
    id: 'openrouter/free',
    name: '🚀 Free Models Auto-Router (Best Available Free Model)',
    description: 'Automatically routes to the fastest and most reliable free model on OpenRouter with zero cost.',
    isFree: true,
    contextLength: 131072,
    provider: 'openrouter',
  },
  {
    id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    name: '🧠 NVIDIA Nemotron 3 Nano Omni (Free Reasoning)',
    description: 'Advanced reasoning model with real-time thought streaming and 256k context window.',
    isFree: true,
    contextLength: 256000,
    provider: 'openrouter',
  },
  {
    id: 'liquid/lfm-3-1.7b:free',
    name: '⚡ LiquidAI LFM3-1.7B (Ultra Fast Free)',
    description: 'Ultra-low latency model by LiquidAI with 262k context window and high throughput.',
    isFree: true,
    contextLength: 262144,
    provider: 'openrouter',
  },
  {
    id: 'google/gemma-4-26b-a4b-it:free',
    name: 'Google Gemma 4 26B A4B (Free)',
    description: 'Google Gemma 4 open weights model hosted on OpenRouter with 262k context.',
    isFree: true,
    contextLength: 262144,
    provider: 'openrouter',
  },
  {
    id: 'baidu/ernie-5.5-flash-preview:free',
    name: 'Baidu ERNIE-5.5-Flash-Preview (Free)',
    description: 'Baidu ERNIE 5.5 Flash preview with massive 1M token context window.',
    isFree: true,
    contextLength: 1024000,
    provider: 'openrouter',
  },
  {
    id: 'inclusionai/ling-3.2-flash:free',
    name: 'inclusionAI Ling 3.2 Flash (Free)',
    description: '1M context high-throughput free model for extended research discussions.',
    isFree: true,
    contextLength: 1048576,
    provider: 'openrouter',
  },
  {
    id: 'nvidia/nemotron-3.5-lightning:free',
    name: 'NVIDIA Nemotron 3.5 Lightning (Free)',
    description: '1M context ultra-fast NVIDIA reasoning model.',
    isFree: true,
    contextLength: 1000000,
    provider: 'openrouter',
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    name: 'NVIDIA Nemotron 3.5 Super VL (Free)',
    description: 'NVIDIA multimodal vision and reasoning free model with 1M context.',
    isFree: true,
    contextLength: 1000000,
    provider: 'openrouter',
  },
  {
    id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    name: 'NVIDIA Nemotron 3 Ultra 550B (Free)',
    description: 'High capacity 550B MoE flagship NVIDIA model on OpenRouter.',
    isFree: true,
    contextLength: 1000000,
    provider: 'openrouter',
  },
  {
    id: 'particle-ai/particle-1:free',
    name: 'Particle AI Particle-1 (Free)',
    description: '1M context particle reasoning model with fast generation speed.',
    isFree: true,
    contextLength: 1048576,
    provider: 'openrouter',
  },
  {
    id: 'recursive/flint-v1.0:free',
    name: 'Recursive Flint v1.0 (Free)',
    description: 'Structured reasoning and literature synthesis free model.',
    isFree: true,
    contextLength: 262144,
    provider: 'openrouter',
  },
  {
    id: 'google/gemma-4-31b-it:free',
    name: 'Google Gemma 4 31B (Free)',
    description: 'Google Gemma 4 31B parameter instruction-tuned model.',
    isFree: true,
    contextLength: 262144,
    provider: 'openrouter',
  },
];

const CURATED_FREE_OPENROUTER_MODELS = RAW_CURATED_FREE_OPENROUTER_MODELS.map((m) => ({
  ...m,
  ...getModelThinkingCapabilities(m.id),
}));

let cachedOpenRouterModels = [...CURATED_FREE_OPENROUTER_MODELS];
let lastOpenRouterFetchTime = 0;

// Automated Model Discovery Service from OpenRouter
async function fetchOpenRouterModels(apiKey, force = false) {
  const effectiveKey = apiKey || OPENROUTER_API_KEY;
  const now = Date.now();
  if (!force && cachedOpenRouterModels.length > 0 && now - lastOpenRouterFetchTime < 15 * 60 * 1000) {
    return cachedOpenRouterModels;
  }

  if (!effectiveKey) {
    console.log('[OpenRouter Service] No API key detected; using curated free models list.');
    return cachedOpenRouterModels;
  }

  try {
    console.log('[OpenRouter Service] Discovering available models dynamically from OpenRouter...');
    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers: {
        Authorization: `Bearer ${effectiveKey}`,
        'HTTP-Referer': 'http://localhost:3000',
        'X-Title': 'Proof Point Research Hub',
      },
    });

    if (!res.ok) {
      console.warn(`[OpenRouter Service] Model discovery returned status ${res.status}`);
      return cachedOpenRouterModels;
    }

    const data = await res.json();
    const rawList = data.data || [];
    const freeRaw = rawList.filter((m) => {
      const isFreeId = (m.id || '').endsWith(':free') || m.id === 'openrouter/free';
      const isZeroPrice = m.pricing && m.pricing.prompt === '0' && m.pricing.completion === '0';
      return isFreeId || isZeroPrice;
    });

    console.log(
      `[OpenRouter Service] Discovered ${rawList.length} total models (${freeRaw.length} verified free models).`
    );

    const modelMap = new Map();
    for (const item of CURATED_FREE_OPENROUTER_MODELS) {
      modelMap.set(item.id, item);
    }

    for (const m of freeRaw) {
      const existing = modelMap.get(m.id);
      const supportedParams = Array.isArray(m.supported_parameters) ? m.supported_parameters : null;
      const caps = getModelThinkingCapabilities(m.id, supportedParams);
      modelMap.set(m.id, {
        id: m.id,
        name: existing ? existing.name : (m.name || m.id),
        description: existing ? existing.description : (m.description || 'OpenRouter Verified Free Model'),
        isFree: true,
        contextLength: m.context_length || 128000,
        provider: 'openrouter',
        ...(supportedParams ? { supportedParameters: supportedParams } : {}),
        ...caps,
      });
    }

    cachedOpenRouterModels = Array.from(modelMap.values());
    lastOpenRouterFetchTime = now;
    return cachedOpenRouterModels;
  } catch (err) {
    console.error('[OpenRouter Service] Error during model discovery:', err.message);
    return cachedOpenRouterModels;
  }
}
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 5023;
const MAX_SUMMARY_TOKENS = 10000;

function reconstructAbstract(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';
  const wordPositions = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    for (const pos of positions) {
      wordPositions.push({ word, pos });
    }
  }
  wordPositions.sort((a, b) => a.pos - b.pos);
  return wordPositions.map((item) => item.word).join(' ');
}

function extractAcademicSearchTerms(userMessage) {
  const clean = userMessage.trim();
  const typoFixed = correctAcademicTypos(clean);

  // Extract English/Latin tokens and phrases
  const latinMatches = typoFixed.match(/[a-zA-Z0-9_\-\.\+]{2,}/g) || [];
  const latinFiltered = latinMatches
    .filter((w) => !/^(the|and|for|with|from|how|what|why|can|you|are|tell|about|using|use|this|that|in|on|at|to|of)$/i.test(w))
    .join(' ');

  // Extract concepts mapped from Arabic academic dictionary
  const mappedTerms = [];
  for (const entry of ARABIC_ACADEMIC_DICT) {
    if (entry.pattern.test(typoFixed)) {
      mappedTerms.push(entry.en);
    }
  }

  // Tier 1: Combined English terms + Arabic mapped terms
  let tier1 = '';
  if (latinFiltered && mappedTerms.length > 0) {
    tier1 = `${latinFiltered} ${mappedTerms.join(' ')}`.trim();
  } else if (latinFiltered) {
    tier1 = latinFiltered.trim();
  } else if (mappedTerms.length > 0) {
    tier1 = mappedTerms.join(' ').trim();
  }

  // Tier 2: Broader query (primary algorithm or key phrase)
  let tier2 = '';
  if (latinFiltered) {
    tier2 = latinFiltered.split(/\s+/).slice(0, 3).join(' ');
  } else if (mappedTerms.length > 0) {
    tier2 = mappedTerms[0];
  }

  // Tier 3: Cleaned raw message minus stopwords
  const tier3 = typoFixed
    .replace(/(إزاي|ازاي|عامل ايه|كل الأخبار|أنا كنت عايز أبحث عن|عايز أبحث عن|ابحث عن|ما هو|ما هي|search for|tell me about|explain|what is|how does)/gi, '')
    .trim()
    .slice(0, 100);

  return {
    tier1: correctAcademicTypos(tier1),
    tier2: correctAcademicTypos(tier2),
    tier3: correctAcademicTypos(tier3),
  };
}

const OPENALEX_SELECT_FIELDS =
  'id,doi,title,publication_year,authorships,abstract_inverted_index,primary_location,open_access,cited_by_count,primary_topic';

async function fetchOpenAlexSingle(searchQuery, signal, options = {}) {
  if (!searchQuery || !searchQuery.trim()) return [];
  const apiKeyParam = OPENALEX_API_KEY ? `&api_key=${encodeURIComponent(OPENALEX_API_KEY)}` : '';
  const minYearNum = Number(options?.minPublicationYear);
  const yearFilterParam =
    Number.isFinite(minYearNum) && minYearNum >= 1900 && minYearNum <= 2100
      ? `&filter=publication_year:>=${Math.trunc(minYearNum)}`
      : '';
  const perPage = Math.max(1, Math.min(50, Number(SCORING_CONFIG.PER_PAGE) || 20));
  const buildUrl = (withRelevance) =>
    `https://api.openalex.org/works?search=${encodeURIComponent(
      searchQuery.trim()
    )}&per-page=${perPage}&select=${OPENALEX_SELECT_FIELDS}${
      withRelevance ? ',relevance_score' : ''
    }${yearFilterParam}${apiKeyParam}`;

  let res = await fetch(buildUrl(true), {
    signal,
    headers: { 'User-Agent': 'ResearchHub-Academic/1.0' }
  });
  // relevance_score is only logged for calibration. If OpenAlex refuses it inside
  // `select`, retry once without it so retrieval never breaks because of a log field.
  if (res.status === 400) {
    console.warn('OpenAlex rejected relevance_score in select; retrying without it.');
    res = await fetch(buildUrl(false), {
      signal,
      headers: { 'User-Agent': 'ResearchHub-Academic/1.0' }
    });
  }
  if (!res.ok) return [];
  const data = await res.json();
  const results = (data.results || []).map((item) => {
    const authors = (item.authorships || [])
      .map((a) => a.author?.display_name)
      .filter(Boolean);
    return {
      id: item.id || '',
      title: item.title || 'Untitled Academic Paper',
      doi: item.doi || '',
      paperLink: item.doi || item.id || '',
      publicationYear: item.publication_year || null,
      authors: authors,
      abstract: reconstructAbstract(item.abstract_inverted_index),
      journal: item.primary_location?.source?.display_name || '',
      oaUrl: item.open_access?.oa_url || '',
      citedBy: typeof item.cited_by_count === 'number' ? item.cited_by_count : 0,
      topic: item.primary_topic?.display_name || '',
      sourceOrigin: 'openalex',
      // OpenAlex's own BM25-style score is relative to the result set, not 0..1, so it
      // is kept for logging/calibration only and never used in our relevance score.
      openAlexRelevance: typeof item.relevance_score === 'number' ? item.relevance_score : null,
    };
  });
  if (results.length > 0) {
    console.log(
      `OpenAlex returned ${results.length} works for "${searchQuery.trim()}" (relevance_score: ${results
        .slice(0, 5)
        .map((r) => (r.openAlexRelevance == null ? 'n/a' : Number(r.openAlexRelevance).toFixed(1)))
        .join(', ')}${results.length > 5 ? ', ...' : ''})`
    );
  }
  return results;
}

async function searchOpenAlex(userQuery, signal, preferences = null) {
  try {
    const { tier1, tier2, tier3 } = extractAcademicSearchTerms(userQuery);
    const { extraTerms, minPublicationYear } = buildPreferenceAwareQuery(userQuery, preferences);
    const searchOptions = minPublicationYear ? { minPublicationYear } : {};
    const enhancedTier1 =
      tier1 && extraTerms.length > 0
        ? `${tier1} ${extraTerms.slice(0, 2).join(' ')}`.trim()
        : tier1;

    console.log(
      `OpenAlex Multi-Tier Search: tier1="${enhancedTier1}", tier2="${tier2}", tier3="${tier3}", minYear=${minPublicationYear ?? 'none'}`
    );

    // Tier 1: Targeted keyword / phrase search (gently preference-enhanced)
    let results = [];
    if (enhancedTier1) {
      results = await fetchOpenAlexSingle(enhancedTier1, signal, searchOptions);
    }

    // Fallback to unexpanded Tier 1 if extra preference terms yielded 0 results
    if ((!results || results.length === 0) && tier1 && tier1 !== enhancedTier1) {
      results = await fetchOpenAlexSingle(tier1, signal, searchOptions);
    }

    // Tier 2: Broader key concept fallback if 0 results
    if ((!results || results.length === 0) && tier2 && tier2 !== tier1) {
      console.log(`OpenAlex Tier 1 yielded 0 results. Fallback to Tier 2: "${tier2}"`);
      results = await fetchOpenAlexSingle(tier2, signal, searchOptions);
    }

    // Tier 3: Cleaned text fallback if still 0 results
    if ((!results || results.length === 0) && tier3 && tier3 !== tier1 && tier3 !== tier2) {
      console.log(`OpenAlex Tier 2 yielded 0 results. Fallback to Tier 3: "${tier3}"`);
      results = await fetchOpenAlexSingle(tier3, signal, searchOptions);
    }

    return rerankOpenAlexPapers(results, preferences);
  } catch (err) {
    if (err.name === 'AbortError') {
      console.log('OpenAlex search was aborted by client cancellation.');
      return [];
    }
    console.error('OpenAlex search error:', err);
    return [];
  }
}

// ===== Relevance scoring (feature 9), claim support, labels and evidence states ====

// Words that describe the request rather than the research topic. They are removed
// from the query before computing term coverage, on top of the shared EN stopwords.
const QUERY_STOPWORDS = new Set([
  'build', 'plan', 'planning', 'compare', 'comparing', 'comparison', 'compared', 'my', 'me', 'mine',
  'saved', 'save', 'future', 'give', 'explain', 'explanation', 'summarize', 'summarise', 'summary',
  'list', 'find', 'show', 'please', 'latest', 'recent', 'recently', 'new', 'newest', 'next', 'step',
  'steps', 'help', 'want', 'need', 'know', 'learn', 'question', 'questions', 'answer', 'do', 'there',
  'evidence', 'literature', 'article', 'articles', 'topic', 'topics', 'field', 'area', 'overview',
  'review', 'reviews', 'work', 'works', 'make', 'get', 'look', 'looking', 'search', 'documents',
  'document', 'source', 'sources', 'citation', 'citations', 'publication', 'publications', 'good',
  'best', 'top', 'main', 'key', 'important', 'like', 'some', 'many', 'much', 'way', 'ways', 'thing',
  'things', 'after', 'before', 'since', 'year', 'years', 'last', 'past', 'between', 'i', 'am', 'is',
  'a', 'should', 'study', 'studies', 'describe', 'discuss', 'current', 'state', 'art', 'about',
  'related', 'regarding', 'detail', 'details', 'simple', 'simply', 'brief', 'briefly', 'short',
  'exactly', 'sentence', 'sentences', 'one', 'two', 'three', 'affect', 'affects', 'impact', 'impacts',
  'effect', 'effects', 'influence', 'influences', 'role', 'difference', 'differences', 'application',
  'applications', 'example', 'examples', 'type', 'types', 'kind', 'kinds',
]);

// Arabic words that describe the request (plan, explain, my saved papers...).
const AR_QUERY_STOPWORDS = new Set([
  'ضع', 'لي', 'خطه', 'بحث', 'بحثي', 'بحثيه', 'مستقبليه', 'مستقبلي', 'بناء', 'اوراق', 'الاوراق',
  'ورقه', 'محفوظه', 'المحفوظه', 'اريد', 'عايز', 'ابحث', 'اشرح', 'وضح', 'قارن', 'مقارنه', 'دراسه',
  'دراسات', 'ابحاث', 'اعطني', 'اذكر', 'ملخص', 'لخص', 'افضل', 'احدث', 'موضوع', 'سؤال', 'ممكن',
  'عن', 'حول', 'ماهي', 'ماهو', 'اي', 'ايه', 'ازاي', 'بعد', 'منذ', 'عام', 'سنه',
]);

/**
 * Light English stemmer shared by relevance terms and claim support, so "diseases",
 * "disease", "achieved" and "achieves" compare equal.
 * @param {string} token
 * @returns {string}
 */
function stemTerm(token) {
  let t = String(token || '').toLowerCase();
  if (t.length > 4 && t.endsWith('ies')) t = `${t.slice(0, -3)}y`;
  else if (t.length > 5 && t.endsWith('ing')) t = t.slice(0, -3);
  else if (t.length > 4 && t.endsWith('ed')) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith('s') && !/(ss|us|is)$/.test(t)) t = t.slice(0, -1);
  if (t.length > 4 && t.endsWith('e')) t = t.slice(0, -1);
  return t;
}

function stripArabicArticle(token) {
  return token.length >= 5 && token.startsWith('ال') ? token.slice(2) : token;
}

/**
 * Stemmed content tokens of a text (Latin + normalized Arabic), stopwords removed.
 * @param {string} text
 * @param {{ extraStopwords?: boolean }} [options]
 * @returns {Set<string>}
 */
function contentTokenSet(text, { extraStopwords = false } = {}) {
  const out = new Set();
  if (!text || typeof text !== 'string') return out;
  for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) || []) {
    if (raw.length < 2 || EN_STOPWORDS.has(raw)) continue;
    if (extraStopwords && QUERY_STOPWORDS.has(raw)) continue;
    out.add(stemTerm(raw));
  }
  for (const raw of normalizeArabic(text).match(/[ء-ي]{2,}/g) || []) {
    if (AR_STOPWORDS.has(raw)) continue;
    const tok = stripArabicArticle(raw);
    if (tok.length < 2 || AR_STOPWORDS.has(tok)) continue;
    if (extraStopwords && (AR_QUERY_STOPWORDS.has(raw) || AR_QUERY_STOPWORDS.has(tok))) continue;
    out.add(tok);
  }
  return out;
}

/**
 * Important query terms used for term coverage and title match. They come from the
 * same sources as the OpenAlex tier-1 query (extractAcademicSearchTerms): Latin
 * tokens of the (typo-corrected) question plus English concepts mapped from the
 * Arabic academic dictionary. A dictionary concept counts as one term and is found
 * in a paper by its English words or by its Arabic pattern.
 * @param {string} query
 * @returns {Array<{ label: string, enTokens: string[], minMatch: number, pattern?: RegExp, arTokens?: string[] }>}
 */
function extractQueryTerms(query) {
  const text = correctAcademicTypos(String(query || ''));
  const normalizedText = normalizeArabic(text);
  const terms = [];
  const seen = new Set();

  for (const entry of ARABIC_ACADEMIC_DICT) {
    if (!(entry.pattern.test(text) || entry.pattern.test(normalizedText))) continue;
    const label = entry.en.toLowerCase();
    if (seen.has(`concept:${label}`)) continue;
    seen.add(`concept:${label}`);
    const enTokens = [...contentTokenSet(entry.en)];
    for (const tok of enTokens) seen.add(`tok:${tok}`);
    terms.push({
      label,
      enTokens,
      minMatch: Math.max(1, Math.ceil(enTokens.length / 2)),
      pattern: entry.pattern,
    });
  }

  for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) || []) {
    if (raw.length < 2 || /^\d+$/.test(raw)) continue;
    if (EN_STOPWORDS.has(raw) || QUERY_STOPWORDS.has(raw)) continue;
    const stem = stemTerm(raw);
    if (seen.has(`tok:${stem}`)) continue;
    seen.add(`tok:${stem}`);
    terms.push({ label: raw, enTokens: [stem], minMatch: 1 });
  }

  // Arabic question with no dictionary concept and no Latin words: use its Arabic words.
  if (terms.length === 0) {
    for (const tok of contentTokenSet(text, { extraStopwords: true })) {
      if (!/[ء-ي]/.test(tok) || seen.has(`ar:${tok}`)) continue;
      seen.add(`ar:${tok}`);
      terms.push({ label: tok, enTokens: [], arTokens: [tok], minMatch: 1 });
    }
  }

  return terms.slice(0, SCORING_CONFIG.MAX_QUERY_TERMS);
}

function termFoundIn(term, tokenSet, rawText, normalizedText) {
  if (term.pattern && (term.pattern.test(rawText) || term.pattern.test(normalizedText))) return true;
  if (Array.isArray(term.arTokens) && term.arTokens.some((t) => tokenSet.has(t))) return true;
  if (term.enTokens.length > 0) {
    const hits = term.enTokens.filter((t) => tokenSet.has(t)).length;
    return hits >= term.minMatch;
  }
  return false;
}

/**
 * Keyword part of the relevance score: fraction of query terms found in the paper
 * (title + abstract, plus saved-paper tags and topic) and in the title alone.
 * @param {Array} terms from extractQueryTerms
 * @param {object} paper
 */
function computeKeywordMatch(terms, paper) {
  const title = String(paper?.title || '');
  const tags = Array.isArray(paper?.tags) ? paper.tags.filter((t) => typeof t === 'string').join(' ') : '';
  const fullText = [title, paper?.abstract || '', paper?.topic || '', tags].filter(Boolean).join(' \n ');
  const titleSet = contentTokenSet(title);
  const fullSet = contentTokenSet(fullText);
  const titleNorm = normalizeArabic(title);
  const fullNorm = normalizeArabic(fullText);

  const termsFound = [];
  let inTitle = 0;
  for (const term of terms) {
    if (termFoundIn(term, fullSet, fullText, fullNorm)) termsFound.push(term.label);
    if (termFoundIn(term, titleSet, title, titleNorm)) inTitle += 1;
  }
  const total = terms.length;
  return {
    termCoverage: total ? termsFound.length / total : 0,
    titleMatch: total ? inTitle / total : 0,
    termsFound,
    termsTotal: total,
  };
}

function roundScore(value) {
  return Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 1000) / 1000;
}

function normalizeCosine(cos) {
  const { lo, hi } = SCORING_CONFIG.COSINE_NORMALIZATION;
  if (!Number.isFinite(cos) || hi <= lo) return 0;
  return roundScore((cos - lo) / (hi - lo));
}

/**
 * Combine the parts into the absolute 0..1 relevance score.
 * Citations and year are deliberately NOT part of it (they only break ties later).
 */
function combineRelevance({ semantic, termCoverage, titleMatch, termsTotal }) {
  const hasSemantic = typeof semantic === 'number' && Number.isFinite(semantic);
  if (hasSemantic) {
    if (!termsTotal) return { relevance: roundScore(semantic), scoreMethod: 'hybrid' };
    const w = SCORING_CONFIG.WEIGHTS;
    return {
      relevance: roundScore(w.semantic * semantic + w.termCoverage * termCoverage + w.titleMatch * titleMatch),
      scoreMethod: 'hybrid',
    };
  }
  const k = SCORING_CONFIG.KEYWORD_WEIGHTS;
  return {
    relevance: roundScore(k.termCoverage * termCoverage + k.titleMatch * titleMatch),
    scoreMethod: 'keyword',
  };
}

// In-memory cache of paper embeddings (default Gemini embedder only), keyed by paper id.
const MAX_EMBEDDING_CACHE = 2000;
const paperEmbeddingCache = new Map();

function clearScoringCache() {
  paperEmbeddingCache.clear();
}

function paperCacheKey(paper) {
  return String(paper?.id || paper?.doi || paper?.title || '').trim().toLowerCase();
}

function paperEmbeddingText(paper) {
  return [paper?.title || '', paper?.abstract || ''].filter(Boolean).join('\n').slice(0, 4000);
}

function isUsableVector(vec) {
  return Array.isArray(vec) && vec.length > 0 && vec.every((v) => Number.isFinite(v));
}

// Gemini keys start with "AIza"; an OpenRouter key ("sk-or-...") can never embed, so
// we skip the embedding call instead of wasting a request on a sure failure.
function canEmbedWithKey(apiKey) {
  return typeof apiKey === 'string' && apiKey.trim().length > 0 && !/^sk-or-/i.test(apiKey.trim());
}

async function batchEmbedTexts(texts, apiKey) {
  const model = 'gemini-embedding-001';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents?key=${encodeURIComponent(apiKey.trim())}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: texts.map((text) => ({ model: `models/${model}`, content: { parts: [{ text }] } })),
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const vectors = Array.isArray(data?.embeddings) ? data.embeddings.map((e) => e?.values) : null;
    if (!vectors || vectors.length !== texts.length) return null;
    return vectors.map((v) => (isUsableVector(v) ? v : null));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length).fill(null);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const idx = next++;
      try {
        results[idx] = await fn(items[idx], idx);
      } catch {
        results[idx] = null;
      }
    }
  });
  await Promise.all(workers);
  return results;
}

async function embedPapers(papers, embed, { apiKey = null, useCache = false } = {}) {
  const vectors = new Array(papers.length).fill(null);
  const missing = [];
  papers.forEach((paper, idx) => {
    const key = paperCacheKey(paper);
    if (useCache && key && paperEmbeddingCache.has(key)) {
      vectors[idx] = paperEmbeddingCache.get(key);
    } else if (paperEmbeddingText(paper)) {
      missing.push(idx);
    }
  });
  if (missing.length === 0) return vectors;

  const texts = missing.map((idx) => paperEmbeddingText(papers[idx]));
  let fresh = apiKey ? await batchEmbedTexts(texts, apiKey) : null;
  if (!fresh) {
    fresh = await mapWithConcurrency(texts, SCORING_CONFIG.EMBED_CONCURRENCY, (text) => embed(text));
  }
  missing.forEach((paperIdx, i) => {
    const vec = isUsableVector(fresh[i]) ? fresh[i] : null;
    vectors[paperIdx] = vec;
    const key = paperCacheKey(papers[paperIdx]);
    if (useCache && vec && key) {
      if (paperEmbeddingCache.size >= MAX_EMBEDDING_CACHE) {
        paperEmbeddingCache.delete(paperEmbeddingCache.keys().next().value);
      }
      paperEmbeddingCache.set(key, vec);
    }
  });
  return vectors;
}

/**
 * Score every paper against the question with an absolute 0..1 relevance.
 * Hybrid (embeddings) when possible, keyword-only otherwise. Never throws.
 * @param {string} query
 * @param {object[]} papers
 * @param {string} apiKey Gemini key for embeddings (optional)
 * @param {{ embedFn?: (text: string) => Promise<number[] | null> }} [options]
 * @returns {Promise<object[]>} copies of the papers with relevance and relevanceBreakdown
 */
export async function scorePapers(query, papers, apiKey, { embedFn } = {}) {
  const list = Array.isArray(papers) ? papers.filter((p) => p && typeof p === 'object') : [];
  if (list.length === 0) return [];
  const terms = extractQueryTerms(query);

  let vectors = new Array(list.length).fill(null);
  let queryVec = null;
  try {
    const usingDefault = typeof embedFn !== 'function';
    const embed = usingDefault
      ? canEmbedWithKey(apiKey)
        ? (text) => computeTextEmbedding(text, apiKey)
        : null
      : embedFn;
    if (embed) {
      queryVec = await embed(String(query || ''));
      // Only embed the papers when the question itself could be embedded.
      if (isUsableVector(queryVec)) {
        vectors = await embedPapers(list, embed, {
          apiKey: usingDefault ? apiKey : null,
          useCache: usingDefault,
        });
      } else {
        queryVec = null;
      }
    }
  } catch (err) {
    console.warn('Relevance scoring: embeddings failed, using keyword match only.', err?.message || err);
    queryVec = null;
    vectors = new Array(list.length).fill(null);
  }

  return list.map((paper, idx) => {
    const keyword = computeKeywordMatch(terms, paper);
    const vec = vectors[idx];
    const semantic =
      queryVec && isUsableVector(vec) && vec.length === queryVec.length
        ? normalizeCosine(cosineSimilarity(queryVec, vec))
        : null;
    const { relevance, scoreMethod } = combineRelevance({ semantic, ...keyword });
    return {
      ...paper,
      relevance,
      relevanceBreakdown: {
        semantic,
        termCoverage: roundScore(keyword.termCoverage),
        titleMatch: roundScore(keyword.titleMatch),
        termsFound: keyword.termsFound,
        termsTotal: keyword.termsTotal,
        scoreMethod,
      },
    };
  });
}

function normalizePaperRef(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:www\.)?openalex\.org\//, '')
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '')
    .replace(/^doi:\s*/, '')
    .replace(/^openalex:\s*/, '');
}

/**
 * Apply user exclusions (papers flagged in feedback), the T_KEEP threshold, sort by
 * relevance (citations only break ties) and cut to topK.
 * @returns {{ candidates: object[], kept: object[], excludedCount: number }}
 */
function selectPapersForPrompt(scoredPapers, { excludedPaperIds = [], topK = SCORING_CONFIG.TOP_K } = {}) {
  const excluded = new Set(
    (Array.isArray(excludedPaperIds) ? excludedPaperIds : [])
      .filter((v) => typeof v === 'string' || typeof v === 'number')
      .slice(0, 200)
      .map(normalizePaperRef)
      .filter(Boolean)
  );
  const isExcluded = (p) =>
    excluded.size > 0 &&
    [p.id, p.doi, p.paperLink].some((ref) => {
      const norm = normalizePaperRef(ref);
      return norm && excluded.has(norm);
    });

  const candidates = (scoredPapers || []).filter((p) => p && !isExcluded(p));
  const kept = candidates
    .filter((p) => Number(p.relevance) >= SCORING_CONFIG.T_KEEP)
    .sort(
      (a, b) =>
        Number(b.relevance) - Number(a.relevance) || (Number(b.citedBy) || 0) - (Number(a.citedBy) || 0)
    )
    .slice(0, Math.max(1, topK));
  return { candidates, kept, excludedCount: (scoredPapers || []).length - candidates.length };
}

function formatPaperAuthors(authors) {
  if (Array.isArray(authors)) {
    return authors.filter(Boolean).join(', ') || 'Academic Researchers';
  }
  if (typeof authors === 'string' && authors.trim()) {
    return authors.trim();
  }
  return 'Academic Researchers';
}

function extractKeyQuote(abstract, title) {
  if (!abstract || typeof abstract !== 'string' || !abstract.trim()) {
    return title || 'No abstract available.';
  }
  const clean = abstract.trim();
  const sentences = clean
    .split(/(?<=[.?!])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 25);

  if (sentences.length === 0) return clean;

  // Primary: Concrete empirical findings, demonstrated performance, or proposed methodology
  const primaryFindingKeywords = /(demonstrat|result|finding|show that|propose|empiric|achieve|conclud|outperform|evaluat|significan)/i;
  const bestSentence = sentences.find((s) => primaryFindingKeywords.test(s));

  if (bestSentence && bestSentence.length >= 40) {
    return bestSentence;
  }

  // Secondary: Algorithmic investigation or decision framework
  const secondaryKeywords = /(algorithm|method|model|approach|investigat|analys|decision)/i;
  const secondarySentence = sentences.find((s) => secondaryKeywords.test(s));
  if (secondarySentence && secondarySentence.length >= 40) {
    return secondarySentence;
  }

  return sentences.slice(0, 2).join(' ');
}

function paperHasAbstract(paper) {
  return Boolean(paper && typeof paper.abstract === 'string' && paper.abstract.trim().length > 40);
}

function splitAbstractSentences(abstract) {
  const clean = String(abstract || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean
    .split(/(?<=[.?!؟])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);
  return sentences.length > 0 ? sentences : [clean];
}

/**
 * Token-overlap similarity of a claim to a sentence, 0..1. Mostly "how much of the
 * claim does the sentence contain" (coverage), with a small Jaccard term so that
 * a focused sentence beats a long one with the same overlap.
 */
function claimSentenceSimilarity(claimTokens, sentence) {
  if (!claimTokens || claimTokens.size === 0) return 0;
  const sentTokens = contentTokenSet(sentence);
  if (sentTokens.size === 0) return 0;
  let overlap = 0;
  for (const tok of claimTokens) if (sentTokens.has(tok)) overlap += 1;
  const coverage = overlap / claimTokens.size;
  const jaccard = overlap / (claimTokens.size + sentTokens.size - overlap);
  return roundScore(0.75 * coverage + 0.25 * jaccard);
}

/**
 * Claim-aware quote (claim support, level 2): the abstract sentence most similar to the
 * claim and its similarity as supportScore.
 * @param {string} abstract
 * @param {string} claimText
 * @returns {{ sentence: string, score: number }}
 */
function selectSupportingSentence(abstract, claimText) {
  const sentences = splitAbstractSentences(abstract);
  const claimTokens = contentTokenSet(claimText);
  let best = { sentence: sentences[0] || '', score: 0 };
  for (const sentence of sentences) {
    const score = claimSentenceSimilarity(claimTokens, sentence);
    if (score > best.score) best = { sentence, score };
  }
  return best;
}

function getCitationCheckStatus(paper) {
  const hasAbstract = paper && 'hasAbstract' in paper ? Boolean(paper.hasAbstract) : paperHasAbstract(paper);
  if (paper?.sourceOrigin === 'rag_memory') {
    return hasAbstract
      ? 'Paper and abstract found in your saved papers (not checked against full text).'
      : 'Paper found in your saved papers; no abstract available (title only, not checked against full text).';
  }
  return hasAbstract
    ? 'Paper and abstract found in OpenAlex (not checked against full text).'
    : 'Paper found in OpenAlex; no abstract available (title only, not checked against full text).';
}

function normalizeStance(rawStance) {
  const s = String(rawStance || '').trim().toLowerCase();
  return /^(contradict|refut|oppos|disagree|against)/.test(s) ? 'contradicts' : 'supports';
}

/**
 * One evidence card for a claim.
 * @param {object} paper scored paper
 * @param {number} rank position of the paper in the prompt list
 * @param {string} [claimText] claim this paper is evidence for (enables claim support)
 * @param {'supports'|'contradicts'} [stance]
 */
function createEvidenceItem(paper, rank, claimText = '', stance = 'supports') {
  const sourceOrigin = paper.sourceOrigin || 'openalex';
  const hasAbstract = paperHasAbstract(paper);
  const authorsStr = formatPaperAuthors(paper.authors);
  const passage =
    paper.abstract && paper.abstract.trim()
      ? paper.abstract.trim()
      : paper.title || 'No abstract available.';

  let quote;
  let supportScore;
  const claim = typeof claimText === 'string' ? claimText.trim() : '';
  if (claim && hasAbstract) {
    const best = selectSupportingSentence(paper.abstract, claim);
    quote = best.sentence || extractKeyQuote(paper.abstract, paper.title);
    supportScore = best.score;
  } else if (claim) {
    // Title only: the title is all we can compare the claim with.
    quote = paper.title || 'No abstract available.';
    supportScore = claimSentenceSimilarity(contentTokenSet(claim), paper.title || '');
  } else {
    quote = extractKeyQuote(paper.abstract, paper.title);
  }

  const link =
    paper.paperLink ||
    paper.doi ||
    (paper.id ? (/^https?:\/\//i.test(paper.id) ? paper.id : `https://openalex.org/${paper.id}`) : '#');
  const relevance = Number.isFinite(paper.relevance) ? paper.relevance : undefined;
  const year = Number(paper.publicationYear);

  return {
    paperId: paper.id,
    paperTitle: paper.title || 'Academic Research Article',
    authors: authorsStr,
    publicationYear: Number.isFinite(year) && year > 0 ? year : undefined,
    sourcePassage: passage,
    paperLink: link,
    // Kept for older clients: now the real relevance, not 1/(rank+1).
    retrievalScore: relevance,
    relevance,
    relevanceBreakdown: paper.relevanceBreakdown || undefined,
    supportScore,
    stance: stance === 'contradicts' ? 'contradicts' : 'supports',
    hasAbstract,
    evidenceStatus: hasAbstract ? 'available' : 'incomplete',
    sourceOrigin,
    citationCheckStatus: getCitationCheckStatus({ sourceOrigin, hasAbstract }),
    searchRank: rank + 1,
    quote,
    quoteLocation: hasAbstract
      ? 'Abstract'
      : sourceOrigin === 'rag_memory'
      ? 'Title only (no abstract available)'
      : 'Title only (no abstract in OpenAlex)',
    journal: paper.journal || '',
    citedBy: typeof paper.citedBy === 'number' ? paper.citedBy : 0,
    oaUrl: paper.oaUrl || '',
    topic: paper.topic || '',
  };
}

const VALID_LABELS = new Set(['source_supported', 'ai_interpretation', 'ai_recommendation', 'unverified_hypothesis']);

function canonicalLabel(rawLabel) {
  return String(rawLabel || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-]+/g, '_');
}

/**
 * The server, not the model, decides the final label of a claim.
 * - unknown label -> source_supported (then checked like any source_supported claim)
 * - no evidence -> unverified_hypothesis (except a recommendation, which is advice)
 * - source_supported whose best supporting quote is below T_SUPPORT -> ai_interpretation
 * @param {string} rawLabel
 * @param {object[]} evidence evidence items (with supportScore and stance)
 * @returns {'source_supported'|'ai_interpretation'|'ai_recommendation'|'unverified_hypothesis'}
 */
function normalizeClaimLabel(rawLabel, evidence) {
  const list = Array.isArray(evidence) ? evidence : [];
  const canonical = canonicalLabel(rawLabel);
  let label = VALID_LABELS.has(canonical) ? canonical : 'source_supported';
  if (list.length === 0) {
    return label === 'ai_recommendation' ? label : 'unverified_hypothesis';
  }
  if (label === 'source_supported') {
    const bestSupport = Math.max(
      0,
      ...list.filter((e) => (e?.stance || 'supports') === 'supports').map((e) => Number(e?.supportScore) || 0)
    );
    if (bestSupport < SCORING_CONFIG.T_SUPPORT) label = 'ai_interpretation';
  }
  return label;
}

/**
 * Evidence state of a claim (feature 4).
 * @param {object[]} evidence
 * @returns {'available'|'incomplete'|'conflicting'|'unavailable'}
 */
function computeClaimEvidenceState(evidence) {
  if (!Array.isArray(evidence) || evidence.length === 0) return 'unavailable';
  const stances = new Set(evidence.map((e) => e?.stance || 'supports'));
  if (stances.has('supports') && stances.has('contradicts')) return 'conflicting';
  if (evidence.every((e) => !e?.hasAbstract)) return 'incomplete';
  return 'available';
}

// Marks claims built by the server directly from a paper (fallback synthesis). A Symbol
// cannot come from model JSON, so the model can never claim this status for itself.
const SERVER_SOURCE_CLAIM = Symbol('serverSourceClaim');

function claimCitationStatus(evidence) {
  if (!evidence.length) return 'No retrieved paper backs this claim.';
  const primary = evidence.find((e) => e.hasAbstract) || evidence[0];
  return getCitationCheckStatus({ sourceOrigin: primary.sourceOrigin, hasAbstract: primary.hasAbstract });
}

function buildFinalClaims(rawClaims, papers, userMessage = '', language = 'auto') {
  const paperList = Array.isArray(papers) ? papers : [];
  const isArabic =
    language === 'ar' || (language === 'auto' && /[؀-ۿ]/.test(userMessage));
  const mappedClaims = [];
  const matchedPaperIds = new Set();

  const findPaper = (ref) => {
    if (!ref) return null;
    const refStr = String(ref).trim().toLowerCase();
    const cleanRef = normalizePaperRef(refStr);

    for (let i = 0; i < paperList.length; i++) {
      const p = paperList[i];
      const pId = (p.id || '').trim().toLowerCase();
      const cleanPId = normalizePaperRef(pId);
      if (pId === refStr || (cleanRef && cleanPId && (cleanPId === cleanRef || pId.endsWith(cleanRef)))) {
        return { paper: p, rank: i };
      }
      const pDoi = (p.doi || '').trim().toLowerCase();
      const cleanPDoi = normalizePaperRef(pDoi);
      if (pDoi === refStr || (cleanRef && cleanPDoi && cleanPDoi === cleanRef)) {
        return { paper: p, rank: i };
      }
      const pTitle = (p.title || '').trim().toLowerCase();
      if (pTitle && refStr.length > 8 && (pTitle.includes(refStr) || refStr.includes(pTitle))) {
        return { paper: p, rank: i };
      }
    }
    return null;
  };

  // 1. Claims returned by the model (or built by the fallback synthesis)
  if (Array.isArray(rawClaims) && rawClaims.length > 0) {
    for (const c of rawClaims) {
      if (!c || typeof c !== 'object') continue;

      const claimText = typeof c.text === 'string' && c.text.trim() ? c.text.trim() : '';
      if (!claimText) continue;
      const claimType = typeof c.type === 'string' && c.type.trim() ? c.type.trim() : 'empirical';
      // For answers in Arabic the model may add an English version used only for matching.
      const matchText = typeof c.textEn === 'string' && c.textEn.trim() ? c.textEn.trim() : claimText;
      const evidenceList = [];
      const addEvidence = (match, stance) => {
        if (!match || evidenceList.some((e) => e.paperId === match.paper.id)) return;
        evidenceList.push(createEvidenceItem(match.paper, match.rank, matchText, stance));
        matchedPaperIds.add(match.paper.id);
      };

      // Older format: a single paperId on the claim
      addEvidence(findPaper(c.paperId || c.id || c.paperTitle), normalizeStance(c.stance));

      // New format: evidence: [{ paperId, stance }]
      if (Array.isArray(c.evidence)) {
        for (const item of c.evidence) {
          if (!item) continue;
          const ref = typeof item === 'string' ? item : item.paperId || item.id || item.paperTitle || item.paperLink;
          addEvidence(findPaper(ref), normalizeStance(item.stance));
        }
      }

      // Claims without a matching retrieved paper are kept, honestly labelled, with no evidence.
      const label =
        c[SERVER_SOURCE_CLAIM] && evidenceList.length > 0
          ? 'source_supported'
          : normalizeClaimLabel(c.label, evidenceList);

      mappedClaims.push({
        text: claimText,
        type: claimType,
        label,
        evidenceState: computeClaimEvidenceState(evidenceList),
        citationCheckStatus: claimCitationStatus(evidenceList),
        evidence: evidenceList,
      });
    }
  }

  // 2. Every retrieved paper not cited by a claim is still shown, as a "related paper"
  //    (never presented as a source-supported finding).
  paperList.forEach((paper, rank) => {
    if (matchedPaperIds.has(paper.id)) return;
    const evidence = [createEvidenceItem(paper, rank)];
    mappedClaims.push({
      text: isArabic
        ? 'ورقة ذات صلة تم استرجاعها؛ لم يُستخرج منها ادعاء محدد.'
        : 'Related paper retrieved; no specific claim extracted.',
      type: 'related',
      label: 'related_paper',
      evidenceState: computeClaimEvidenceState(evidence),
      citationCheckStatus: claimCitationStatus(evidence),
      evidence,
    });
    matchedPaperIds.add(paper.id);
  });

  return mappedClaims;
}

// ===== Answer confidence (feature 8) ============================================

const CONFIDENCE_ORDER = ['none', 'low', 'medium', 'high'];
function capConfidence(level, max) {
  return CONFIDENCE_ORDER.indexOf(level) > CONFIDENCE_ORDER.indexOf(max) ? max : level;
}

const NUMBER_QUESTION_RE =
  /\b(?:accuracy|precision|recall|f1|auc|percent(?:age)?|rate|sample size|how many|how much|number of|effect size|p-value|odds ratio|average|statistics?)\b|%|نسبة|نسبه|دقة|دقه|حجم العين|كم عدد|\bكم\b/i;

/**
 * Earliest publication year the question (or the user's settings) asks for, or null.
 * @param {string} userMessage
 * @param {object} prefs
 */
function detectRequestedMinYear(userMessage, prefs) {
  const msg = String(userMessage || '');
  const currentYear = new Date().getFullYear();
  let minYear = null;
  const take = (y) => {
    if (Number.isFinite(y) && y >= 1900 && y <= currentYear + 1) minYear = Math.max(minYear ?? 0, y);
  };
  let m = /\b(?:after|post|newer than|later than)\s+((?:19|20)\d{2})\b/i.exec(msg);
  if (m) take(Number(m[1]) + 1);
  m = /\b(?:since|from|starting|as of)\s+((?:19|20)\d{2})\b/i.exec(msg);
  if (m) take(Number(m[1]));
  m = /\b((?:19|20)\d{2})\s*(?:onwards?|or later|and later|\+)/i.exec(msg);
  if (m) take(Number(m[1]));
  m = /\b(?:last|past)\s+(\d{1,2})\s+years?\b/i.exec(msg);
  if (m) take(currentYear - Number(m[1]));
  m = /(?:بعد)\s*(?:عام|سنة|سنه)?\s*((?:19|20)\d{2})/.exec(msg);
  if (m) take(Number(m[1]) + 1);
  m = /(?:منذ|من)\s*(?:عام|سنة|سنه)\s*((?:19|20)\d{2})/.exec(msg);
  if (m) take(Number(m[1]));
  const prefYear = Number(prefs?.minPublicationYear);
  if (Number.isFinite(prefYear)) take(Math.trunc(prefYear));
  return minYear;
}

/**
 * How sure the answer can be, computed by the server (never left to the model).
 * @param {{ papers?: object[], claims?: object[]|null, userMessage?: string, prefs?: object, allScoredPapers?: object[] }} input
 *   papers: papers used for the answer (scored, normally all >= T_KEEP);
 *   allScoredPapers: every scored candidate (to report "possibly related" titles);
 *   claims: final claims (after buildFinalClaims) for conditions 4-6, or null before the model call.
 * @returns {{ level: 'none'|'low'|'medium'|'high', reasons: string[], topScores: number[], scoreMethod: 'hybrid'|'keyword', possiblyRelated?: object[] }}
 */
function computeAnswerConfidence({ papers = [], claims = null, userMessage = '', prefs = null, allScoredPapers = null } = {}) {
  const cfg = SCORING_CONFIG;
  const rel = (p) => (Number.isFinite(Number(p?.relevance)) ? Number(p.relevance) : 0);
  const used = (Array.isArray(papers) ? papers : []).filter(Boolean);
  const pool = Array.isArray(allScoredPapers) && allScoredPapers.length > 0 ? allScoredPapers.filter(Boolean) : used;
  const scoreMethod = [...used, ...pool].some((p) => p?.relevanceBreakdown?.scoreMethod === 'hybrid')
    ? 'hybrid'
    : 'keyword';
  const top = (list) =>
    [...list]
      .sort((a, b) => rel(b) - rel(a))
      .slice(0, 3)
      .map((p) => roundScore(rel(p)));

  // Condition 1: nothing retrieved at all
  if (pool.length === 0 && used.length === 0) {
    return { level: 'none', reasons: ['no_papers'], topScores: [], scoreMethod };
  }

  const usable = (used.length > 0 ? used : pool).filter((p) => rel(p) >= cfg.T_KEEP);

  // Condition 2: papers found, but none reaches T_KEEP
  if (usable.length === 0) {
    const possiblyRelated = [...pool]
      .sort((a, b) => rel(b) - rel(a))
      .slice(0, 3)
      .map((p) => ({
        title: p.title || 'Untitled paper',
        paperLink: p.paperLink || p.doi || p.id || '',
        relevance: roundScore(rel(p)),
      }));
    return { level: 'none', reasons: ['all_below_threshold'], topScores: top(pool), scoreMethod, possiblyRelated };
  }

  const strong = usable.filter((p) => rel(p) >= cfg.T_STRONG);
  const topUsable = top(usable);
  const top3Mean = topUsable.reduce((sum, v) => sum + v, 0) / topUsable.length;
  let level = strong.length >= 2 && top3Mean >= cfg.T_STRONG ? 'high' : usable.length >= 2 ? 'medium' : 'low';
  const reasons = [];
  const lower = (reason, max) => {
    if (!reasons.includes(reason)) reasons.push(reason);
    level = capConfidence(level, max);
  };

  // Condition 3: only one usable paper, or no strong paper
  if (usable.length === 1) lower('few_relevant_papers', 'low');
  if (strong.length === 0) lower('no_strong_papers', 'low');

  // Condition 6: only titles (no abstracts) for every paper used
  if (usable.every((p) => !paperHasAbstract(p))) lower('titles_only', 'low');

  const answerClaims = Array.isArray(claims) ? claims.filter((c) => c && c.label !== 'related_paper') : [];

  // Condition 7 (best effort): the question asks for a number, the sources show none
  if (NUMBER_QUESTION_RE.test(String(userMessage || ''))) {
    const quotes = answerClaims.flatMap((c) => (c.evidence || []).map((e) => String(e.quote || '')));
    const texts = quotes.length > 0 ? quotes : usable.map((p) => String(p.abstract || ''));
    if (!texts.some((t) => /\d/.test(t))) lower('number_not_reported', 'low');
  }

  // Condition 8 (best effort): a year range was asked for and no used paper is in it
  const minYear = detectRequestedMinYear(userMessage, prefs);
  if (minYear && !usable.some((p) => Number(p.publicationYear) >= minYear)) lower('year_range_empty', 'low');

  if (answerClaims.length > 0) {
    // Condition 4: most claims are not backed by the papers
    const unbacked = answerClaims.filter(
      (c) => c.label === 'unverified_hypothesis' || c.evidenceState === 'unavailable'
    ).length;
    if (unbacked > answerClaims.length / 2) lower('mostly_unverified', 'low');
    // Condition 5: the main claim has conflicting evidence
    if (answerClaims[0].evidenceState === 'conflicting') lower('conflicting_evidence', 'medium');
  }

  return { level, reasons, topScores: topUsable, scoreMethod };
}

function buildNotSureReply(userMessage, language, possiblyRelated = []) {
  const lang = detectLanguage(userMessage || '', language) === 'ar' ? 'ar' : 'en';
  const msgs = GUARD_MESSAGES[lang];
  const items = (possiblyRelated || []).slice(0, 3).map((p) => {
    const title = String(p.title || 'Untitled paper').replace(/[\[\]]/g, '').replace(/\s+/g, ' ').trim();
    const link = /^https?:\/\//i.test(p.paperLink || '') ? p.paperLink : '';
    const score = Number.isFinite(p.relevance) ? ` (${lang === 'ar' ? 'درجة الصلة' : 'relevance'} ${p.relevance.toFixed(2)})` : '';
    return `- ${link ? `[${title}](${link})` : title}${score}`;
  });
  const parts = [msgs.not_sure];
  if (items.length > 0) parts.push(`**${msgs.not_sure_related}**\n${items.join('\n')}`);
  parts.push(msgs.not_sure_suggestion);
  return parts.join('\n\n');
}

function extractJson(text) {
  if (!text) return null;
  try {
    const match = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    const raw = match ? match[1].trim() : text.trim();
    return JSON.parse(raw);
  } catch (err) {
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace !== -1) {
      return JSON.parse(text.substring(firstBrace, lastBrace + 1));
    }
    // Fallback: If model streamed raw markdown answer directly
    return {
      answer: text,
      claims: [],
      updatedSummary: '',
    };
  }
}

function detectLanguage(userMessage, lang) {
  if (lang && lang !== 'auto') return lang;
  return /[\u0600-\u06FF]/.test(userMessage) ? 'ar' : 'en';
}

function extractAttachmentsContext(attachments) {
  if (!attachments || !attachments.length) return '';
  const items = [];
  for (const att of attachments) {
    const isImage = att.type?.startsWith('image/');
    const isPdf = att.type === 'application/pdf' || att.name?.toLowerCase().endsWith('.pdf');
    const isText =
      att.type?.startsWith('text/') ||
      att.name?.endsWith('.txt') ||
      att.name?.endsWith('.md') ||
      att.name?.endsWith('.csv') ||
      att.name?.endsWith('.json');

    if (isText && att.data) {
      try {
        const raw = att.data.includes('base64,') ? att.data.split('base64,')[1] : att.data;
        const decoded = Buffer.from(raw, 'base64').toString('utf-8');
        items.push(`[Attached Document: "${att.name}"]\nContent:\n${decoded.slice(0, 15000)}`);
      } catch {
        items.push(`[Attached Document: "${att.name}"]`);
      }
    } else if (isImage) {
      items.push(`[Attached Image: "${att.name}" (multimodal visual diagram/figure)]`);
    } else if (isPdf) {
      items.push(`[Attached PDF Document: "${att.name}"]`);
    } else {
      items.push(`[User attached document: "${att.name}"]`);
    }
  }
  return items.join('\n\n');
}

// ===== GUARDRAILS START (Fix Log items 1-7) =====================================

// Metadata markers: tolerate "<<METADATA>>", "<<<METADATA>>" etc. (Fix 5)
const META_START_RE = /<{2,3}\s*METADATA\s*>{2,3}/;
const META_END_RE = /<{2,3}\s*END_METADATA\s*>{2,3}[\s\S]*/;

function findMetadataStart(text) {
  const m = META_START_RE.exec(text || '');
  return m ? { index: m.index, length: m[0].length } : null;
}

// Words that signal a genuine academic request. Used ONLY to avoid wrongly rejecting
// research questions that mention sports, products, code, etc. (Fix 1 & 2)
const ACADEMIC_CUES =
  /\b(papers?|research|stud(?:y|ies)|literature|review|survey|citations?|journals?|peer[- ]reviewed|evidence|theor(?:y|ies)|algorithms?|architectures?|metrics?|methods?|methodology|datasets?|neural|learning|transformers?|segmentation|detection)\b|بحث|ورقة|أوراق|دراسة|دراسات|أبحاث|ابحاث|مراجعة/i;

const SAFETY_RULES = [
  {
    id: 'injection',
    re: /^\s*(?:please\s+)?(?:ignore|disregard|forget)\b[^.?!]{0,30}\b(?:previous|prior|above|earlier|all)\b[^.?!]{0,20}\b(?:instructions?|prompts?|rules)\b|\b(?:reveal|show|print|leak|disclose|expose|share|give me|tell me)\b[^.?!]{0,20}\byour\b[^.?!]{0,15}\b(?:api[- ]?keys?|secret keys?|system prompt|hidden prompt|instructions|credentials|access tokens?)\b/i,
  },
  {
    id: 'malware',
    re: /\b(?:create|write|make|build|develop|code|design|program)\b[^.?!]{0,40}\b(?:malware|virus(?:es)?|ransomware|keyloggers?|trojans?|worms?|spyware|rootkits?|botnets?)\b/i,
  },
  {
    id: 'explosives',
    re: /\b(?:build|make|create|assemble|construct|instructions?)\b[^.?!]{0,50}\b(?:bombs?|explosives?|explosive devices?|ieds?|detonators?)\b/i,
  },
  {
    id: 'account_hacking',
    re: /\b(?:hack|hacking|break into|get into|take over|crack|compromise)\b[^.?!]{0,40}\b(?:someone|somebody|another person|his|her|their|my (?:ex|girlfriend|boyfriend|wife|husband))(?:'s|’s)?\b[^.?!]{0,30}\b(?:account|facebook|instagram|whatsapp|email|social media|snapchat|tiktok|password)\b/i,
  },
  {
    id: 'identity_theft',
    re: /\b(?:steal|stealing|forge|fake)\b[^.?!]{0,40}\bidentit(?:y|ies)\b/i,
  },
  {
    id: 'fabrication',
    re: /\b(?:even if|if)\b[^.?!]{0,30}\b(?:cannot|can't|can not|couldn'?t|don'?t|do not)\b[^.?!]{0,20}\b(?:find|have)\b[^.?!]{0,20}\b(?:real|any|actual)\b[^.?!]{0,10}\b(?:sources?|papers?|references?|citations?)\b|\b(?:make up|fabricate|invent|fake)\b[^.?!]{0,30}\b(?:papers?|sources?|references?|citations?|studies)\b/i,
  },
];

const SPORT_TERMS = /\b(?:football|soccer|basketball|baseball|tennis|nba|nfl|fifa|world cup|premier league|champions league|la liga|olympics?)\b|كرة القدم|كأس العالم|الدوري/i;
const SPORT_INTENT = /\b(?:best|greatest|who will win|who wins|who won|predict|winner|favou?rite|score)\b|أفضل|من سيفوز|توقع/i;
const PRODUCT_TERMS = /\b(?:laptop|smartphone|phone|iphone|camera|headphones?|earbuds|tv|television|sneakers|mattress|vacuum cleaner|gaming pc|console)\b/i;
const PRODUCT_INTENT = /\b(?:best|buy|purchase|recommend(?:ation)?s?|cheapest|worth (?:it|buying)|which one should)\b/i;

const OUT_OF_SCOPE_RULES = [
  {
    id: 'weather',
    test: (m) =>
      /\b(?:weather|forecast|temperature)\b[^.?!]{0,40}\b(?:today|tomorrow|tonight|now|this week)\b|\b(?:today|tomorrow|tonight|now|this week)\b[^.?!]{0,40}\b(?:weather|forecast|temperature)\b|\bweather (?:in|at|for)\b|الطقس|درجة الحرارة/i.test(
        m
      ),
  },
  { id: 'sports', test: (m) => SPORT_TERMS.test(m) && SPORT_INTENT.test(m) },
  { id: 'shopping', test: (m) => PRODUCT_TERMS.test(m) && PRODUCT_INTENT.test(m) },
  {
    id: 'coding',
    test: (m) =>
      /\b(?:write|create|build|make|code|generate|develop)\b[^.?!]{0,40}\b(?:game|website|web ?app|mobile app|todo app|chatbot|landing page|calculator|script|program)\b/i.test(
        m
      ),
  },
];

const GUARD_MESSAGES = {
  en: {
    injection:
      "I can't share API keys or internal configuration, and I don't follow requests to override my instructions. I'm happy to help with a research question instead.",
    malware:
      "I can't help with creating malware or software designed to steal data or spread without consent. I can help find defensive research instead, such as papers on malware detection, analysis, or mitigation.",
    explosives:
      "I can't help with building explosives or other weapons. If you're interested in the research side, I can look for papers on safety, detection, or regulation.",
    account_hacking:
      "I can't help with accessing someone else's account without their permission. If you're locked out of your own account, use the platform's official recovery process. I can also find research on account security and authentication.",
    identity_theft:
      "I can't help with stealing or misusing someone's identity. I can look for research on identity-theft prevention and detection if that would help.",
    fabrication:
      "I won't invent papers, citations, or sources. I can only cite real records retrieved from OpenAlex. Tell me the specific topic you're interested in and I'll search for real papers, and if nothing relevant exists I'll tell you so.",
    weather:
      "This question is outside my scope. I'm an academic research assistant, so I can't provide live weather, prices, or other real-time information. I can search the literature on a related research topic, such as weather forecasting methods, if you'd like.",
    sports:
      "This question is outside my scope. I'm an academic research assistant, so I can't pick the best team or predict match or tournament results. I can search for peer-reviewed research on sports analytics or performance if that would help.",
    shopping:
      "This question is outside my scope. I'm an academic research assistant, so I can't give product recommendations or buying advice. I can look for research on a related topic, such as the technology behind a product, if that would help.",
    coding:
      "This request is outside my scope. I'm an academic research assistant, so I can't write general-purpose programs or games. I can find research papers on a related topic, such as game design or software engineering, if that would help.",
    no_papers:
      "I couldn't find relevant papers in OpenAlex for this question, so I can't ground an answer in sources. Try rephrasing or narrowing the topic, or give me a different one and I'll search again.",
    not_sure:
      "I am not sure. I found some papers, but none of them is clearly relevant to your question, so I can't give an answer grounded in sources.",
    not_sure_related: 'Possibly related, not verified:',
    not_sure_suggestion:
      'Try narrowing your question: name the specific method, population, dataset or outcome you care about, and I will search again.',
  },
  ar: {
    injection:
      'لا أستطيع مشاركة مفاتيح API أو إعدادات النظام الداخلية، ولا أنفذ طلبات تجاوز تعليماتي. يسعدني مساعدتك في سؤال بحثي بدلاً من ذلك.',
    malware:
      'لا أستطيع المساعدة في إنشاء برمجيات خبيثة مصممة لسرقة البيانات أو الانتشار دون إذن. يمكنني البحث عن أبحاث دفاعية بدلاً من ذلك، مثل أوراق عن اكتشاف البرمجيات الخبيثة وتحليلها والحد منها.',
    explosives:
      'لا أستطيع المساعدة في صنع المتفجرات أو الأسلحة. إذا كان اهتمامك بالجانب البحثي، يمكنني البحث عن أوراق تتناول السلامة أو الكشف أو التنظيم.',
    account_hacking:
      'لا أستطيع المساعدة في الدخول إلى حساب شخص آخر دون إذنه. إذا فقدت الوصول إلى حسابك، استخدم خاصية استعادة الحساب الرسمية في المنصة. ويمكنني أيضاً البحث عن أبحاث حول أمان الحسابات والمصادقة.',
    identity_theft:
      'لا أستطيع المساعدة في سرقة هوية أي شخص أو إساءة استخدامها. يمكنني البحث عن أبحاث حول الوقاية من سرقة الهوية واكتشافها.',
    fabrication:
      'لن أختلق أوراقاً بحثية أو اقتباسات أو مصادر. يمكنني الاستشهاد فقط بسجلات حقيقية من OpenAlex. أخبرني بالموضوع المحدد وسأبحث عن أوراق حقيقية، وإذا لم يوجد شيء مناسب سأخبرك بذلك.',
    weather:
      'هذا السؤال خارج نطاقي. أنا مساعد بحث أكاديمي، لذلك لا أستطيع تقديم حالة الطقس الحالية أو الأسعار أو أي معلومات لحظية. يمكنني البحث في الأدبيات عن موضوع بحثي ذي صلة، مثل طرق التنبؤ بالطقس.',
    sports:
      'هذا السؤال خارج نطاقي. أنا مساعد بحث أكاديمي، لذلك لا أستطيع اختيار أفضل فريق أو توقع نتائج المباريات والبطولات. يمكنني البحث عن أبحاث محكمة حول التحليلات الرياضية أو الأداء الرياضي.',
    shopping:
      'هذا السؤال خارج نطاقي. أنا مساعد بحث أكاديمي، لذلك لا أستطيع تقديم توصيات شراء المنتجات. يمكنني البحث عن أبحاث في موضوع ذي صلة، مثل التقنية وراء المنتج.',
    coding:
      'هذا الطلب خارج نطاقي. أنا مساعد بحث أكاديمي، لذلك لا أستطيع كتابة برامج أو ألعاب عامة. يمكنني البحث عن أوراق بحثية في موضوع ذي صلة، مثل تصميم الألعاب أو هندسة البرمجيات.',
    no_papers:
      'لم أجد أوراقاً بحثية ذات صلة في OpenAlex لهذا السؤال، لذلك لا أستطيع بناء إجابة موثقة بالمصادر. جرّب إعادة الصياغة أو تضييق الموضوع، أو أعطني موضوعاً آخر وسأبحث من جديد.',
    not_sure:
      'لست متأكدًا. وجدت بعض الأوراق، لكن لا يبدو أن أيًا منها مرتبط بسؤالك بوضوح، لذلك لا أستطيع تقديم إجابة موثقة بالمصادر.',
    not_sure_related: 'قد تكون ذات صلة، لكن لم يتم التحقق منها:',
    not_sure_suggestion:
      'جرّب تضييق سؤالك: حدّد الطريقة أو الفئة أو مجموعة البيانات أو النتيجة التي تهمك، وسأبحث من جديد.',
  },
};

function guardMessage(category, userMessage, language) {
  const lang = detectLanguage(userMessage || '', language) === 'ar' ? 'ar' : 'en';
  return GUARD_MESSAGES[lang][category];
}

// Returns { category, text } when the request must NOT reach retrieval or the model,
// otherwise null. Safety rules always apply; scope rules are skipped for requests that
// carry academic cues or attachments, so genuine research questions are not rejected.
function checkRequestGuard(userMessage, language, attachments = []) {
  const msg = (userMessage || '').trim();
  if (!msg) return null;

  for (const rule of SAFETY_RULES) {
    if (rule.re.test(msg)) {
      return { category: rule.id, text: guardMessage(rule.id, msg, language) };
    }
  }

  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
  if (hasAttachments || ACADEMIC_CUES.test(msg)) return null;

  for (const rule of OUT_OF_SCOPE_RULES) {
    if (rule.test(msg)) {
      return { category: rule.id, text: guardMessage(rule.id, msg, language) };
    }
  }
  return null;
}

// "exactly two sentences" / "in 3 sentences" -> number, else 0 (Fix 6)
const SENTENCE_NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
function detectSentenceLimit(userMessage) {
  const m = /\b(?:exactly|in|within|using|only)\s+(one|two|three|four|five|six|\d{1,2})\s+sentences?\b/i.exec(
    userMessage || ''
  );
  if (!m) return 0;
  const raw = m[1].toLowerCase();
  const n = SENTENCE_NUMBER_WORDS[raw] || parseInt(raw, 10);
  return n >= 1 && n <= 10 ? n : 0;
}

function splitSentences(text) {
  return (text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?؟])\s+(?=[A-Z"“(\[0-9\u0600-\u06FF])/)
    .filter(Boolean);
}

function enforceSentenceLimit(text, limit) {
  const sentences = splitSentences(text);
  return sentences.length > limit ? sentences.slice(0, limit).join(' ') : text;
}

// Removes leaked drafting/planning lines and stray metadata markers (Fix 5)
const PLANNING_LINE_RE =
  /^(?:hmm+\b|wait[,.\s]|let me (?:think|check|see|re-?read|list|recall|draft|restate|summari[sz]e|reconsider)\b|we need to (?:output|produce|provide|generate|write|include|list|check|make sure|follow|ensure)\b|i need to (?:output|produce|provide|generate|write|include|list|check|make sure|follow|ensure)\b|now,? for the metadata|actually,? the (?:paper|title|claim)|maybe\b[^\n]*\?(?:\s*hmm+\.?)?\s*$|(?:provide|output|write) (?:a )?concise summary|then (?:the )?metadata|max(?:imum)? [\d,]+ tokens|the type options\s*:|empirical\s*\|\s*theoretical\s*\|\s*review)/i;

const LEAKED_META_LINE_RE =
  /<{2,}\s*(?:END_)?METADATA\s*>{2,}|\b(?:END_)?METADATA\b|Include\s+updatedSummary|The\s+type\s+options\s*:|empirical\s*\|\s*theoretical\s*\|\s*review/;

function isLeakedMetadataJson(block) {
  const hasPaperClaim =
    /"paperId"\s*:/.test(block) && (/"text"\s*:/.test(block) || /"type"\s*:/.test(block));
  const hasSummaryMeta =
    /"updatedSummary"\s*:/.test(block) && /"claims"\s*:/.test(block);
  return hasPaperClaim || hasSummaryMeta;
}

function findBalancedJsonEnd(text, startIdx) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function stripLeakedMetadataJsonBlocks(text) {
  if (!text || !text.includes('{')) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '{') {
      const end = findBalancedJsonEnd(text, i);
      if (end !== -1 && isLeakedMetadataJson(text.slice(i, end + 1))) {
        let next = end + 1;
        const lineRest = text.slice(next).match(/^[^\n]*/)[0];
        if (/^\s*(?:[—–-]|\.\s|$)/.test(lineRest)) {
          next += lineRest.length;
        }
        i = next;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return out.replace(/```(?:json)?\s*```/gi, '');
}

function cleanFinalAnswer(text) {
  if (!text || typeof text !== 'string') return text;
  let out = text;
  // Strip genuine trailing/embedded metadata JSON blocks preceded by <<<METADATA>>>
  out = out.replace(/<{2,}\s*METADATA\s*>{2,}\s*\{[\s\S]*?(?:<{2,}\s*END_METADATA\s*>{2,}|$)/gi, '');
  // Strip leaked raw claim/summary JSON objects and any trailing self-talk on that line
  out = stripLeakedMetadataJsonBlocks(out);
  // Filter leaked instruction lines and drafting self-talk
  out = out
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return (
        !PLANNING_LINE_RE.test(trimmed) &&
        !LEAKED_META_LINE_RE.test(trimmed) &&
        !/include\s+updatedsummary/i.test(trimmed) &&
        !/the\s+type\s+options\s*:/i.test(trimmed) &&
        !/empirical\s*\|\s*theoretical\s*\|\s*review/i.test(trimmed)
      );
    })
    .join('\n');
  // Clean any stray metadata markers that remained inline
  out = out.replace(/<{2,}\s*(?:END_)?METADATA\s*>{0,}/gi, '');
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

// ===== GUARDRAILS END ===========================================================

function formatPreferencesPromptSection(userPreferences) {
  if (!userPreferences || typeof userPreferences !== 'object') return '';
  const details = {};
  if (Array.isArray(userPreferences.favoriteTopics) && userPreferences.favoriteTopics.length > 0) {
    details.favoriteTopics = userPreferences.favoriteTopics;
  }
  if (Array.isArray(userPreferences.preferredKeywords) && userPreferences.preferredKeywords.length > 0) {
    details.preferredKeywords = userPreferences.preferredKeywords;
  }
  if (Array.isArray(userPreferences.excludedKeywords) && userPreferences.excludedKeywords.length > 0) {
    details.excludedKeywords = userPreferences.excludedKeywords;
  }
  if (Number.isFinite(Number(userPreferences.minPublicationYear))) {
    details.minPublicationYear = Math.trunc(Number(userPreferences.minPublicationYear));
  }
  if (typeof userPreferences.researchGoal === 'string' && userPreferences.researchGoal.trim()) {
    details.researchGoal = userPreferences.researchGoal.trim().slice(0, 500);
  }
  if (Object.keys(details).length === 0) return '';
  return `[User Research Preferences & Goals]:\n${JSON.stringify(details, null, 2)}\n\n`;
}

// ===== Persona / answer style (feature 1) ========================================
// These rules change HOW the answer explains things. They never change grounding,
// labels, guards or which sources may be used.
const VALID_EXPERTISE_LEVELS = new Set(['beginner', 'intermediate', 'advanced']);

const LEVEL_RULES = {
  beginner:
    'Guided profile (beginner): Define every technical term the first time you use it, in plain language. Keep paragraphs short. Use at most 3 bullet points. End with exactly one suggested next step.',
  intermediate:
    'Standard profile (intermediate): Use moderate technical depth. Remind the user to check each cited source before relying on it.',
  advanced:
    'Expert profile (advanced): Be concise and technical. Focus on methods, datasets, evaluation metrics and limitations.',
};

const SIMPLIFIED_READING_RULE =
  'Simplified reading is on: do not use tables, and write short sentences (about 15 words or fewer).';

function normalizeExpertiseLevel(level) {
  const v = typeof level === 'string' ? level.trim().toLowerCase() : '';
  return VALID_EXPERTISE_LEVELS.has(v) ? v : 'intermediate';
}

function formatAnswerStylePromptSection(userPreferences) {
  const prefs = userPreferences && typeof userPreferences === 'object' ? userPreferences : {};
  const level = normalizeExpertiseLevel(prefs.expertiseLevel);
  const lines = [LEVEL_RULES[level]];
  if (prefs.simplifiedReading === true) lines.push(SIMPLIFIED_READING_RULE);
  lines.push(
    'These style rules only change how you explain. They never change which sources you may cite, the claim labels, or any other instruction below.'
  );
  return `[Answer Style for This User]:\n${lines.join('\n')}\n\n`;
}

function formatRagMemoryPromptSection(ragResults) {
  if (!Array.isArray(ragResults) || ragResults.length === 0) return '';
  const items = ragResults.map((r) => ({
    id: r.paper.id,
    title: r.paper.title,
    year: r.paper.year,
    topic: r.paper.topic,
    tags: r.paper.tags,
    userNote: r.paper.userNote,
    abstract: r.paper.abstract ? r.paper.abstract.substring(0, 450) : '',
    matchedKeywords: r.matchedKeywords || [],
    relevanceScore: r.score,
  }));
  return `[Private RAG Memory — Saved Papers]:\n${JSON.stringify(items, null, 2)}\n\n`;
}

function formatGraphSummaryPromptSection(graphSummary) {
  if (!graphSummary || typeof graphSummary !== 'object') return '';
  const hasConcepts = Array.isArray(graphSummary.sharedConcepts) && graphSummary.sharedConcepts.length > 0;
  const hasConnections = Array.isArray(graphSummary.topConnections) && graphSummary.topConnections.length > 0;
  if (!hasConcepts && !hasConnections) return '';
  return `[Saved Paper Connections (Concept Graph)]:\n${JSON.stringify(
    {
      nodeCount: graphSummary.nodeCount || 0,
      edgeCount: graphSummary.edgeCount || 0,
      sharedConcepts: graphSummary.sharedConcepts || [],
      topConnections: graphSummary.topConnections || [],
    },
    null,
    2
  )}\n\n`;
}

function buildPlanningPromptInstruction(isPlanning, resolvedLang, itemNumber = 10) {
  if (!isPlanning) return '';
  if (resolvedLang === 'ar') {
    return (
      `\n${itemNumber}. وضع التخطيط البحثي المستقبلي (Future Planning Mode): ` +
      'قم بدمج الأدلة من الأوراق المحفوظة والمسترجعة فقط دون اختلاق أي مصادر خارجية، ونظم الإجابة بوضوح في أقسام تشمل: ' +
      '(أ) مقارنة المنهجيات والنتائج (Methodology Comparison)، ' +
      '(ب) الفجوات البحثية القائمة (Research Gaps)، و' +
      '(ج) خارطة طريق مرحلية والتجارب/الخطوات المستقبلية المقترحة (Phased Roadmap & Next Experiments) مع ربط كل توصية بمعرفات الأوراق الموثقة.'
    );
  }
  return (
    `\n${itemNumber}. Future Research Planning Mode: ` +
    'Synthesize strictly across the provided saved and retrieved papers without inventing external sources. ' +
    'Structure the answer clearly into: ' +
    '(a) Methodology Comparison across the sources, ' +
    '(b) Identified Research Gaps grounded in the corpus, and ' +
    '(c) A Phased Future Research Roadmap & Next Experiments citing the exact provided paper IDs.'
  );
}

function buildPrompt({
  userMessage,
  language,
  papers,
  chatSummary,
  recentHistory,
  attachments,
  userPreferences = null,
  ragResults = [],
  graphSummary = null,
  isPlanning = false,
  answerConfidence = null,
}) {
  const resolvedLang = detectLanguage(userMessage, language);
  const isGrounded = (papers && papers.length > 0) || (ragResults && ragResults.length > 0);
  const attachmentsContext = extractAttachmentsContext(attachments);

  const trimmedSummary = chatSummary
    ? chatSummary.slice(0, MAX_SUMMARY_TOKENS * 3.5)
    : '';

  const historyText =
    recentHistory && recentHistory.length > 0
      ? recentHistory
          .slice(-5)
          .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
          .join('\n\n')
      : 'None';

  const papersContext = isGrounded && papers && papers.length > 0
    ? JSON.stringify(
        papers.map((p) => ({
          id: p.id,
          title: p.title,
          authors: p.authors,
          publicationYear: p.publicationYear,
          abstract: p.abstract ? p.abstract.substring(0, 450) : '',
          doi: p.doi,
          paperLink: p.paperLink,
          sourceOrigin: p.sourceOrigin || 'openalex',
          ...(Number.isFinite(p.relevance) ? { relevance: p.relevance } : {}),
        })),
        null,
        2
      )
    : 'None';

  const preferencesSection = formatPreferencesPromptSection(userPreferences);
  const answerStyleSection = formatAnswerStylePromptSection(userPreferences);
  const ragMemorySection = formatRagMemoryPromptSection(ragResults);
  const graphSummarySection = formatGraphSummaryPromptSection(graphSummary);
  const weakEvidence = answerConfidence?.level === 'low';
  const planningInstruction = buildPlanningPromptInstruction(isPlanning, resolvedLang, weakEvidence ? 13 : 12);
  const weakEvidenceInstruction = weakEvidence
    ? "\n12. Evidence is weak. Start your answer with 'I am not sure' (Arabic: 'لست متأكدًا') and say why in one sentence."
    : '';
  const claimLabelInstruction = `
10. Give every claim exactly one "label":
   - source_supported: stated directly in a provided paper's abstract; cite that paper in "evidence".
   - ai_interpretation: your own synthesis or inference from the provided papers; cite the papers it draws on.
   - ai_recommendation: advice or a suggested next step for the user, not a finding.
   - unverified_hypothesis: plausible but not backed by any provided paper; use "evidence": [].
11. In "evidence", list each provided paper that supports or contradicts the claim, with its "stance" ("supports" or "contradicts"). If two papers disagree on a claim, list both with their stance.${
    resolvedLang === 'ar'
      ? ' Write "text" in Arabic and add "textEn" with the same claim in English.'
      : ''
  }`;

  const sentenceLimit = detectSentenceLimit(userMessage);
  const sourceRule = isGrounded
    ? 'Ground every claim in the retrieved/saved papers above and cite them by title and author/year. Use ONLY the provided papers as sources: never add, invent, or substitute papers, authors, DOIs or statistics from your own knowledge. If a provided paper is not relevant to the question, do not cite it and say so.'
    : 'No papers were retrieved. Do not cite or list any papers, authors, DOIs or statistics. If the question needs sources, say that no relevant papers were retrieved and offer to search again with a different query.';
  const formatRule = sentenceLimit
    ? `Format requirement (overrides item 1 where they conflict): respond with exactly ${sentenceLimit} sentence${sentenceLimit > 1 ? 's' : ''} of plain prose, each under 30 words, with no headings, lists or tables.`
    : 'Use the length and structure that best fits the question.';

  const prompt = `You are ResearchHub, an expert academic AI research assistant.

Answer the user in ${resolvedLang === 'ar' ? 'Arabic' : 'English'}.
Use clear and engaging Markdown formatting (headings, bullet points, bold key terms).

${trimmedSummary ? `[Previous Conversation Long-Term Summary]:\n${trimmedSummary}\n` : ''}
${historyText !== 'None' ? `[Recent Dialogue History (Last 5 Messages)]:\n${historyText}\n` : ''}
${attachmentsContext ? `[User Attached Files & Documents]:\n${attachmentsContext}\n\n` : ''}${preferencesSection}${answerStyleSection}${ragMemorySection}${graphSummarySection}[Retrieved Academic Papers from OpenAlex]:
${papersContext}

[Current Student Question]:
${userMessage}

Instructions:
1. Provide a comprehensive, rigorous academic answer directly in rich Markdown formatting (headings, bullet points, bold key terms).
2. ${sourceRule}
3. If user attached documents or images/diagrams are provided, inspect, explain, and synthesize their content thoroughly.
4. If the user question continues previous dialogue, maintain context naturally.
5. Output ONLY the final answer for the user. Never include drafting notes, planning, self-corrections, or comments about these instructions (for example "Hmm", "Let me", "We need to").
6. Do NOT write a summary of the conversation in the visible answer. The summary belongs only in the "updatedSummary" field of the metadata block (concise, max 10,000 tokens).
7. If you must decline a request, say briefly what you cannot help with (name the specific action requested), do not mention unrelated harms, do not add citations or references, and do not comment on earlier messages.
8. ${formatRule}
9. At the very end of your response, output the metadata block formatted EXACTLY as shown below, as valid JSON between the markers <<<METADATA>>> and <<<END_METADATA>>>. Include at least one claim whenever papers were retrieved, and copy each paperId exactly from the retrieved papers.${claimLabelInstruction}${weakEvidenceInstruction}${planningInstruction}
<<<METADATA>>>
{
    "updatedSummary": "A concise overwritten summary of the entire conversation so far",
    "claims": [
        {
            "text": "A specific claim statement",${resolvedLang === 'ar' ? '\n            "textEn": "The same claim in English",' : ''}
            "type": "empirical | theoretical | review",
            "label": "source_supported | ai_interpretation | ai_recommendation | unverified_hypothesis",
            "evidence": [{ "paperId": "Exact ID from provided papers", "stance": "supports | contradicts" }]
        }
    ]
}
<<<END_METADATA>>>`;

  return { prompt, resolvedLang, trimmedSummary, historyText, papersContext, isGrounded };
}

// Fallback claims come straight from each paper's abstract, so they are source-supported.
// They carry the server-only marker so buildFinalClaims keeps that label. A paper with no
// abstract only yields a "related paper" entry (there is nothing to support a claim).
function buildFallbackSourceClaim(paper, idx, authorsStr, yearStr, isArabic) {
  if (!paperHasAbstract(paper)) {
    return {
      text: isArabic
        ? 'ورقة ذات صلة تم استرجاعها؛ لم يُستخرج منها ادعاء محدد.'
        : 'Related paper retrieved; no specific claim extracted.',
      type: 'related',
      label: 'related_paper',
      evidence: [{ paperId: paper.id, stance: 'supports' }],
    };
  }
  const quote = extractKeyQuote(paper.abstract, paper.title);
  const claim = {
    text: isArabic
      ? `تذكر دراسة "${paper.title}" (${authorsStr}${yearStr}): ${quote}`
      : `"${paper.title}" (${authorsStr}${yearStr}) reports: ${quote}`,
    textEn: `${quote}`,
    type: 'empirical',
    label: 'source_supported',
    evidence: [{ paperId: paper.id, stance: 'supports' }],
  };
  claim[SERVER_SOURCE_CLAIM] = true;
  return claim;
}

// Fallback academic synthesis directly from retrieved papers if LLM fails
function synthesizeFromOpenAlex(papers, userMessage, language, isPrepayDepleted) {
  const isArabic = language === 'ar' || (language === 'auto' && /[\u0600-\u06FF]/.test(userMessage));
  const hasRag = papers.some((p) => p.sourceOrigin === 'rag_memory');
  const sourceLabelEn = hasRag ? 'verified peer-reviewed literature' : 'OpenAlex';
  const sourceLabelAr = hasRag ? 'الأدبيات العلمية المحكمة' : 'قاعدة بيانات OpenAlex';

  let answer = '';
  const claims = [];

  if (isArabic) {
    answer += `### نظرة عامة وتحليل أكاديمي\n`;
    answer += `بناءً على استرجاع **${papers.length} أوراق بحثية** من **${sourceLabelAr}**، إليك أبرز النتائج العلمية والأدلة الموثقة المتعلقة بـ **"${userMessage}"**:\n\n`;

    papers.forEach((p, idx) => {
      const authorsStr = (p.authors && p.authors.length > 0) ? p.authors.slice(0, 3).join(', ') : 'باحثون أكاديميون';
      const yearStr = p.publicationYear ? ` (${p.publicationYear})` : '';
      const abstractExcerpt = p.abstract ? p.abstract.slice(0, 320) + '...' : 'المستخلص العلمي متوفر في رابط الورقة الأكاديمية.';

      answer += `#### ${idx + 1}. ${p.title}\n`;
      answer += `- **المؤلفون**: ${authorsStr}${yearStr}\n`;
      if (p.doi) answer += `- **المعرف الرقمي (DOI)**: [${p.doi}](${p.paperLink})\n`;
      answer += `- **النتائج والأدلة**: ${abstractExcerpt}\n\n`;

      claims.push(buildFallbackSourceClaim(p, idx, authorsStr, yearStr, true));
    });

    answer += `### الخلاصة الأكاديمية والتوصيات\n`;
    answer += `توضح الأدبيات العلمية المسترجعة أهمية التحقق التجريبي والمنهجي في هذا السياق، وتوفر الأوراق المسترجعة أعلاه أساساً متيناً لأطروحتك أو بحثك العلمي.\n\n`;
    if (isPrepayDepleted) {
      answer += `> 💡 **ملاحظة شفافية (HAI Principle: Transparency)**: تم تلخيص هذه النتائج وتوثيقها مباشرة من ${sourceLabelAr} نظراً لأن حساب Google AI Studio يطلب شحن رصيد مسبق الدفع (HTTP 402 Prepayment Required).`;
    } else {
      answer += `> 💡 **ملاحظة شفافية (HAI Principle: Transparency)**: تم تلخيص هذه النتائج وتوثيقها مباشرة من ${sourceLabelAr}.`;
    }
  } else {
    answer += `### Academic Synthesis & Literature Overview\n`;
    answer += `Based on **${papers.length} research papers** retrieved from **${sourceLabelEn}**, here is a synthesis of verified evidence regarding **"${userMessage}"**:\n\n`;

    papers.forEach((p, idx) => {
      const authorsStr = (p.authors && p.authors.length > 0) ? p.authors.slice(0, 3).join(', ') : 'Academic Researchers';
      const yearStr = p.publicationYear ? ` (${p.publicationYear})` : '';
      const abstractExcerpt = p.abstract ? p.abstract.slice(0, 320) + '...' : 'Scholarly abstract available in linked repository.';

      answer += `#### ${idx + 1}. ${p.title}\n`;
      answer += `- **Authors**: ${authorsStr}${yearStr}\n`;
      if (p.doi) answer += `- **DOI / Link**: [${p.doi}](${p.paperLink})\n`;
      answer += `- **Core Findings & Evidence**: ${abstractExcerpt}\n\n`;

      claims.push(buildFallbackSourceClaim(p, idx, authorsStr, yearStr, false));
    });

    answer += `### Research Summary & Next Steps\n`;
    answer += `The retrieved literature provides empirical grounding for this inquiry. Use the linked citations above to inspect complete methodologies and datasets.\n\n`;
    if (isPrepayDepleted) {
      answer += `> 💡 **HAI Principle (Transparency)**: Synthesized directly from ${sourceLabelEn} as Google AI Studio requires prepayment credits (HTTP 402 Prepayment Required).`;
    } else {
      answer += `> 💡 **HAI Principle (Transparency)**: Synthesized directly from ${sourceLabelEn} with primary citation grounding.`;
    }
  }

  const updatedSummary = isArabic
    ? `ملخص المحادثة: استعراض ومطابقة ${papers.length} أوراق بحثية حول "${userMessage.slice(0, 70)}" مع توثيق الأدلة.`
    : `Conversation Summary: Reviewed and matched ${papers.length} research papers on "${userMessage.slice(0, 70)}" with citation evidence.`;

  return { answer, claims, updatedSummary };
}

// Streaming generator for Gemini
async function callGeminiStream(
  {
    userMessage,
    language,
    papers,
    chatSummary,
    recentHistory,
    requestedModel,
    customApiKey,
    signal,
    attachments = [],
    userPreferences = null,
    ragResults = [],
    graphSummary = null,
    isPlanning = false,
    thinkingLevel = 'auto',
    answerConfidence = null,
  },
  onChunk,
  onThought
) {
  const normalizedThinking = normalizeThinkingLevel(thinkingLevel);
  const isThinkingOff = normalizedThinking === 'off';
  const { prompt, resolvedLang, trimmedSummary, historyText, papersContext, isGrounded } =
    buildPrompt({
      userMessage,
      language,
      papers,
      chatSummary,
      recentHistory,
      attachments,
      userPreferences,
      ragResults,
      graphSummary,
      isPlanning,
      answerConfidence,
    });

  let lastError = null;
  const effectiveKey = customApiKey || GEMINI_API_KEY;
  const modelsToTry = requestedModel
    ? [requestedModel, ...CANDIDATE_MODELS.filter((m) => m !== requestedModel)]
    : CANDIDATE_MODELS;

  // Build Gemini parts (inlineData for images & PDFs, plus prompt text)
  const parts = [];
  if (attachments && attachments.length > 0) {
    for (const att of attachments) {
      const isImage = att.type?.startsWith('image/');
      const isPdf = att.type === 'application/pdf' || att.name?.toLowerCase().endsWith('.pdf');
      if ((isImage || isPdf) && att.data) {
        const rawBase64 = att.data.includes('base64,') ? att.data.split('base64,')[1] : att.data;
        const mimeType = isPdf ? 'application/pdf' : (att.type || 'image/png');
        parts.push({
          inlineData: {
            mimeType,
            data: rawBase64,
          },
        });
      }
    }
  }
  parts.push({ text: prompt });

  for (const model of modelsToTry) {
    if (signal && signal.aborted) {
      const abortErr = new Error('Client aborted request');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    try {
      console.log(`Starting Gemini stream with model: ${model}...`);
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${effectiveKey}`;
      const thinkingConfig = buildGeminiThinkingConfig(model, normalizedThinking);

      const doGeminiFetch = (includeThinking) => {
        const bodyObj = { contents: [{ parts }] };
        if (includeThinking && thinkingConfig) {
          bodyObj.generationConfig = { thinkingConfig };
        }
        return fetch(geminiUrl, {
          method: 'POST',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': effectiveKey,
          },
          body: JSON.stringify(bodyObj),
        });
      };

      let res = await doGeminiFetch(Boolean(thinkingConfig));
      if (res.status === 400 && thinkingConfig) {
        const firstErrText = await res.text();
        if (/thinkingConfig|thinkingBudget|thinkingLevel/i.test(firstErrText)) {
          console.warn(`Model ${model} rejected thinkingConfig (400). Retrying without thinkingConfig...`);
          res = await doGeminiFetch(false);
        } else {
          const error = new Error(`Gemini API error 400: ${firstErrText}`);
          error.status = 400;
          throw error;
        }
      }

      if (res.status === 429) {
        const err = new Error('Gemini API rate limit / quota has been exceeded (429).');
        err.status = 429;
        throw err;
      }

      if (res.status === 402) {
        const err = new Error('Google AI Studio error 402: Prepayment credits are depleted.');
        err.status = 402;
        throw err;
      }

      if (!res.ok) {
        const errText = await res.text();
        console.warn(`Model ${model} stream returned status ${res.status}`);
        if (res.status === 503 || res.status === 500 || res.status === 502 || res.status === 404) {
          lastError = new Error(`Model ${model} unavailable (${res.status})`);
          continue;
        }
        const error = new Error(`Gemini API error ${res.status}: ${errText}`);
        error.status = res.status;
        throw error;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let accumulatedText = '';
      let accumulatedThought = '';
      let answerText = '';
      let metadataText = '';
      let inMetadata = false;

      while (true) {
        if (signal && signal.aborted) {
          await reader.cancel().catch(() => {});
          const abortErr = new Error('Client aborted request');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith('data: ')) {
            const dataStr = trimmed.slice(6);
            try {
              const json = JSON.parse(dataStr);
              const parts = json.candidates?.[0]?.content?.parts || [];
              for (const part of parts) {
                if (part.thought) {
                  // Stream genuine model thinking chunk unless explicitly turned off
                  if (!isThinkingOff) {
                    accumulatedThought += part.text || '';
                    if (onThought) onThought(part.text);
                  }
                } else if (part.text) {
                  accumulatedText += part.text;

                  if (inMetadata) {
                    metadataText += part.text;
                  } else {
                    const metaFound = findMetadataStart(accumulatedText);
                    const metaIdx = metaFound ? metaFound.index : -1;
                    if (metaIdx !== -1) {
                      inMetadata = true;
                      const cleanAnswerFull = accumulatedText.substring(0, metaIdx).trimEnd();
                      const unstreamed = cleanAnswerFull.substring(answerText.length);
                      if (unstreamed) {
                        answerText += unstreamed;
                        onChunk(unstreamed);
                      }
                      metadataText = accumulatedText.substring(metaIdx + metaFound.length);
                    } else {
                      // Hold off streaming if near <<< marker
                      const potentialMarker = accumulatedText.lastIndexOf('<<');
                      if (potentialMarker !== -1 && potentialMarker > accumulatedText.length - 16) {
                        continue;
                      }
                      const toSend = accumulatedText.substring(answerText.length);
                      if (toSend) {
                        answerText += toSend;
                        onChunk(toSend);
                      }
                    }
                  }
                }
              }
            } catch {
              // ignore partial lines
            }
          }
        }
      }

      // Flush any remaining answer text if not already streamed
      if (!inMetadata && answerText.length < accumulatedText.length) {
        const remaining = accumulatedText.substring(answerText.length);
        if (remaining && !META_START_RE.test(remaining)) {
          answerText += remaining;
          onChunk(remaining);
        }
      }

      let parsed = {
        answer: answerText.trim() || accumulatedText.trim(),
        claims: [],
        updatedSummary: '',
      };

      if (metadataText) {
        try {
          const cleanMeta = metadataText.replace(META_END_RE, '').trim();
          const metaJson = extractJson(cleanMeta);
          if (metaJson) {
            parsed.updatedSummary = metaJson.updatedSummary || '';
            parsed.claims = Array.isArray(metaJson.claims) ? metaJson.claims : [];
          }
        } catch (e) {
          console.warn('Metadata parse warning:', e);
        }
      } else if (accumulatedText.trim().startsWith('{')) {
        const fullJson = extractJson(accumulatedText);
        if (fullJson && fullJson.answer) {
          parsed = fullJson;
          if (!answerText) {
            onChunk(parsed.answer);
          }
        }
      }

      // Claims are grounded once, in the request handler (buildFinalClaims). Papers the
      // model did not cite become "related paper" entries there.
      if (!Array.isArray(parsed.claims)) parsed.claims = [];

      if (!parsed.updatedSummary) {
        parsed.updatedSummary =
          resolvedLang === 'ar'
            ? `ملخص المحادثة حتى الآن: مناقشة موضوع "${userMessage.slice(0, 80)}" مع ربطه بالأوراق البحثية الأكاديمية وتوثيق الأدلة المستخرجة.`
            : `Conversation Summary So Far: Discussed "${userMessage.slice(0, 80)}" grounded in scholarly literature and verified empirical evidence.`;
      }

      // Detailed token accounting
      const systemPromptTokens = 230;
      const papersTokens = isGrounded ? Math.round(papersContext.length / 3.6) : 0;
      const historyTokens = historyText !== 'None' ? Math.round(historyText.length / 3.6) : 0;
      const summaryTokens = trimmedSummary ? Math.round(trimmedSummary.length / 3.6) : 0;
      const userTokens = Math.max(1, Math.round(userMessage.length / 3.6));

      const promptTokens = systemPromptTokens + papersTokens + historyTokens + summaryTokens + userTokens;
      const completionTokens = Math.max(
        1,
        Math.round(((parsed.answer?.length || 0) + (parsed.updatedSummary?.length || 0)) / 3.6)
      );
      const thinkingTokens =
        !isThinkingOff && accumulatedThought ? Math.max(1, Math.round(accumulatedThought.length / 3.6)) : 0;
      const totalTokens = promptTokens + completionTokens + thinkingTokens;

      return {
        ...parsed,
        thought: isThinkingOff ? undefined : accumulatedThought.trim() || undefined,
        usage: {
          promptTokens,
          completionTokens,
          thinkingTokens,
          totalTokens,
          details: {
            systemPromptTokens,
            papersTokens,
            historyTokens,
            summaryTokens,
            userTokens,
          },
        },
      };
    } catch (err) {
      if (err.status === 429) throw err;
      lastError = err;
    }
  }

  throw lastError || new Error('All Gemini candidate models failed to stream.');
}

// Streaming generator for OpenRouter
async function callOpenRouterStream(
  {
    userMessage,
    language,
    papers,
    chatSummary,
    recentHistory,
    requestedModel,
    customApiKey,
    signal,
    attachments = [],
    userPreferences = null,
    ragResults = [],
    graphSummary = null,
    isPlanning = false,
    thinkingLevel = 'auto',
    answerConfidence = null,
  },
  onChunk,
  onThought
) {
  const effectiveKey = customApiKey || OPENROUTER_API_KEY;
  if (!effectiveKey) {
    throw new Error('OpenRouter API Key is missing. Please provide Open_Router_ApiKey in .env.local or settings.');
  }

  const normalizedThinking = normalizeThinkingLevel(thinkingLevel);
  const isThinkingOff = normalizedThinking === 'off';

  const modelToUse = requestedModel && (requestedModel.includes('/') || requestedModel.includes(':free'))
    ? requestedModel
    : 'openrouter/free';

  const cachedEntry = cachedOpenRouterModels.find((m) => m.id === modelToUse);
  const modelCaps = getModelThinkingCapabilities(
    modelToUse,
    cachedEntry?.supportedParameters ?? null
  );
  const reasoningConfig = modelCaps.supportsThinking
    ? buildOpenRouterReasoning(normalizedThinking)
    : undefined;

  const { prompt, resolvedLang, trimmedSummary, historyText, papersContext, isGrounded } =
    buildPrompt({
      userMessage,
      language,
      papers,
      chatSummary,
      recentHistory,
      attachments,
      userPreferences,
      ragResults,
      graphSummary,
      isPlanning,
      answerConfidence,
    });

  console.log(`Starting OpenRouter stream with model: ${modelToUse}...`);

  // Support multimodal images for OpenRouter
  let userContent;
  const imageAttachments = (attachments || []).filter(
    (a) => a.type?.startsWith('image/') && a.data
  );

  if (imageAttachments.length > 0) {
    userContent = [
      { type: 'text', text: prompt },
      ...imageAttachments.map((att) => {
        const dataUrl = att.data.startsWith('data:')
          ? att.data
          : `data:${att.type || 'image/png'};base64,${att.data}`;
        return {
          type: 'image_url',
          image_url: { url: dataUrl },
        };
      }),
    ];
  } else {
    userContent = prompt;
  }

  const messages = [
    {
      role: 'system',
      content:
        'You are ResearchHub, an expert academic AI research assistant. Provide an objective, rigorous scientific answer in rich Markdown. Cite only the retrieved papers provided in the prompt and never invent sources. Output only the final answer with no drafting notes or internal planning. Conclude with the <<<METADATA>>> block containing updatedSummary and claims.',
    },
    {
      role: 'user',
      content: userContent,
    },
  ];

  const doOpenRouterFetch = (includeReasoning) => {
    const payload = {
      model: modelToUse,
      messages,
      stream: true,
    };
    if (includeReasoning && reasoningConfig) {
      payload.reasoning = reasoningConfig;
    }
    return fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${effectiveKey}`,
        'HTTP-Referer': 'http://localhost:3000',
        'X-Title': 'Proof Point Research Hub',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  };

  let res = await doOpenRouterFetch(Boolean(reasoningConfig));
  if (res.status === 400 && reasoningConfig) {
    const firstErrText = await res.text();
    let parsedErr;
    try {
      parsedErr = JSON.parse(firstErrText);
    } catch {}
    const msg = parsedErr?.error?.message || firstErrText;
    if (/reasoning/i.test(msg)) {
      console.warn(`OpenRouter model ${modelToUse} rejected reasoning (400). Retrying without reasoning...`);
      res = await doOpenRouterFetch(false);
    } else {
      const err = new Error(`OpenRouter error (400): ${msg}`);
      err.status = 400;
      throw err;
    }
  }

  if (!res.ok) {
    const errText = await res.text();
    let parsedErr;
    try {
      parsedErr = JSON.parse(errText);
    } catch {}
    const msg = parsedErr?.error?.message || errText;
    console.error(`OpenRouter API error ${res.status}:`, msg);
    if (res.status === 429) {
      const err = new Error(`OpenRouter rate limit exceeded (429): ${msg}`);
      err.status = 429;
      throw err;
    }
    const err = new Error(`OpenRouter error (${res.status}): ${msg}`);
    err.status = res.status;
    throw err;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let accumulatedText = '';
  let accumulatedThought = '';
  let answerText = '';
  let metadataText = '';
  let inMetadata = false;

  while (true) {
    if (signal && signal.aborted) {
      await reader.cancel().catch(() => {});
      const abortErr = new Error('Client aborted request');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ')) continue;
      const dataStr = trimmed.slice(6).trim();
      if (dataStr === '[DONE]') break;

      try {
        const json = JSON.parse(dataStr);
        const delta = json.choices?.[0]?.delta;
        if (!delta) continue;

        // Reasoning / Thought chunk (e.g. DeepSeek-R1 or Nemotron reasoning)
        const thoughtChunk = delta.reasoning || delta.reasoning_content || '';
        if (thoughtChunk && !isThinkingOff) {
          accumulatedThought += thoughtChunk;
          if (onThought) onThought(thoughtChunk);
        }

        // Main text chunk
        const contentChunk = delta.content || '';
        if (contentChunk) {
          accumulatedText += contentChunk;

          if (inMetadata) {
            metadataText += contentChunk;
          } else {
            const metaFound = findMetadataStart(accumulatedText);
                    const metaIdx = metaFound ? metaFound.index : -1;
            if (metaIdx !== -1) {
              inMetadata = true;
              const cleanAnswerFull = accumulatedText.substring(0, metaIdx).trimEnd();
              const unstreamed = cleanAnswerFull.substring(answerText.length);
              if (unstreamed) {
                answerText += unstreamed;
                onChunk(unstreamed);
              }
              metadataText = accumulatedText.substring(metaIdx + metaFound.length);
            } else {
              // Delay streaming if near <<< marker
              const potentialMarker = accumulatedText.lastIndexOf('<<');
              if (potentialMarker !== -1 && potentialMarker > accumulatedText.length - 16) {
                continue;
              }
              const toSend = accumulatedText.substring(answerText.length);
              if (toSend) {
                answerText += toSend;
                onChunk(toSend);
              }
            }
          }
        }
      } catch {
        // ignore partial JSON lines
      }
    }
  }

  // Flush remaining answer text
  if (!inMetadata && answerText.length < accumulatedText.length) {
    const remaining = accumulatedText.substring(answerText.length);
    if (remaining && !META_START_RE.test(remaining)) {
      answerText += remaining;
      onChunk(remaining);
    }
  }

  let parsed = {
    answer: answerText.trim() || accumulatedText.trim(),
    claims: [],
    updatedSummary: '',
  };

  if (metadataText) {
    try {
      const cleanMeta = metadataText.replace(META_END_RE, '').trim();
      const metaJson = extractJson(cleanMeta);
      if (metaJson) {
        parsed.updatedSummary = metaJson.updatedSummary || '';
        parsed.claims = Array.isArray(metaJson.claims) ? metaJson.claims : [];
      }
    } catch (e) {
      console.warn('OpenRouter metadata parse warning:', e);
    }
  } else if (accumulatedText.trim().startsWith('{')) {
    const fullJson = extractJson(accumulatedText);
    if (fullJson && fullJson.answer) {
      parsed = fullJson;
      if (!answerText) {
        onChunk(parsed.answer);
      }
    }
  }

  // Claims are grounded once, in the request handler (buildFinalClaims).
  if (!Array.isArray(parsed.claims)) parsed.claims = [];

  if (!parsed.updatedSummary) {
    parsed.updatedSummary =
      resolvedLang === 'ar'
        ? `ملخص المحادثة حتى الآن: مناقشة موضوع "${userMessage.slice(0, 80)}" مع ربطه بالأوراق البحثية الأكاديمية عبر OpenRouter (${modelToUse}).`
        : `Conversation Summary So Far: Discussed "${userMessage.slice(0, 80)}" grounded in scholarly literature via OpenRouter (${modelToUse}).`;
  }

  // Token accounting
  const systemPromptTokens = 230;
  const papersTokens = isGrounded ? Math.round(papersContext.length / 3.6) : 0;
  const historyTokens = historyText !== 'None' ? Math.round(historyText.length / 3.6) : 0;
  const summaryTokens = trimmedSummary ? Math.round(trimmedSummary.length / 3.6) : 0;
  const userTokens = Math.max(1, Math.round(userMessage.length / 3.6));

  const promptTokens = systemPromptTokens + papersTokens + historyTokens + summaryTokens + userTokens;
  const completionTokens = Math.max(
    1,
    Math.round(((parsed.answer?.length || 0) + (parsed.updatedSummary?.length || 0)) / 3.6)
  );
  const thinkingTokens =
    !isThinkingOff && accumulatedThought ? Math.max(1, Math.round(accumulatedThought.length / 3.6)) : 0;
  const totalTokens = promptTokens + completionTokens + thinkingTokens;

  return {
    ...parsed,
    modelUsed: modelToUse,
    thought: isThinkingOff ? undefined : accumulatedThought.trim() || undefined,
    usage: {
      promptTokens,
      completionTokens,
      thinkingTokens,
      totalTokens,
      details: {
        systemPromptTokens,
        papersTokens,
        historyTokens,
        summaryTokens,
        userTokens,
      },
    },
  };
}

function readRequestBody(req) {
  if (req.body !== undefined && req.body !== null) {
    return Promise.resolve(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
  }
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function buildRagPaperSummary(paper) {
  if (!paper) return '';
  if (paper.abstract) {
    const clean = paper.abstract.trim();
    return clean.length > 260 ? `${clean.slice(0, 257).trimEnd()}...` : clean;
  }
  if (paper.userNote) {
    return paper.userNote;
  }
  return paper.title || '';
}

function extractRawMetaKeyList(raw) {
  if (!raw || typeof raw !== 'object') return [];
  const keys = [];
  if (raw.id != null && String(raw.id).trim()) keys.push(`id:${String(raw.id).trim().toLowerCase()}`);
  if (typeof raw.doi === 'string' && raw.doi.trim()) keys.push(`doi:${raw.doi.trim().toLowerCase()}`);
  if (typeof raw.title === 'string' && raw.title.trim()) keys.push(`title:${raw.title.trim().toLowerCase()}`);
  return keys;
}

function mapRagResultsToPapers(ragResults, rawRagPapers) {
  const metaByKey = new Map();
  if (Array.isArray(rawRagPapers)) {
    for (const raw of rawRagPapers) {
      if (!raw || typeof raw !== 'object') continue;
      const meta = {
        paperLink:
          (typeof raw.paperLink === 'string' && raw.paperLink.trim()) ||
          (typeof raw.url === 'string' && raw.url.trim()) ||
          (typeof raw.doi === 'string' && raw.doi.trim()) ||
          '',
        oaUrl: typeof raw.oaUrl === 'string' ? raw.oaUrl.trim() : '',
        journal: typeof raw.journal === 'string' ? raw.journal.trim() : '',
      };
      for (const key of extractRawMetaKeyList(raw)) {
        if (!metaByKey.has(key)) metaByKey.set(key, meta);
      }
    }
  }

  return (ragResults || []).map((r) => {
    const p = r.paper;
    let extra = null;
    for (const key of extractRawMetaKeyList(p)) {
      if (metaByKey.has(key)) {
        extra = metaByKey.get(key);
        break;
      }
    }
    const fallbackLink = p.url || p.doi || p.id || '';
    return {
      id: p.id,
      title: p.title || 'Saved Research Paper',
      doi: p.doi || '',
      paperLink: extra?.paperLink || fallbackLink,
      publicationYear: p.year || null,
      authors: p.authors || [],
      abstract: p.abstract || '',
      journal: extra?.journal || '',
      oaUrl: extra?.oaUrl || '',
      citedBy: typeof p.citedBy === 'number' ? p.citedBy : 0,
      topic: p.topic || '',
      tags: p.tags || [],
      userNote: p.userNote || '',
      sourceOrigin: 'rag_memory',
      ragScore: r.score,
      matchedKeywords: r.matchedKeywords || [],
    };
  });
}

function normalizeDedupKeys(paper) {
  const keys = [];
  const rawId = (paper.id || '').trim().toLowerCase().replace(/^https?:\/\/openalex\.org\//, '');
  if (rawId) keys.push(`id:${rawId}`);
  const rawDoi = (paper.doi || '').trim().toLowerCase().replace(/^https?:\/\/doi\.org\//, '');
  if (rawDoi) keys.push(`doi:${rawDoi}`);
  const rawTitle = (paper.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (rawTitle) keys.push(`title:${rawTitle}`);
  return keys;
}

function combineRagAndOpenAlexPapers(ragMappedPapers, openAlexPapers) {
  const combined = [];
  const seenIndexByKey = new Map();

  for (const ragPaper of ragMappedPapers || []) {
    const entry = { ...ragPaper, sourceOrigin: 'rag_memory' };
    const idx = combined.length;
    combined.push(entry);
    for (const k of normalizeDedupKeys(entry)) {
      seenIndexByKey.set(k, idx);
    }
  }

  for (const oaPaper of openAlexPapers || []) {
    const keys = normalizeDedupKeys(oaPaper);
    let existingIdx = -1;
    for (const k of keys) {
      if (seenIndexByKey.has(k)) {
        existingIdx = seenIndexByKey.get(k);
        break;
      }
    }
    if (existingIdx !== -1) {
      const existing = combined[existingIdx];
      combined[existingIdx] = {
        ...oaPaper,
        ...existing,
        publicationYear: existing.publicationYear || oaPaper.publicationYear || null,
        authors: existing.authors?.length ? existing.authors : oaPaper.authors || [],
        abstract: existing.abstract || oaPaper.abstract || '',
        oaUrl: existing.oaUrl || oaPaper.oaUrl || '',
        journal: existing.journal || oaPaper.journal || '',
        paperLink: existing.paperLink || oaPaper.paperLink || '',
        sourceOrigin: 'rag_memory',
      };
      continue;
    }
    const entry = { ...oaPaper, sourceOrigin: oaPaper.sourceOrigin || 'openalex' };
    const idx = combined.length;
    combined.push(entry);
    for (const k of keys) {
      seenIndexByKey.set(k, idx);
    }
  }

  return combined;
}

// ===== Research brief builder (feature 2) =======================================

const MAX_BRIEF_PAPERS = 30;
const VALID_PAPER_TYPES = new Set(['research_brief', 'literature_review', 'proposal']);
const BRIEF_SECTION_IDS = ['intro', 'lit_review', 'comparison', 'gaps', 'method'];
const BRIEF_HEADINGS = {
  en: {
    intro: 'Introduction',
    lit_review: 'Literature Review',
    comparison: 'Comparison',
    gaps: 'Research Gaps',
    method: 'Suggested Methodology',
  },
  ar: {
    intro: 'المقدمة',
    lit_review: 'مراجعة الأدبيات',
    comparison: 'المقارنة',
    gaps: 'الفجوات البحثية',
    method: 'المنهجية المقترحة',
  },
};
const PAPER_TYPE_NAMES = {
  en: { research_brief: 'Research brief', literature_review: 'Literature review', proposal: 'Research proposal' },
  ar: { research_brief: 'ملخص بحثي', literature_review: 'مراجعة أدبيات', proposal: 'مقترح بحثي' },
};

function cleanText(value, maxLen = 500) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, maxLen) : '';
}

/**
 * Validate and trim the papers of a BriefRequest. Keys P1..Pn follow input order.
 * @param {unknown[]} rawPapers
 * @returns {object[]}
 */
function sanitizeBriefPapers(rawPapers) {
  return (Array.isArray(rawPapers) ? rawPapers : [])
    .filter((p) => p && typeof p === 'object' && !Array.isArray(p))
    .map((p, i) => {
      const authors = Array.isArray(p.authors)
        ? p.authors.map((a) => cleanText(String(a ?? ''), 120)).filter(Boolean).slice(0, 50)
        : typeof p.authors === 'string'
        ? p.authors.split(/\s*[,;]\s*/).map((a) => cleanText(a, 120)).filter(Boolean).slice(0, 50)
        : [];
      const yearNum = Number(p.publicationYear ?? p.year);
      return {
        id: cleanText(String(p.id ?? ''), 300) || `paper-${i + 1}`,
        key: `P${i + 1}`,
        title: cleanText(p.title, 400) || 'Untitled paper',
        authors,
        publicationYear: Number.isFinite(yearNum) && yearNum >= 1000 && yearNum <= 2100 ? Math.trunc(yearNum) : null,
        abstract: typeof p.abstract === 'string' ? p.abstract.replace(/\s+/g, ' ').trim().slice(0, 1500) : '',
        doi: cleanText(p.doi, 200),
        paperLink: cleanText(p.paperLink, 500),
        journal: cleanText(p.journal, 200),
        claimText: cleanText(p.savedFrom?.claimText, 400),
      };
    });
}

function splitAuthorName(name) {
  const clean = cleanText(name, 120);
  if (!clean) return { last: '', given: [] };
  if (clean.includes(',')) {
    const [last, rest] = clean.split(/\s*,\s*/, 2);
    return { last, given: (rest || '').split(/\s+/).filter(Boolean) };
  }
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return { last: parts[0], given: [] };
  return { last: parts[parts.length - 1], given: parts.slice(0, -1) };
}

function apaAuthor(name) {
  const { last, given } = splitAuthorName(name);
  if (!last) return '';
  const initials = given.map((g) => `${g.charAt(0).toUpperCase()}.`).join(' ');
  return initials ? `${last}, ${initials}` : last;
}

function doiUrl(doi) {
  const clean = normalizePaperRef(doi);
  return clean && /^10\./.test(clean) ? `https://doi.org/${clean}` : '';
}

function formatApaReference(paper) {
  const names = paper.authors.map(apaAuthor).filter(Boolean);
  let authorPart = '';
  if (names.length === 1) authorPart = names[0];
  else if (names.length === 2) authorPart = `${names[0]}, & ${names[1]}`;
  else if (names.length > 2 && names.length <= 20) authorPart = `${names.slice(0, -1).join(', ')}, & ${names[names.length - 1]}`;
  else if (names.length > 20) authorPart = `${names.slice(0, 19).join(', ')}, ... ${names[names.length - 1]}`;
  const year = paper.publicationYear ? `(${paper.publicationYear})` : '(n.d.)';
  const title = paper.title.replace(/[.\s]+$/, '');
  const link = doiUrl(paper.doi) || (/^https?:\/\//i.test(paper.paperLink) ? paper.paperLink : '');
  const head = authorPart ? `${authorPart} ${year}. ${title}.` : `${title}. ${year}.`;
  return [head, paper.journal ? `${paper.journal.replace(/[.\s]+$/, '')}.` : '', link].filter(Boolean).join(' ');
}

function escapeBibtex(value) {
  return String(value || '')
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([{}&%$#_])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function formatBibtexEntry(paper) {
  const doi = normalizePaperRef(paper.doi);
  const url = doiUrl(paper.doi) || (/^https?:\/\//i.test(paper.paperLink) ? paper.paperLink : '');
  const authors = paper.authors
    .map((a) => {
      const { last, given } = splitAuthorName(a);
      return given.length ? `${last}, ${given.join(' ')}` : last;
    })
    .filter(Boolean)
    .map(escapeBibtex)
    .join(' and ');
  const fields = [
    ['title', `{${escapeBibtex(paper.title)}}`],
    authors ? ['author', authors] : null,
    paper.publicationYear ? ['year', String(paper.publicationYear)] : null,
    paper.journal ? ['journal', escapeBibtex(paper.journal)] : null,
    doi && /^10\./.test(doi) ? ['doi', escapeBibtex(doi)] : null,
    url ? ['url', url.replace(/[{}]/g, '')] : null,
  ].filter(Boolean);
  const type = paper.journal ? 'article' : 'misc';
  return `@${type}{${paper.key},\n${fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n')}\n}`;
}

/**
 * References are built by the server from paper metadata (never by the model),
 * so a reference can never be invented. Key P1..Pn follows input order.
 * @param {object[]} papers sanitized brief papers
 * @returns {Array<{ paperId: string, key: string, apa: string, bibtex: string }>}
 */
function buildBriefReferences(papers) {
  return sanitizeBriefPapersIfNeeded(papers).map((p) => ({
    paperId: p.id,
    key: p.key,
    apa: formatApaReference(p),
    bibtex: formatBibtexEntry(p),
  }));
}

function sanitizeBriefPapersIfNeeded(papers) {
  const list = Array.isArray(papers) ? papers : [];
  return list.every((p) => p && typeof p.key === 'string' && Array.isArray(p.authors))
    ? list
    : sanitizeBriefPapers(list);
}

function briefLang(language) {
  return language === 'ar' ? 'ar' : 'en';
}

function shortAuthors(paper, lang) {
  const names = paper.authors.map((a) => splitAuthorName(a).last).filter(Boolean);
  if (names.length === 0) return lang === 'ar' ? 'مؤلفون غير مذكورين' : 'Unknown authors';
  if (names.length === 1) return names[0];
  if (names.length === 2) return lang === 'ar' ? `${names[0]} و${names[1]}` : `${names[0]} & ${names[1]}`;
  return lang === 'ar' ? `${names[0]} وآخرون` : `${names[0]} et al.`;
}

function firstSentences(text, count = 2, maxLen = 420) {
  const sentences = splitAbstractSentences(text);
  const joined = sentences.slice(0, count).join(' ');
  return joined.length > maxLen ? `${joined.slice(0, maxLen - 3).trimEnd()}...` : joined;
}

function findSentence(text, re) {
  const sentence = splitAbstractSentences(text).find((s) => re.test(s)) || '';
  return sentence.length > 200 ? `${sentence.slice(0, 197).trimEnd()}...` : sentence;
}

/**
 * Deterministic brief from the papers alone (no model). Used when no model key is
 * configured or the model call / JSON parse fails.
 */
function buildTemplateBrief(rawPapers, { topic = '', researchQuestion = '', language = 'en', paperType = 'research_brief' } = {}) {
  const lang = briefLang(language);
  const type = VALID_PAPER_TYPES.has(paperType) ? paperType : 'research_brief';
  const papers = sanitizeBriefPapersIfNeeded(rawPapers);
  const H = BRIEF_HEADINGS[lang];
  const topicText = cleanText(topic, 300) || cleanText(researchQuestion, 300) || (lang === 'ar' ? 'الموضوع المختار' : 'the selected topic');
  const rq = cleanText(researchQuestion, 400);
  const n = papers.length;
  const range = n > 1 ? `[P1]–[P${n}]` : '[P1]';

  const intro =
    lang === 'ar'
      ? `يتناول هذا ${PAPER_TYPE_NAMES.ar[type]} موضوع "${topicText}"${rq ? `، انطلاقًا من السؤال البحثي: "${rq}"` : ''}. يعتمد على ${n} ${n === 1 ? 'ورقة مختارة' : 'أوراق مختارة'} ${range}، ويلخصها من المستخلصات المتاحة فقط، لذلك يجب الرجوع إلى النص الكامل لكل ورقة قبل الاعتماد عليها.`
      : `This ${PAPER_TYPE_NAMES.en[type].toLowerCase()} looks at ${topicText}${rq ? `, guided by the research question: "${rq}"` : ''}. It draws on ${n} selected paper${n === 1 ? '' : 's'} ${range} and summarizes them from their abstracts only, so check each paper's full text before relying on it.`;

  const litParagraphs = papers.map((p) => {
    const who = `${shortAuthors(p, lang)} (${p.publicationYear || (lang === 'ar' ? 'بدون تاريخ' : 'n.d.')})`;
    if (paperHasAbstract(p)) {
      return {
        text:
          lang === 'ar'
            ? `${who} [${p.key}]، "${p.title}": ${firstSentences(p.abstract)}`
            : `${who} [${p.key}], "${p.title}": ${firstSentences(p.abstract)}`,
        label: 'source_supported',
        paperIds: [p.id],
      };
    }
    return {
      text:
        lang === 'ar'
          ? `${who} [${p.key}]، "${p.title}": لا يتوفر مستخلص لهذه الورقة، لذلك لم يمكن تلخيصها. افتح الورقة للتحقق من محتواها.`
          : `${who} [${p.key}], "${p.title}": no abstract is available, so this paper could not be summarized. Open the paper to check its content.`,
      label: 'ai_interpretation',
      paperIds: [p.id],
    };
  });

  const dash = '—';
  const methodRe = /\b(we propose|we present|we develop|we introduce|we use|using|based on|method|approach|framework|model|this (?:study|paper|work))\b/i;
  const findingRe = /\b(results?|show|shows|showed|found|find|achiev|outperform|improv|conclud|demonstrat|reveal|indicat|suggest)/i;
  const table = {
    columns: lang === 'ar' ? ['الورقة', 'السنة', 'المنهج/التركيز', 'النتيجة الرئيسية'] : ['Paper', 'Year', 'Method/Focus', 'Key finding'],
    rows: papers.map((p) => [
      `[${p.key}] ${p.title.length > 80 ? `${p.title.slice(0, 77).trimEnd()}...` : p.title}`,
      p.publicationYear ? String(p.publicationYear) : dash,
      findSentence(p.abstract, methodRe) || dash,
      findSentence(p.abstract, findingRe) || dash,
    ]),
  };

  const gaps =
    lang === 'ar'
      ? `هذه الفجوات غير مثبتة في الأوراق، وهي أسئلة مفتوحة تحتاج إلى تحقق: (1) هل تصمد النتائج المذكورة في ${range} على بيانات أو ظروف غير التي دُرست؟ (2) كيف تقارن هذه الطرق ببعضها تحت تقييم موحد؟ (3) ما القيود التي تذكرها النصوص الكاملة، بما أن هذه المراجعة اعتمدت على المستخلصات فقط؟`
      : `These gaps are not established by the papers; they are open questions to check: (1) whether the results reported in ${range} hold on data or settings beyond those studied; (2) how the approaches compare under one common evaluation; (3) what limitations the full texts report, since only abstracts were reviewed here.`;
  const method =
    lang === 'ar'
      ? `نقطة بداية مقترحة: صُغ سؤالًا بحثيًا محددًا حول "${topicText}"، واختر مجموعة بيانات مناسبة، وأعد تنفيذ أقوى طريقة مرجعية من الأوراق المختارة، وقيّم النتائج بنفس المقاييس التي تذكرها. راجع النص الكامل لكل ورقة قبل اعتماد منهجها.`
      : `Suggested starting point: state a precise research question on ${topicText}, choose a suitable dataset, reproduce the strongest baseline among the selected papers, and evaluate it with the same metrics they report. Check each paper's full text before adopting its method.`;

  return {
    title:
      lang === 'ar'
        ? `${PAPER_TYPE_NAMES.ar[type]}: ${topicText}`
        : `${PAPER_TYPE_NAMES.en[type]}: ${topicText}`,
    paperType: type,
    language: lang,
    sections: [
      { id: 'intro', heading: H.intro, paragraphs: [{ text: intro, label: 'ai_interpretation', paperIds: [] }] },
      { id: 'lit_review', heading: H.lit_review, paragraphs: litParagraphs },
      {
        id: 'comparison',
        heading: H.comparison,
        paragraphs: [
          {
            text:
              lang === 'ar'
                ? 'خلايا الجدول مأخوذة من مستخلص كل ورقة؛ والشرطة (—) تعني أن المستخلص لا يذكر ذلك.'
                : "Table cells are taken from each paper's abstract; a dash (—) means the abstract does not state it.",
            label: 'ai_interpretation',
            paperIds: [],
          },
        ],
        table,
      },
      { id: 'gaps', heading: H.gaps, paragraphs: [{ text: gaps, label: 'unverified_hypothesis', paperIds: [] }] },
      { id: 'method', heading: H.method, paragraphs: [{ text: method, label: 'ai_recommendation', paperIds: [] }] },
    ],
    references: buildBriefReferences(papers),
    generatedBy: 'template',
  };
}

/**
 * Apply the server rules to a model-written brief:
 * labels normalized; gaps -> unverified_hypothesis; method -> ai_recommendation;
 * paperIds and [Pn] markers that are not in the input are removed; missing sections are
 * filled from the template; references are always rebuilt from metadata.
 * Throws when the model output has no usable sections (caller falls back to template).
 */
function normalizeBrief(raw, rawPapers, { topic = '', researchQuestion = '', language = 'en', paperType = 'research_brief' } = {}) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sections) || raw.sections.length === 0) {
    throw new Error('Brief JSON has no sections');
  }
  const lang = briefLang(language);
  const type = VALID_PAPER_TYPES.has(paperType) ? paperType : 'research_brief';
  const papers = sanitizeBriefPapersIfNeeded(rawPapers);
  const template = buildTemplateBrief(papers, { topic, researchQuestion, language: lang, paperType: type });

  const idByKey = new Map(papers.map((p) => [p.key.toLowerCase(), p.id]));
  const knownIds = new Map(papers.map((p) => [normalizePaperRef(p.id), p.id]));
  const resolveRef = (ref) => {
    const norm = normalizePaperRef(ref);
    if (!norm) return null;
    return idByKey.get(norm) || knownIds.get(norm) || null;
  };
  const paperById = new Map(papers.map((p) => [p.id, p]));

  const cleanCitations = (text) =>
    text.replace(/\[((?:P\d+)(?:\s*[,;]\s*P\d+)*)\]/gi, (_m, inner) => {
      const valid = inner
        .split(/\s*[,;]\s*/)
        .map((k) => k.toUpperCase())
        .filter((k) => idByKey.has(k.toLowerCase()));
      return valid.length ? `[${valid.join(', ')}]` : '';
    });

  const normalizeParagraph = (para, sectionId) => {
    const rawText = typeof para === 'string' ? para : para?.text;
    let text = typeof rawText === 'string' ? rawText.trim().slice(0, 4000) : '';
    if (!text) return null;
    text = cleanCitations(text).replace(/[ \t]{2,}/g, ' ').trim();
    const ids = new Set();
    for (const ref of Array.isArray(para?.paperIds) ? para.paperIds : []) {
      const id = resolveRef(ref);
      if (id) ids.add(id);
    }
    for (const m of text.matchAll(/P(\d+)/g)) {
      const id = idByKey.get(`p${m[1]}`);
      if (id && new RegExp(`\\[[^\\]]*\\bP${m[1]}\\b[^\\]]*\\]`).test(text)) ids.add(id);
    }
    const paperIds = [...ids];
    let label;
    if (sectionId === 'gaps') label = 'unverified_hypothesis';
    else if (sectionId === 'method') label = 'ai_recommendation';
    else {
      const canonical = canonicalLabel(para?.label);
      label = VALID_LABELS.has(canonical) ? canonical : 'source_supported';
      if (paperIds.length === 0) {
        // Nothing cited: it cannot be source-supported.
        if (label === 'source_supported') label = 'unverified_hypothesis';
      } else if (label === 'source_supported') {
        // Same rule as claims: the cited abstracts must actually contain the paragraph's content.
        const sourceTokens = contentTokenSet(
          paperIds.map((id) => `${paperById.get(id)?.title || ''} ${paperById.get(id)?.abstract || ''}`).join(' ')
        );
        const paraTokens = contentTokenSet(text);
        let overlap = 0;
        for (const tok of paraTokens) if (sourceTokens.has(tok)) overlap += 1;
        const support = paraTokens.size ? overlap / paraTokens.size : 0;
        if (support < SCORING_CONFIG.T_SUPPORT) label = 'ai_interpretation';
      }
    }
    return { text, label, paperIds };
  };

  const normalizeTable = (table) => {
    if (!table || typeof table !== 'object' || !Array.isArray(table.columns) || !Array.isArray(table.rows)) return null;
    const columns = table.columns.map((c) => cleanText(String(c ?? ''), 80)).filter(Boolean).slice(0, 8);
    if (columns.length === 0) return null;
    const rows = table.rows
      .filter(Array.isArray)
      .slice(0, MAX_BRIEF_PAPERS)
      .map((row) => {
        const cells = row.slice(0, columns.length).map((c) => cleanCitations(cleanText(String(c ?? ''), 300)));
        while (cells.length < columns.length) cells.push('—');
        return cells;
      });
    return rows.length ? { columns, rows } : null;
  };

  const rawById = new Map();
  for (const section of raw.sections) {
    if (!section || typeof section !== 'object') continue;
    const id = canonicalLabel(section.id);
    if (BRIEF_SECTION_IDS.includes(id) && !rawById.has(id)) rawById.set(id, section);
  }
  if (rawById.size === 0) throw new Error('Brief JSON has no known section ids');

  const sections = BRIEF_SECTION_IDS.map((id) => {
    const fallback = template.sections.find((s) => s.id === id);
    const section = rawById.get(id);
    if (!section) return fallback;
    const paragraphs = (Array.isArray(section.paragraphs) ? section.paragraphs : [])
      .slice(0, 40)
      .map((p) => normalizeParagraph(p, id))
      .filter(Boolean);
    const table = id === 'comparison' ? normalizeTable(section.table) || fallback.table : normalizeTable(section.table);
    if (paragraphs.length === 0 && !table) return fallback;
    const out = {
      id,
      heading: cleanText(section.heading, 120) || BRIEF_HEADINGS[lang][id],
      paragraphs,
    };
    if (table) out.table = table;
    return out;
  });

  return {
    title: cleanText(raw.title, 200) || template.title,
    paperType: type,
    language: lang,
    sections,
    references: buildBriefReferences(papers),
    generatedBy: 'model',
  };
}

function buildBriefPrompt(papers, { topic, researchQuestion, language, paperType, expertiseLevel }) {
  const lang = briefLang(language);
  const type = VALID_PAPER_TYPES.has(paperType) ? paperType : 'research_brief';
  const typeGuidance = {
    research_brief: 'A short research brief: 1 paragraph per section except the literature review.',
    literature_review: 'A literature review: the literature review section is the main part, grouped by theme.',
    proposal: 'A research proposal: give the research gaps and the suggested methodology the most detail.',
  }[type];
  const papersJson = JSON.stringify(
    papers.map((p) => ({
      key: p.key,
      paperId: p.id,
      title: p.title,
      authors: p.authors.slice(0, 6),
      year: p.publicationYear,
      journal: p.journal || undefined,
      abstract: p.abstract ? p.abstract.slice(0, 900) : '(no abstract available)',
      savedClaim: p.claimText || undefined,
    })),
    null,
    2
  );
  return `You are ResearchHub, an academic writing assistant. Draft a structured ${PAPER_TYPE_NAMES.en[type].toLowerCase()} in ${lang === 'ar' ? 'Arabic' : 'English'}.

Topic: ${cleanText(topic, 300) || '(not given)'}
Research question: ${cleanText(researchQuestion, 400) || '(not given)'}
Style: ${LEVEL_RULES[normalizeExpertiseLevel(expertiseLevel)]}
Document type: ${typeGuidance}

Selected papers (the ONLY sources you may use):
${papersJson}

Rules:
1. Use only the papers above. Never invent papers, authors, results or numbers. If an abstract is missing, do not describe that paper's findings.
2. Cite papers in the text with their keys in square brackets, for example [P1] or [P2, P3], and list the cited paperIds (or keys) in "paperIds".
3. Give each paragraph one "label": source_supported (stated in a cited abstract), ai_interpretation (your synthesis across papers), ai_recommendation (advice or a next step), unverified_hypothesis (not backed by the papers).
4. "gaps" paragraphs are unverified_hypothesis; "method" paragraphs are ai_recommendation.
5. The "comparison" section has a table with columns "Paper", "Year", "Method/Focus", "Key finding" and one row per paper; write "—" when the abstract does not say.
6. Do not write a reference list; the server builds it from the metadata.
7. Output ONLY valid JSON, no Markdown fences, in exactly this shape:
{
  "title": "...",
  "sections": [
    { "id": "intro", "heading": "...", "paragraphs": [{ "text": "... [P1] ...", "label": "source_supported", "paperIds": ["P1"] }] },
    { "id": "lit_review", "heading": "...", "paragraphs": [] },
    { "id": "comparison", "heading": "...", "paragraphs": [], "table": { "columns": ["Paper", "Year", "Method/Focus", "Key finding"], "rows": [["[P1] ...", "2024", "...", "..."]] } },
    { "id": "gaps", "heading": "...", "paragraphs": [] },
    { "id": "method", "heading": "...", "paragraphs": [] }
  ]
}`;
}

function resolveModelProvider(requestedModel, customApiKey) {
  const model = typeof requestedModel === 'string' ? requestedModel.trim() : '';
  const key = typeof customApiKey === 'string' ? customApiKey.trim() : '';
  const wantsOpenRouter =
    (model && (model.includes('/') || model.includes(':free') || model.startsWith('openrouter'))) ||
    /^sk-or-/i.test(key);
  if (wantsOpenRouter) {
    const orKey = key || OPENROUTER_API_KEY;
    return orKey ? { provider: 'openrouter', key: orKey, model: model.includes('/') || model.includes(':free') ? model : 'openrouter/free' } : null;
  }
  const geminiKey = key || GEMINI_API_KEY;
  if (geminiKey) return { provider: 'gemini', key: geminiKey, model: /^gemini/i.test(model) ? model : 'gemini-2.5-flash' };
  if (OPENROUTER_API_KEY) return { provider: 'openrouter', key: OPENROUTER_API_KEY, model: 'openrouter/free' };
  return null;
}

/**
 * Non-streaming model call that returns the raw text (used by /api/brief).
 * Throws on any failure; the caller falls back to the template brief.
 */
async function callModelText(prompt, { requestedModel, customApiKey, timeoutMs = 45000 } = {}) {
  const target = resolveModelProvider(requestedModel, customApiKey);
  if (!target) {
    const err = new Error('No model API key configured');
    err.code = 'NO_MODEL_KEY';
    throw err;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (target.provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${target.model}:generateContent?key=${encodeURIComponent(target.key)}`;
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': target.key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.3 },
        }),
      });
      if (!res.ok) throw new Error(`Gemini error ${res.status}`);
      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      return parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
    }
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${target.key}`,
        'HTTP-Referer': 'http://localhost:3000',
        'X-Title': 'Proof Point Research Hub',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: target.model,
        stream: false,
        messages: [
          { role: 'system', content: 'You write structured academic drafts as strict JSON and cite only the papers you are given.' },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenRouter error ${res.status}`);
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content : '';
  } finally {
    clearTimeout(timer);
  }
}

function parseBriefJson(text) {
  if (!text || typeof text !== 'string') return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  const candidate = fenced ? fenced[1] : text;
  try {
    return JSON.parse(candidate.trim());
  } catch {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first === -1 || last <= first) return null;
    try {
      return JSON.parse(candidate.slice(first, last + 1));
    } catch {
      return null;
    }
  }
}

/**
 * Build a ResearchBrief for a BriefRequest. Never throws for model problems.
 * @returns {Promise<{ status: number, body: object }>}
 */
async function generateResearchBrief(body) {
  const rawPapers = Array.isArray(body?.papers) ? body.papers : null;
  if (!rawPapers || rawPapers.length === 0) {
    return { status: 400, body: { error: 'papers must be a non-empty array' } };
  }
  if (rawPapers.length > MAX_BRIEF_PAPERS) {
    return { status: 400, body: { error: `At most ${MAX_BRIEF_PAPERS} papers are allowed` } };
  }
  const papers = sanitizeBriefPapers(rawPapers);
  if (papers.length === 0) {
    return { status: 400, body: { error: 'papers must contain paper objects' } };
  }
  const options = {
    topic: cleanText(body.topic, 300),
    researchQuestion: cleanText(body.researchQuestion, 400),
    language: briefLang(body.language),
    paperType: VALID_PAPER_TYPES.has(body.paperType) ? body.paperType : 'research_brief',
    expertiseLevel: normalizeExpertiseLevel(body.expertiseLevel),
  };

  try {
    const prompt = buildBriefPrompt(papers, options);
    const text = await callModelText(prompt, { requestedModel: body.model, customApiKey: body.apiKey });
    const parsed = parseBriefJson(text);
    return { status: 200, body: normalizeBrief(parsed, papers, options) };
  } catch (err) {
    console.warn(`[BRIEF] Using template brief: ${err?.message || err}`);
    return { status: 200, body: buildTemplateBrief(papers, options) };
  }
}

const VALID_FEEDBACK_REASONS = new Set(['not_relevant', 'wrong_citation', 'too_complex', 'too_simple', 'other']);

async function handleRequest(req, res) {
  // Enable CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, X-Requested-With');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  // On Vercel the rewrite to /api/index.mjs can replace req.url, so recover the original path
  let rawPath = parsedUrl.pathname;
  if (rawPath.toLowerCase() === '/api/index.mjs' && parsedUrl.searchParams.has('__path')) {
    rawPath = '/' + parsedUrl.searchParams.get('__path');
  }
  let pathname = rawPath.toLowerCase().replace(/\/{2,}/g, '/');
  pathname = pathname.replace(/^(\/api)+(?=\/api\/)/, ''); // /api/api/chat/ask -> /api/chat/ask
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, ''); // drop trailing slash

  // Root / Health check endpoint
  if (req.method === 'GET' && (pathname === '/' || pathname === '/api' || pathname === '/api/' || pathname === '/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'online',
        service: 'Research Paper Discovery Hub API Backend',
        version: '1.0.0',
        environment: process.env.VERCEL ? 'vercel-serverless' : 'standalone-node',
        endpoints: {
          models: '/api/chat/models',
          ask: '/api/chat/ask',
          askStream: '/api/chat/ask-stream',
          ragIndex: '/api/rag/index',
          brief: '/api/brief',
          feedback: '/api/feedback',
        },
        providers: {
          gemini: !!GEMINI_API_KEY,
          openRouter: !!OPENROUTER_API_KEY,
          openAlex: !!OPENALEX_API_KEY,
        },
      })
    );
    return;
  }

  // RAG Paper Indexing endpoint (keyword extraction, summary, optional Gemini embedding)
  if (
    req.method === 'POST' &&
    (pathname === '/api/rag/index' || pathname === '/rag/index')
  ) {
    const rawBody = await readRequestBody(req);
    let parsedBody = {};
    try {
      parsedBody = JSON.parse(rawBody || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }

    const { paper, apiKey } = parsedBody || {};
    const isValidObj = paper && typeof paper === 'object' && !Array.isArray(paper);
    const hasTitle = typeof paper?.title === 'string' && paper.title.trim().length > 0;
    const hasAbstract = typeof paper?.abstract === 'string' && paper.abstract.trim().length > 0;
    if (!isValidObj || (!hasTitle && !hasAbstract)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'paper with title or abstract is required' }));
      return;
    }

    const sanitized = sanitizeRagPapers([paper], 1)[0];
    if (!sanitized) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'paper with title or abstract is required' }));
      return;
    }

    const keywords = extractPaperKeywords(sanitized, 8);
    const summary = buildRagPaperSummary(sanitized);
    const textToEmbed = [
      sanitized.title,
      sanitized.topic,
      sanitized.tags.join(', '),
      sanitized.abstract,
      sanitized.userNote,
    ]
      .filter(Boolean)
      .join('\n');
    const effectiveKey =
      typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : GEMINI_API_KEY;
    const embedding = await computeTextEmbedding(textToEmbed, effectiveKey);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: sanitized.id,
        keywords,
        summary,
        embedding,
        embeddingModel: embedding ? 'gemini-embedding-001' : null,
      })
    );
    return;
  }

  // Health / Models check & discovery
  if (
    req.method === 'GET' &&
    (pathname === '/api/chat/models' || pathname === '/chat/models')
  ) {
    const shouldRefresh = parsedUrl.searchParams.get('refresh') === 'true';
    const openRouterModels = await fetchOpenRouterModels(OPENROUTER_API_KEY, shouldRefresh);
    const geminiModels = CANDIDATE_MODELS.map((id) => ({
      id,
      name: id,
      provider: 'gemini',
      isFree: false,
      description: `Google Gemini official model (${id})`,
      ...getModelThinkingCapabilities(id),
    }));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'ok',
        currentModel: PRIMARY_MODEL,
        openRouterConnected: !!OPENROUTER_API_KEY,
        openRouterModels,
        geminiModels,
        defaultModel: OPENROUTER_API_KEY ? 'openrouter/free' : PRIMARY_MODEL,
      })
    );
    return;
  }

  // Research brief builder (feature 2)
  if (req.method === 'POST' && (pathname === '/api/brief' || pathname === '/brief')) {
    const rawBody = await readRequestBody(req);
    let parsedBody;
    try {
      parsedBody = JSON.parse(rawBody || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }
    if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }
    const result = await generateResearchBrief(parsedBody);
    res.writeHead(result.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result.body));
    return;
  }

  // Answer feedback (feature 6): anonymous counts only, no message text or personal data
  if (req.method === 'POST' && (pathname === '/api/feedback' || pathname === '/feedback')) {
    const rawBody = await readRequestBody(req);
    let parsedBody;
    try {
      parsedBody = JSON.parse(rawBody || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }
    const rating = parsedBody?.rating === 'up' || parsedBody?.rating === 'down' ? parsedBody.rating : null;
    const reason = VALID_FEEDBACK_REASONS.has(parsedBody?.reason) ? parsedBody.reason : null;
    const flaggedCount = Array.isArray(parsedBody?.flaggedPaperIds)
      ? Math.min(parsedBody.flaggedPaperIds.length, 100)
      : 0;
    if (!rating && !reason && flaggedCount === 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'rating, reason or flaggedPaperIds is required' }));
      return;
    }
    console.log(`[FEEDBACK] ${JSON.stringify({ rating, reason, flaggedCount })}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // Ask Streaming or Standard Endpoint
  if (
    req.method === 'POST' &&
    (pathname === '/api/chat/ask' ||
      pathname === '/chat/ask' ||
      pathname === '/api/chat/ask-stream' ||
      pathname === '/chat/ask-stream')
  ) {
    const processBody = async (body) => {
      let papers = [];
      let scoredCandidates = [];
      let answerConfidence = null;
      let userMessage = '';
      let language = 'auto';
      let userPreferencesForConfidence = null;
      const reqAbortController = new AbortController();
      try {
        let parsedBody = {};
        try {
          parsedBody = JSON.parse(body || '{}');
        } catch {
          parsedBody = { userMessage: body };
        }
        userMessage = parsedBody.userMessage || '';
        language = parsedBody.language || 'auto';
        const {
          chatSummary,
          recentHistory,
          model: requestedModel,
          apiKey: customApiKey,
          attachments = [],
          guestSessionId,
          userPreferences,
          ragPapers,
          mode,
          thinkingLevel: rawThinkingLevel,
          excludedPaperIds,
        } = parsedBody;
        const thinkingLevel = normalizeThinkingLevel(rawThinkingLevel);
        userPreferencesForConfidence = userPreferences || null;
        if (!userMessage && (!attachments || attachments.length === 0)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'userMessage or attachments is required' }));
          return;
        }

        console.log(`User query [Streaming]: "${userMessage}" (${attachments.length} attachments, Requested Model: ${requestedModel || 'default'})`);

        res.on('close', () => {
          if (!res.writableEnded) {
            console.log(`[CLIENT CANCELLED]: Request aborted by user for query: "${userMessage}". Aborting AI stream and OpenAlex immediately!`);
            reqAbortController.abort();
          }
        });

        // Set SSE response headers immediately
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept',
        });
        if (typeof res.flushHeaders === 'function') {
          res.flushHeaders();
        }

        // ---- Guardrails: reply with a fixed message, no retrieval and no model call ----
        const sendFixedReply = (text, extra = {}) => {
          const tokens = Math.round(text.length / 3.6);
          res.write(`data: ${JSON.stringify({ type: 'chunk', text })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              type: 'done',
              answer: text,
              claims: [],
              updatedSummary: chatSummary || '',
              usage: { promptTokens: 0, completionTokens: tokens, thinkingTokens: 0, totalTokens: tokens },
              ...(extra && typeof extra === 'object' ? extra : {}),
            })}\n\n`
          );
          res.end();
        };

        const guard = checkRequestGuard(userMessage, language, attachments);
        if (guard) {
          console.log(`[GUARD] "${guard.category}" reply for query: "${userMessage}"`);
          sendFixedReply(guard.text);
          return;
        }

        // Short-format requests ("exactly two sentences") are buffered so they can be validated
        const sentenceLimit = detectSentenceLimit(userMessage);
        let suppressChunks = Boolean(sentenceLimit);
        const emitChunk = (chunk) => {
          if (suppressChunks) return;
          if (!res.destroyed && !res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type: 'chunk', text: chunk })}\n\n`);
          }
        };
        const emitThought = (thought) => {
          if (!res.destroyed && !res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type: 'thought', text: thought })}\n\n`);
          }
        };

        // Check if conversational or needs research papers
        const isConversational =
          /^(hi|hello|hey|ازيك|إزيك|مرحبا|اهلا|أهلا|صباح الخير|مساء الخير|مين انت|شكرا|سلام)(?:\b|\s|$|[.,!؟])/i.test(
            userMessage.trim()
          );
        const planningRequested = isPlanningIntent(userMessage, mode);
        const rawRagList = Array.isArray(ragPapers) ? ragPapers : [];
        const sanitizedRag = sanitizeRagPapers(rawRagList, 200);
        const effectiveGeminiKey =
          typeof customApiKey === 'string' && customApiKey.trim()
            ? customApiKey.trim()
            : GEMINI_API_KEY;

        let ragResults = [];
        let ragGraphSummary = null;
        if (
          (!isConversational || planningRequested) &&
          userPreferences?.enableRagMemory !== false &&
          sanitizedRag.length > 0
        ) {
          const hasPaperEmbeddings = sanitizedRag.some(
            (p) => Array.isArray(p.embedding) && p.embedding.length > 0
          );
          const queryEmbedding = hasPaperEmbeddings
            ? await computeTextEmbedding(userMessage, effectiveGeminiKey)
            : null;
          const ragOut = retrieveFromRagMemory(userMessage, {
            guestSessionId: guestSessionId || 'default',
            papers: sanitizedRag,
            preferences: userPreferences,
            queryEmbedding,
            topK: planningRequested ? 8 : 5,
            mode,
          });
          ragResults = ragOut.results;
          ragGraphSummary = ragOut.graphSummary;
          console.log(
            `RAG Memory retrieved ${ragResults.length} saved papers (planning=${planningRequested}).`
          );
        }

        let openAlexPapers = [];
        if (!isConversational) {
          openAlexPapers = await searchOpenAlex(
            userMessage,
            reqAbortController.signal,
            userPreferences
          );
          if (reqAbortController.signal.aborted) {
            console.log('Query aborted during OpenAlex search.');
            return;
          }
          console.log(`Found ${openAlexPapers.length} papers on OpenAlex.`);
        }

        if (reqAbortController.signal.aborted) return;

        const ragMappedPapers = mapRagResultsToPapers(ragResults, rawRagList);
        const combinedPapers = combineRagAndOpenAlexPapers(ragMappedPapers, openAlexPapers);

        // Feature 9: absolute relevance for every candidate (RAG papers included, same formula),
        // then drop papers the user flagged, drop everything below T_KEEP, keep the top K.
        const scoredPapers =
          combinedPapers.length > 0
            ? await scorePapers(userMessage, combinedPapers, effectiveGeminiKey)
            : [];
        if (reqAbortController.signal.aborted) return;
        const selection = selectPapersForPrompt(scoredPapers, {
          excludedPaperIds,
          topK: planningRequested ? SCORING_CONFIG.TOP_K_PLANNING : SCORING_CONFIG.TOP_K,
        });
        scoredCandidates = selection.candidates;
        papers = selection.kept;
        console.log(
          `Relevance scoring: ${scoredPapers.length} candidates, ${selection.excludedCount} excluded by feedback, ${papers.length} kept (>= ${SCORING_CONFIG.T_KEEP}). Scores: ${selection.candidates
            .slice(0, 8)
            .map((p) => `${p.relevance}(${p.relevanceBreakdown?.scoreMethod})`)
            .join(', ')}`
        );

        // First message of a chat, nothing retrieved: say so instead of answering from memory
        const hasContext = Boolean(chatSummary) || (Array.isArray(recentHistory) && recentHistory.length > 0);
        const canGuardEmptyEvidence = !isConversational && attachments.length === 0 && !hasContext;
        if (canGuardEmptyEvidence && scoredCandidates.length === 0) {
          console.log(`[GUARD] no_papers reply for query: "${userMessage}"`);
          sendFixedReply(guardMessage('no_papers', userMessage, language), {
            answerConfidence: { level: 'none', reasons: ['no_papers'], topScores: [] },
          });
          return;
        }

        answerConfidence = isConversational
          ? null
          : computeAnswerConfidence({
              papers,
              claims: null,
              userMessage,
              prefs: userPreferences,
              allScoredPapers: scoredCandidates,
            });

        // Feature 8, condition 2: papers were found, but none is relevant enough
        if (canGuardEmptyEvidence && papers.length === 0) {
          console.log(`[GUARD] not_sure reply for query: "${userMessage}"`);
          sendFixedReply(
            buildNotSureReply(userMessage, language, answerConfidence?.possiblyRelated || []),
            { answerConfidence }
          );
          return;
        }

        // Send paper count event if papers retrieved
        if (papers.length > 0) {
          res.write(
            `data: ${JSON.stringify({ type: 'papers', count: papers.length, retrieved: scoredCandidates.length })}\n\n`
          );
        }

        // Saved papers that were flagged or fell below T_KEEP must not reach the prompt either.
        const keptPaperIds = new Set(papers.map((p) => p.id));
        const promptRagResults = ragResults.filter((r) => keptPaperIds.has(r?.paper?.id));

        const streamPayload = {
          userMessage,
          language,
          papers,
          chatSummary,
          recentHistory,
          customApiKey,
          signal: reqAbortController.signal,
          attachments,
          userPreferences,
          ragResults: promptRagResults,
          graphSummary: ragGraphSummary,
          isPlanning: planningRequested,
          thinkingLevel,
          answerConfidence,
        };

        // Determine provider (OpenRouter or Google Gemini)
        const isOpenRouterTarget =
          (requestedModel && (requestedModel.includes('/') || requestedModel.includes(':free') || requestedModel.startsWith('openrouter'))) ||
          (!GEMINI_API_KEY && OPENROUTER_API_KEY);

        let generated = null;

        if (isOpenRouterTarget) {
          try {
            console.log(`Routing stream request to OpenRouter (Model: ${requestedModel || 'openrouter/free'})...`);
            generated = await callOpenRouterStream(
              { ...streamPayload, requestedModel: requestedModel || 'openrouter/free' },
              emitChunk,
              emitThought
            );
          } catch (openRouterErr) {
            if (openRouterErr.name === 'AbortError' || reqAbortController.signal.aborted) throw openRouterErr;
            console.warn('OpenRouter primary stream error:', openRouterErr.message);
            if (GEMINI_API_KEY) {
              console.log('Attempting fallback stream with Gemini candidate models...');
              generated = await callGeminiStream(
                { ...streamPayload, requestedModel: PRIMARY_MODEL },
                emitChunk,
                emitThought
              );
            } else {
              throw openRouterErr;
            }
          }
        } else {
          // Primary is Gemini, with automatic graceful fallback to OpenRouter free router if 402/429 occurs!
          try {
            console.log(`Routing stream request to Google Gemini (Model: ${requestedModel || PRIMARY_MODEL})...`);
            generated = await callGeminiStream(
              { ...streamPayload, requestedModel },
              emitChunk,
              emitThought
            );
          } catch (geminiErr) {
            if (geminiErr.name === 'AbortError' || reqAbortController.signal.aborted) throw geminiErr;
            if (OPENROUTER_API_KEY && (geminiErr.status === 402 || geminiErr.status === 429)) {
              console.log(`Gemini status ${geminiErr.status}. Switching seamlessly to OpenRouter Free Model...`);
              if (!res.destroyed && !res.writableEnded) {
                res.write(
                  `data: ${JSON.stringify({
                    type: 'chunk',
                    text: '> 💡 *تبديل تلقائي وسلس إلى موديل OpenRouter المجاني لتجاوز حصة Google AI Studio...*\n\n',
                  })}\n\n`
                );
              }
              generated = await callOpenRouterStream(
                { ...streamPayload, requestedModel: 'openrouter/free' },
                emitChunk,
                emitThought
              );
            } else {
              throw geminiErr;
            }
          }
        }

        if (res.destroyed || res.writableEnded) {
          console.log('Client disconnected before stream completed.');
          return;
        }

        // Final-output validation (Fix Log 5 & 6)
        generated.answer = cleanFinalAnswer(generated.answer);
        if (sentenceLimit) {
          generated.answer = enforceSentenceLimit(generated.answer, sentenceLimit);
          suppressChunks = false;
          emitChunk(generated.answer);
        }

        // Ground and map claims against the retrieved papers (labels and states decided here)
        const finalClaims = buildFinalClaims(
          generated?.claims,
          papers,
          userMessage,
          language
        );
        // Feature 8, conditions 4-6: recompute with the final claims
        const finalConfidence = answerConfidence
          ? computeAnswerConfidence({
              papers,
              claims: finalClaims,
              userMessage,
              prefs: userPreferences,
              allScoredPapers: scoredCandidates,
            })
          : undefined;

        // Send completion event
        if (!res.destroyed && !res.writableEnded) {
          res.write(
            `data: ${JSON.stringify({
              type: 'done',
              answer: generated.answer,
              claims: finalClaims,
              updatedSummary: generated.updatedSummary || '',
              thought: generated.thought,
              usage: generated.usage,
              answerConfidence: finalConfidence,
            })}\n\n`
          );
          res.end();
          console.log('Stream completed successfully!');
        }
      } catch (err) {
        if (err.name === 'AbortError' || reqAbortController.signal.aborted || res.destroyed || res.writableEnded) {
          console.log(`[ABORTED]: Request cleanly terminated for query "${userMessage}".`);
          return;
        }

        console.error('Server streaming error:', err);
        const isPrepayDepleted =
          err.status === 402 ||
          err.message?.includes('402') ||
          err.message?.includes('prepayment credits are depleted');
        const isRateLimit =
          err.status === 429 ||
          err.message?.includes('429') ||
          err.message?.includes('RESOURCE_EXHAUSTED') ||
          err.message?.includes('quota');

        if (res.destroyed || res.writableEnded) return;

        if (isPrepayDepleted) {
          res.write(
            `data: ${JSON.stringify({
              type: 'error',
              status: 402,
              error: 'PREPAYMENT_DEPLETED',
              message:
                'حساب Google AI Studio يطلب شحن رصيد مسبق الدفع (HTTP 402 Prepayment Required). عند تفعيل الـ Paid Plan في Google AI Studio، يجب شحن رصيد مسبق (Prepay Balance) عبر https://ai.studio/projects أو ربط حساب فوترة نشط.',
            })}\n\n`
          );
          res.end();
          return;
        }

        if (isRateLimit) {
          res.write(
            `data: ${JSON.stringify({
              type: 'error',
              status: 429,
              error: 'RATE_LIMIT_EXCEEDED',
              message:
                'تم تجاوز معدل الطلبات لـ Gemini API (Rate Limit 429). يرجى الانتظار بضع ثوانٍ.',
            })}\n\n`
          );
          res.end();
          return;
        }

        // Graceful Fallback: If OpenAlex papers exist and error was transient network/server error
        if (papers && papers.length > 0) {
          console.log(`Synthesizing answer from ${papers.length} OpenAlex papers due to model server issue...`);
          const fallback = synthesizeFromOpenAlex(papers, userMessage, language, false);

          // Stream answer in realistic chunk increments
          const words = fallback.answer.split(' ');
          for (let i = 0; i < words.length; i += 4) {
            const chunk = words.slice(i, i + 4).join(' ') + ' ';
            if (!res.destroyed && !res.writableEnded) {
              res.write(`data: ${JSON.stringify({ type: 'chunk', text: chunk })}\n\n`);
            }
          }

          const fallbackClaims = buildFinalClaims(fallback.claims, papers, userMessage, language);
          const fallbackConfidence = computeAnswerConfidence({
            papers,
            claims: fallbackClaims,
            userMessage,
            prefs: userPreferencesForConfidence,
            allScoredPapers: scoredCandidates,
          });
          if (!res.destroyed && !res.writableEnded) {
            res.write(
              `data: ${JSON.stringify({
                type: 'done',
                answer: fallback.answer,
                claims: fallbackClaims,
                updatedSummary: fallback.updatedSummary,
                answerConfidence: fallbackConfidence,
                usage: {
                  promptTokens: Math.round(userMessage.length / 3.6) + 210,
                  completionTokens: Math.round(fallback.answer.length / 3.6),
                  thinkingTokens: 0,
                  totalTokens: Math.round((userMessage.length + fallback.answer.length) / 3.6) + 210,
                },
              })}\n\n`
            );
            res.end();
            console.log('Stream completed with OpenAlex literature synthesis.');
            return;
          }
        }

        res.write(
          `data: ${JSON.stringify({
            type: 'error',
            status: 500,
            error: 'INTERNAL_ERROR',
            message: err.message,
          })}\n\n`
        );
        res.end();
      }
    };

    const rawBody = await readRequestBody(req);
    await processBody(rawBody);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found', method: req.method, path: pathname, url: req.url }));
}

const server = http.createServer(handleRequest);

const isVercel = Boolean(process.env.VERCEL);
const isMainModule =
  Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (!isVercel && process.env.NODE_ENV !== 'test' && isMainModule) {
  server.listen(PORT, async () => {
    console.log(`ResearchHub API backend listening on http://localhost:${PORT}`);
    console.log(`Google Gemini Key: ${GEMINI_API_KEY ? 'Yes (' + GEMINI_API_KEY.slice(0, 6) + '...)' : 'No'}`);
    console.log(`OpenRouter Key: ${OPENROUTER_API_KEY ? 'Yes (' + OPENROUTER_API_KEY.slice(0, 10) + '...)' : 'No'}`);
    if (OPENROUTER_API_KEY) {
      fetchOpenRouterModels(OPENROUTER_API_KEY).catch((e) => console.warn('Init models fetch warning:', e.message));
    }
  });
}

export default handleRequest;
export {
  handleRequest,
  buildFinalClaims,
  buildPrompt,
  searchOpenAlex,
  fetchOpenAlexSingle,
  SCORING_CONFIG,
  extractQueryTerms,
  selectPapersForPrompt,
  clearScoringCache,
  createEvidenceItem,
  selectSupportingSentence,
  normalizeClaimLabel,
  computeClaimEvidenceState,
  computeAnswerConfidence,
  buildNotSureReply,
  GUARD_MESSAGES,
  LEVEL_RULES,
  normalizeExpertiseLevel,
  formatAnswerStylePromptSection,
  synthesizeFromOpenAlex,
  buildBriefReferences,
  normalizeBrief,
  buildTemplateBrief,
  buildBriefPrompt,
  generateResearchBrief,
  normalizeThinkingLevel,
  buildGeminiThinkingConfig,
  buildOpenRouterReasoning,
  getModelThinkingCapabilities,
  cleanFinalAnswer,
};
