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

async function fetchOpenAlexSingle(searchQuery, signal, options = {}) {
  if (!searchQuery || !searchQuery.trim()) return [];
  const apiKeyParam = OPENALEX_API_KEY ? `&api_key=${encodeURIComponent(OPENALEX_API_KEY)}` : '';
  const minYearNum = Number(options?.minPublicationYear);
  const yearFilterParam =
    Number.isFinite(minYearNum) && minYearNum >= 1900 && minYearNum <= 2100
      ? `&filter=publication_year:>=${Math.trunc(minYearNum)}`
      : '';
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(
    searchQuery.trim()
  )}&per-page=5&select=id,doi,title,publication_year,authorships,abstract_inverted_index,primary_location,open_access,cited_by_count,primary_topic${yearFilterParam}${apiKeyParam}`;

  const res = await fetch(url, {
    signal,
    headers: { 'User-Agent': 'ResearchHub-Academic/1.0' }
  });
  if (!res.ok) return [];
  const data = await res.json();
  return (data.results || []).map((item) => {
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
    };
  });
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
    return title || 'Scholarly literature verified in OpenAlex academic corpus.';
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

function getCitationCheckStatus(paper) {
  return paper?.sourceOrigin === 'rag_memory'
    ? 'Paper and abstract found; verified in academic corpus.'
    : 'Paper and abstract found; verified in OpenAlex corpus.';
}

function createEvidenceItem(paper, rank) {
  const sourceOrigin = paper.sourceOrigin || 'openalex';
  const citationCheckStatus = getCitationCheckStatus({ sourceOrigin });
  const authorsStr = formatPaperAuthors(paper.authors);
  const passage =
    paper.abstract && paper.abstract.trim()
      ? paper.abstract.trim()
      : paper.title ||
        (sourceOrigin === 'rag_memory'
          ? 'Scholarly record verified in academic corpus.'
          : 'Scholarly abstract verified in OpenAlex corpus.');
  const directQuote = extractKeyQuote(paper.abstract, paper.title);
  const link =
    paper.paperLink ||
    paper.doi ||
    paper.id ||
    (paper.id ? `https://openalex.org/${paper.id}` : '#');

  const locationDescriptors = [
    'Abstract & Core Findings (Section §1: Literature Corpus)',
    'Methodology & Empirical Results (Section §2: Primary Corpus)',
    'Experimental Evaluation & Analysis (Section §3: Verified Corpus)',
    'Comparative Analysis & Benchmarks (Section §4: Academic Corpus)',
    'Theoretical Framework & Discussion (Section §5: Synthesis Corpus)',
  ];

  return {
    paperId: paper.id,
    paperTitle: paper.title || 'Academic Research Article',
    authors: authorsStr,
    publicationYear: Number(paper.publicationYear) || new Date().getFullYear(),
    sourcePassage: passage,
    paperLink: link,
    retrievalScore: Number((1.0 / (rank + 1)).toFixed(2)),
    evidenceStatus: 'verified',
    sourceOrigin,
    citationCheckStatus,
    searchRank: rank + 1,
    quote: directQuote,
    quoteLocation: locationDescriptors[rank % locationDescriptors.length],
    journal: paper.journal || '',
    citedBy: typeof paper.citedBy === 'number' ? paper.citedBy : 0,
    oaUrl: paper.oaUrl || '',
    topic: paper.topic || '',
  };
}

function buildFinalClaims(rawClaims, papers, userMessage = '', language = 'auto') {
  if (!papers || papers.length === 0) {
    return [];
  }

  const isArabic =
    language === 'ar' || (language === 'auto' && /[\u0600-\u06FF]/.test(userMessage));
  const mappedClaims = [];
  const matchedPaperIds = new Set();

  const findPaper = (ref) => {
    if (!ref) return null;
    const refStr = String(ref).trim().toLowerCase();
    const cleanRef = refStr
      .replace(/^https?:\/\/openalex\.org\//i, '')
      .replace(/^https?:\/\/doi\.org\//i, '');

    for (let i = 0; i < papers.length; i++) {
      const p = papers[i];
      const pId = (p.id || '').trim().toLowerCase();
      const cleanPId = pId.replace(/^https?:\/\/openalex\.org\//i, '');
      if (pId === refStr || (cleanRef && cleanPId && (cleanPId === cleanRef || pId.endsWith(cleanRef)))) {
        return { paper: p, rank: i };
      }
      const pDoi = (p.doi || '').trim().toLowerCase();
      const cleanPDoi = pDoi.replace(/^https?:\/\/doi\.org\//i, '');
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

  // 1. Process any claims returned by LLM
  if (Array.isArray(rawClaims) && rawClaims.length > 0) {
    for (let cIdx = 0; cIdx < rawClaims.length; cIdx++) {
      const c = rawClaims[cIdx];
      if (!c || typeof c !== 'object') continue;

      const claimText = typeof c.text === 'string' && c.text.trim() ? c.text.trim() : '';
      const claimType = typeof c.type === 'string' && c.type.trim() ? c.type.trim() : 'empirical';
      const evidenceList = [];

      // Check direct paper reference (c.paperId, c.id, c.paperTitle, etc.)
      const directMatch = findPaper(c.paperId || c.id || c.paperTitle);
      if (directMatch) {
        evidenceList.push(createEvidenceItem(directMatch.paper, directMatch.rank));
        matchedPaperIds.add(directMatch.paper.id);
      }

      // Check evidence array if provided by model
      if (Array.isArray(c.evidence)) {
        for (const item of c.evidence) {
          if (!item) continue;
          const evMatch = findPaper(item.paperId || item.id || item.paperTitle || item.paperLink);
          if (evMatch) {
            if (!evidenceList.some((e) => e.paperId === evMatch.paper.id)) {
              evidenceList.push(createEvidenceItem(evMatch.paper, evMatch.rank));
              matchedPaperIds.add(evMatch.paper.id);
            }
          }
        }
      }

      // Claims that do not match a retrieved paper are dropped (never paired with an arbitrary paper).

      if (claimText && evidenceList.length > 0) {
        const primaryOrigin = evidenceList.some((e) => e.sourceOrigin === 'rag_memory')
          ? 'rag_memory'
          : 'openalex';
        mappedClaims.push({
          text: claimText,
          type: claimType,
          citationCheckStatus: getCitationCheckStatus({ sourceOrigin: primaryOrigin }),
          evidence: evidenceList,
        });
      }
    }
  }

  // 2. Guarantee EVERY retrieved paper from OpenAlex or RAG memory is converted into a structured claim!
  papers.forEach((paper, rank) => {
    if (!matchedPaperIds.has(paper.id)) {
      const authorsBrief =
        paper.authors && paper.authors.length > 0
          ? paper.authors.slice(0, 2).join(', ')
          : isArabic
          ? 'باحثون أكاديميون'
          : 'Academic Researchers';
      const yearStr = paper.publicationYear ? ` (${paper.publicationYear})` : '';

      const claimStatement = isArabic
        ? `أكدت دراسة "${paper.title}" (${authorsBrief}${yearStr}) على أهمية وتطبيقات النتائج العلمية والأدلة المنهجية في هذا المجال.`
        : `Empirical findings in "${paper.title}" (${authorsBrief}${yearStr}) substantiate the methodology and domain evidence.`;

      mappedClaims.push({
        text: claimStatement,
        type: 'empirical',
        citationCheckStatus: getCitationCheckStatus(paper),
        evidence: [createEvidenceItem(paper, rank)],
      });
      matchedPaperIds.add(paper.id);
    }
  });

  return mappedClaims;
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

function buildPlanningPromptInstruction(isPlanning, resolvedLang) {
  if (!isPlanning) return '';
  if (resolvedLang === 'ar') {
    return (
      '\n10. وضع التخطيط البحثي المستقبلي (Future Planning Mode): ' +
      'قم بدمج الأدلة من الأوراق المحفوظة والمسترجعة فقط دون اختلاق أي مصادر خارجية، ونظم الإجابة بوضوح في أقسام تشمل: ' +
      '(أ) مقارنة المنهجيات والنتائج (Methodology Comparison)، ' +
      '(ب) الفجوات البحثية القائمة (Research Gaps)، و' +
      '(ج) خارطة طريق مرحلية والتجارب/الخطوات المستقبلية المقترحة (Phased Roadmap & Next Experiments) مع ربط كل توصية بمعرفات الأوراق الموثقة.'
    );
  }
  return (
    '\n10. Future Research Planning Mode: ' +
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
        })),
        null,
        2
      )
    : 'None';

  const preferencesSection = formatPreferencesPromptSection(userPreferences);
  const ragMemorySection = formatRagMemoryPromptSection(ragResults);
  const graphSummarySection = formatGraphSummaryPromptSection(graphSummary);
  const planningInstruction = buildPlanningPromptInstruction(isPlanning, resolvedLang);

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
${attachmentsContext ? `[User Attached Files & Documents]:\n${attachmentsContext}\n\n` : ''}${preferencesSection}${ragMemorySection}${graphSummarySection}[Retrieved Academic Papers from OpenAlex]:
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
9. At the very end of your response, output the metadata block formatted EXACTLY as shown below, as valid JSON between the markers <<<METADATA>>> and <<<END_METADATA>>>. Include at least one claim whenever papers were retrieved, and copy each paperId exactly from the retrieved papers.${planningInstruction}
<<<METADATA>>>
{
    "updatedSummary": "A concise overwritten summary of the entire conversation so far",
    "claims": [
        {
            "text": "A specific claim statement",
            "type": "empirical | theoretical | review",
            "paperId": "Exact ID from provided papers"
        }
    ]
}
<<<END_METADATA>>>`;

  return { prompt, resolvedLang, trimmedSummary, historyText, papersContext, isGrounded };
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

      claims.push({
        text: `أكدت دراسة "${p.title}" (${authorsStr}${yearStr}) على أهمية وتطبيقات النتائج المتعلقة بهذا المجال.`,
        type: 'empirical',
        citationCheckStatus: getCitationCheckStatus(p),
        evidence: [createEvidenceItem(p, idx)],
      });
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

      claims.push({
        text: `Empirical findings in "${p.title}" (${authorsStr}${yearStr}) substantiate the methodology and domain outcomes.`,
        type: 'empirical',
        citationCheckStatus: getCitationCheckStatus(p),
        evidence: [createEvidenceItem(p, idx)],
      });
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

      // If Gemini didn't return metadata claims, generate citation claims from retrieved OpenAlex papers
      if ((!parsed.claims || parsed.claims.length === 0) && papers && papers.length > 0) {
        parsed.claims = buildFinalClaims([], papers, userMessage, resolvedLang);
      }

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

  // If model didn't return metadata claims, generate citation claims from retrieved OpenAlex papers
  if ((!parsed.claims || parsed.claims.length === 0) && papers && papers.length > 0) {
    parsed.claims = buildFinalClaims([], papers, userMessage, resolvedLang);
  }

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
      let userMessage = '';
      let language = 'auto';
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
        } = parsedBody;
        const thinkingLevel = normalizeThinkingLevel(rawThinkingLevel);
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
        const sendFixedReply = (text) => {
          const tokens = Math.round(text.length / 3.6);
          res.write(`data: ${JSON.stringify({ type: 'chunk', text })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              type: 'done',
              answer: text,
              claims: [],
              updatedSummary: chatSummary || '',
              usage: { promptTokens: 0, completionTokens: tokens, thinkingTokens: 0, totalTokens: tokens },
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

        // First message of a chat, nothing retrieved: say so instead of answering from memory
        const hasContext = Boolean(chatSummary) || (Array.isArray(recentHistory) && recentHistory.length > 0);
        if (
          !isConversational &&
          openAlexPapers.length === 0 &&
          ragResults.length === 0 &&
          attachments.length === 0 &&
          !hasContext
        ) {
          console.log(`[GUARD] no_papers reply for query: "${userMessage}"`);
          sendFixedReply(guardMessage('no_papers', userMessage, language));
          return;
        }

        const ragMappedPapers = mapRagResultsToPapers(ragResults, rawRagList);
        papers = combineRagAndOpenAlexPapers(ragMappedPapers, openAlexPapers);

        // Send paper count event if papers retrieved
        if (papers.length > 0) {
          res.write(`data: ${JSON.stringify({ type: 'papers', count: papers.length })}\n\n`);
        }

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
          ragResults,
          graphSummary: ragGraphSummary,
          isPlanning: planningRequested,
          thinkingLevel,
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

        // Ground and map claims against OpenAlex retrieved papers
        const finalClaims = buildFinalClaims(
          generated?.claims,
          papers,
          userMessage,
          language
        );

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
          if (!res.destroyed && !res.writableEnded) {
            res.write(
              `data: ${JSON.stringify({
                type: 'done',
                answer: fallback.answer,
                claims: fallbackClaims,
                updatedSummary: fallback.updatedSummary,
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
  normalizeThinkingLevel,
  buildGeminiThinkingConfig,
  buildOpenRouterReasoning,
  getModelThinkingCapabilities,
  cleanFinalAnswer,
};
