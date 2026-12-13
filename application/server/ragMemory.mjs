import { createHash } from 'node:crypto';

const MAX_SESSION_CACHE = 50;
const DEFAULT_MAX_PAPERS = 200;
const MAX_ABSTRACT_CHARS = 1200;
const MAX_USER_NOTE_CHARS = 500;
const EMBEDDING_TIMEOUT_MS = 8000;

export const EN_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'how', 'what', 'why', 'can', 'you',
  'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'does', 'did',
  'will', 'would', 'could', 'should', 'may', 'might', 'must', 'shall',
  'tell', 'about', 'using', 'use', 'used', 'this', 'that', 'these', 'those',
  'into', 'onto', 'upon', 'over', 'under', 'between', 'through', 'during',
  'in', 'on', 'at', 'to', 'of', 'by', 'as', 'is', 'it', 'its', 'or', 'an',
  'be', 'we', 'our', 'they', 'their', 'which', 'who', 'whom', 'where', 'when',
  'not', 'no', 'nor', 'but', 'if', 'then', 'than', 'so', 'such', 'only',
  'also', 'very', 'more', 'most', 'some', 'any', 'all', 'each', 'both',
  'paper', 'papers', 'study', 'studies', 'research', 'based', 'approach',
]);

export const AR_STOPWORDS = new Set([
  'في', 'من', 'علي', 'الي', 'عن', 'مع', 'هذا', 'هذه', 'ذلك', 'تلك',
  'التي', 'الذي', 'الذين', 'اللاتي', 'ان', 'انه', 'انها', 'او', 'ثم',
  'قد', 'لقد', 'لم', 'لن', 'لا', 'ما', 'ماذا', 'كيف', 'لماذا', 'هل',
  'هو', 'هي', 'هم', 'هن', 'نحن', 'انا', 'انت', 'انتم', 'كل', 'بعض',
  'بين', 'حول', 'خلال', 'عبر', 'ضد', 'نحو', 'لدي', 'عند', 'منذ', 'حتي',
  'كما', 'مثل', 'غير', 'سوي', 'فقط', 'جدا', 'اكثر', 'اقل', 'كان', 'كانت',
  'يكون', 'تكون', 'تم', 'يتم', 'تتم', 'بواسطة', 'بواسطه', 'لاستخدام',
  'استخدام', 'استخدامات', 'تطبيق', 'تطبيقات', 'حيث', 'لكن', 'بل', 'ايضا',
]);

/**
 * Bilingual Arabic <-> English academic terminology dictionary.
 * Each entry supports forward AR->EN regex matching and reverse EN->AR keyword expansion.
 */
export const ARABIC_ACADEMIC_DICT = [
  {
    pattern: /(خوارزمي[ةه]|خوارزميات)\s+(مستعمر[ةه]\s+)?(النحل|نحل)(\s+[اأإآ]صطناع[ي])?/i,
    en: 'artificial bee colony',
    ar: 'خوارزميه مستعمره النحل الاصطناعي نحل اصطناعي',
  },
  {
    pattern: /(مستعمر[ةه]\s+النحل|نحل\s+[اأإآ]صطناع[ي]|النحل\s+[اأإآ]صطناع[ي])/i,
    en: 'artificial bee colony',
    ar: 'مستعمره النحل الاصطناعي نحل',
  },
  {
    pattern: /([اأإآ]تخاذ\s+القرار|[اأإآ]تخاذ\s+القرارات|صنع\s+القرار)/i,
    en: 'decision making',
    ar: 'اتخاذ القرار القرارات صنع القرار',
  },
  {
    pattern: /(التعلم\s+العميق|تعلم\s+عميق)/i,
    en: 'deep learning',
    ar: 'تعلم عميق التعلم العميق',
  },
  {
    pattern: /(تعلم\s+[اأإآ]ل[اآ]ل[ةه]|التعلم\s+[اأإآ]ل[اآ]ل[ي])/i,
    en: 'machine learning',
    ar: 'تعلم الاله التعلم الالي',
  },
  {
    pattern: /(الشبكات\s+العصبي[ةه]|شبك[ةه]\s+عصبي[ةه]|شبكات\s+عصبي[ةه])/i,
    en: 'neural networks',
    ar: 'شبكات عصبيه شبكه عصبيه',
  },
  {
    pattern: /(الر[ؤو]ي[ةه]\s+الحاسوبي[ةه]|ر[ؤو]ي[ةه]\s+كمبيوتر)/i,
    en: 'computer vision',
    ar: 'رؤيه حاسوبيه الرؤيه الحاسوبيه',
  },
  {
    pattern: /(الذكاء\s+[اأإآ]لاصطناع[ي]|ذكاء\s+[اأإآ]صطناع[ي])/i,
    en: 'artificial intelligence',
    ar: 'ذكاء اصطناعي الذكاء الاصطناعي',
  },
  {
    pattern: /(معالج[ةه]\s+اللغات\s+الطبيعي[ةه]|معالج[ةه]\s+اللغ[ةه])/i,
    en: 'natural language processing',
    ar: 'معالجه اللغات الطبيعيه معالجه اللغه',
  },
  {
    pattern: /(الخوارزميات\s+الجيني[ةه]|خوارزمي[ةه]\s+جيني[ةه])/i,
    en: 'genetic algorithm',
    ar: 'خوارزميات جينيه خوارزميه جينيه',
  },
  {
    pattern: /(حشد\s+الجسيمات|سرب\s+الجسيمات)/i,
    en: 'particle swarm optimization',
    ar: 'حشد الجسيمات سرب الجسيمات',
  },
  {
    pattern: /([اأإآ]مثلة|[اأإآ]ستمثال|التحسين|تحسين)/i,
    en: 'optimization',
    ar: 'تحسين امثله استمثال',
  },
  {
    pattern: /([اأإآ]مراض\s+النبات|[اأإآ]مراض\s+النباتات)/i,
    en: 'plant disease detection',
    ar: 'امراض النبات النباتات',
  },
  {
    pattern: /(تصنيف\s+الصور|تصنيف)/i,
    en: 'image classification',
    ar: 'تصنيف الصور تصنيف',
  },
  {
    pattern: /(تجزئ[ةه]\s+الصور|تجزئ[ةه])/i,
    en: 'image segmentation',
    ar: 'تجزئه الصور تجزئه',
  },
  {
    pattern: /(كشف\s+[اأإآ]ل[اأإآ]شياء|كشف|[اأإآ]كتشاف)/i,
    en: 'object detection',
    ar: 'كشف الاشياء اكتشاف',
  },
  {
    pattern: /(المدن\s+الذكي[ةه]|مدين[ةه]\s+ذكي[ةه])/i,
    en: 'smart cities',
    ar: 'مدن ذكيه مدينه ذكيه',
  },
  {
    pattern: /(الحوسب[ةه]\s+السحابي[ةه]|سحابي[ةه])/i,
    en: 'cloud computing',
    ar: 'حوسبه سحابيه سحابيه',
  },
  {
    pattern: /([اأإآ]نترنت\s+[اأإآ]ل[اأإآ]شياء)/i,
    en: 'internet of things',
    ar: 'انترنت الاشياء',
  },
  {
    pattern: /(سلسل[ةه]\s+الكتل|بلوك\s+تشين)/i,
    en: 'blockchain',
    ar: 'سلسله الكتل بلوك تشين',
  },
  {
    pattern: /([اأإآ]من\s+سيبران[ي]|[اأإآ]ل[اأإآ]من\s+السيبران[ي]|[اأإآ]من\s+المعلومات)/i,
    en: 'cybersecurity',
    ar: 'امن سيبراني امن المعلومات',
  },
  {
    pattern: /(الرعاي[ةه]\s+الصحي[ةه]|تشخيص\s+طب[ي])/i,
    en: 'healthcare medical diagnosis',
    ar: 'رعايه صحيه تشخيص طبي',
  },
  {
    pattern: /(شركات|م[ؤو]سسات|شركات\s+كبير[ةه])/i,
    en: 'enterprise organizations',
    ar: 'شركات مؤسسات',
  },
  {
    pattern: /(التعلم\s+المعزز|تعلم\s+معزز)/i,
    en: 'reinforcement learning',
    ar: 'تعلم معزز التعلم المعزز',
  },
  {
    pattern: /(التعلم\s+الفيدرال[ي]|تعلم\s+فيدرال[ي])/i,
    en: 'federated learning',
    ar: 'تعلم فيدرالي التعلم الفيدرالي',
  },
  {
    pattern: /(نماذج\s+اللغ[ةه]\s+الكبير[ةه]|نموذج\s+لغو[ي]\s+كبير)/i,
    en: 'large language model',
    ar: 'نماذج اللغه الكبيره نموذج لغوي كبير',
  },
];

/** @type {Map<string, { hash: string, index: object, updatedAt: number }>} */
const sessionCache = new Map();

/**
 * Clean common phonetic/speech-to-text typos in academic queries.
 * @param {string} text
 * @returns {string}
 */
export function correctAcademicTypos(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\b(peak|pick|peek)\s+colony\b/gi, 'bee colony')
    .replace(/\bartificial\s+(peak|pick|peek)\b/gi, 'artificial bee')
    .replace(/\babc\s+algorithm\b/gi, 'artificial bee colony algorithm')
    .replace(/\bpso\s+algorithm\b/gi, 'particle swarm optimization')
    .replace(/\bconvolution\s+neural\b/gi, 'convolutional neural')
    .replace(/\bsupport\s+vector(?:\s+machines?)?\b/gi, 'support vector machine');
}

/**
 * Normalize Arabic text by removing diacritics and unifying Alef, Teh Marbuta, and Alef Maksura.
 * @param {string} text
 * @returns {string}
 */
export function normalizeArabic(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract clean Latin and Arabic tokens from a string without dictionary expansion.
 * @param {string} text
 * @returns {string[]}
 */
function extractBaseTokens(text) {
  if (!text || typeof text !== 'string') return [];
  const tokens = [];

  const latinMatches = text.toLowerCase().match(/[a-z0-9]{2,}/g) || [];
  for (const token of latinMatches) {
    if (!EN_STOPWORDS.has(token)) {
      tokens.push(token);
    }
  }

  const normalizedAr = normalizeArabic(text);
  const arMatches = normalizedAr.match(/[\u0621-\u064A]{2,}/g) || [];
  for (const rawToken of arMatches) {
    if (AR_STOPWORDS.has(rawToken)) continue;
    const stem = rawToken.length >= 5 && rawToken.startsWith('ال')
      ? rawToken.slice(2)
      : rawToken;
    if (stem.length >= 2 && !AR_STOPWORDS.has(stem)) {
      tokens.push(stem);
    }
  }

  return tokens;
}

/**
 * Tokenize bilingual EN/AR text with stopword filtering and bidirectional concept expansion.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeBilingual(text) {
  if (!text || typeof text !== 'string') return [];
  const typoFixed = correctAcademicTypos(text);
  const normText = normalizeArabic(typoFixed);
  const lowerText = ` ${typoFixed.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;

  const baseTokens = extractBaseTokens(typoFixed);
  const expandedSet = new Set();

  for (const entry of ARABIC_ACADEMIC_DICT) {
    // Forward AR -> EN expansion
    if (entry.pattern.test(typoFixed) || entry.pattern.test(normText)) {
      for (const tok of extractBaseTokens(entry.en)) {
        expandedSet.add(tok);
      }
    }
    // Reverse EN -> AR expansion
    const enPhrase = entry.en.toLowerCase();
    if (lowerText.includes(` ${enPhrase} `) && entry.ar) {
      for (const tok of extractBaseTokens(entry.ar)) {
        expandedSet.add(tok);
      }
    }
  }

  return [...baseTokens, ...expandedSet];
}

function normalizeStringArray(value, maxItems = 20, maxLen = 100) {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          return String(item.display_name || item.name || item.label || '').trim();
        }
        return '';
      })
      .filter(Boolean)
      .slice(0, maxItems)
      .map((s) => s.slice(0, maxLen));
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, maxItems)
      .map((s) => s.slice(0, maxLen));
  }
  return [];
}

function sanitizeEmbedding(embedding) {
  if (!Array.isArray(embedding) || embedding.length === 0) return null;
  const nums = [];
  for (const val of embedding) {
    const n = Number(val);
    if (!Number.isFinite(n)) return null;
    nums.push(n);
  }
  return nums;
}

/**
 * Sanitize and bound incoming RAG paper records.
 * @param {unknown[]} papers
 * @param {number} [maxPapers=200]
 * @returns {object[]}
 */
export function sanitizeRagPapers(papers, maxPapers = DEFAULT_MAX_PAPERS) {
  if (!Array.isArray(papers)) return [];
  const cap = Number.isFinite(Number(maxPapers)) ? Math.max(0, Math.trunc(Number(maxPapers))) : DEFAULT_MAX_PAPERS;
  if (cap === 0) return [];

  const sanitized = [];
  for (let i = 0; i < papers.length && sanitized.length < cap; i++) {
    const raw = papers[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;

    const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 500) : '';
    const abstract = typeof raw.abstract === 'string' ? raw.abstract.trim().slice(0, MAX_ABSTRACT_CHARS) : '';
    const userNoteRaw = raw.userNote ?? raw.note ?? '';
    const userNote = typeof userNoteRaw === 'string' ? userNoteRaw.trim().slice(0, MAX_USER_NOTE_CHARS) : '';
    const topic = typeof raw.topic === 'string' ? raw.topic.trim().slice(0, 200) : '';
    const doi = typeof raw.doi === 'string' ? raw.doi.trim().slice(0, 200) : '';
    const url = typeof raw.url === 'string' ? raw.url.trim().slice(0, 500) : '';
    const rawId = raw.id != null ? String(raw.id).trim() : '';
    const id = rawId || doi || title || `paper-${i}`;

    if (!rawId && !title && !abstract && !userNote && !topic) continue;

    const yearCandidate = Number(raw.year ?? raw.publicationYear ?? raw.publication_year);
    const year = Number.isFinite(yearCandidate) && yearCandidate > 0 ? Math.trunc(yearCandidate) : null;

    const citedCandidate = Number(raw.citedBy ?? raw.cited_by_count ?? 0);
    const citedBy = Number.isFinite(citedCandidate) && citedCandidate > 0 ? Math.trunc(citedCandidate) : 0;

    sanitized.push({
      id,
      title,
      topic,
      tags: normalizeStringArray(raw.tags, 20, 80),
      authors: normalizeStringArray(raw.authors, 20, 120),
      year,
      citedBy,
      doi,
      url,
      abstract,
      userNote,
      embedding: sanitizeEmbedding(raw.embedding),
    });
  }

  return sanitized;
}

/**
 * Extract top bilingual keywords from a paper for indexing and graph linking.
 * @param {object} paper
 * @param {number} [limit=8]
 * @returns {string[]}
 */
export function extractPaperKeywords(paper, limit = 8) {
  if (!paper || typeof paper !== 'object') return [];
  const cap = Number.isFinite(Number(limit)) ? Math.max(0, Math.trunc(Number(limit))) : 8;
  if (cap === 0) return [];

  const weightedFields = [
    { text: paper.title || '', weight: 3 },
    { text: paper.topic || '', weight: 2.5 },
    { text: Array.isArray(paper.tags) ? paper.tags.join(' ') : String(paper.tags || ''), weight: 2 },
    { text: paper.userNote || '', weight: 1.5 },
    { text: paper.abstract || '', weight: 1 },
  ];

  const scores = new Map();
  for (const field of weightedFields) {
    if (!field.text) continue;
    const tokens = tokenizeBilingual(field.text);
    for (const token of tokens) {
      scores.set(token, (scores.get(token) || 0) + field.weight);
    }
  }

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, cap)
    .map(([token]) => token);
}

/**
 * Compute cosine similarity between two numeric vectors safely.
 * @param {number[] | null | undefined} vecA
 * @param {number[] | null | undefined} vecB
 * @returns {number}
 */
export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB)) return 0;
  if (vecA.length === 0 || vecA.length !== vecB.length) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = vecA[i];
    const b = vecB[i];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }

  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function buildPaperChunks(paper) {
  const fieldDefs = [
    { field: 'title', text: paper.title, weight: 3.0 },
    { field: 'topic', text: paper.topic, weight: 2.5 },
    { field: 'tags', text: paper.tags.join(' '), weight: 2.0 },
    { field: 'userNote', text: paper.userNote, weight: 1.5 },
    { field: 'abstract', text: paper.abstract, weight: 1.0 },
  ];

  const chunks = [];
  const tf = Object.create(null);
  let docLen = 0;

  for (const def of fieldDefs) {
    if (!def.text) continue;
    const tokens = tokenizeBilingual(def.text);
    if (tokens.length === 0) continue;

    chunks.push({ field: def.field, text: def.text, tokens });
    for (const token of tokens) {
      tf[token] = (tf[token] || 0) + def.weight;
      docLen += def.weight;
    }
  }

  return { chunks, tf, docLen };
}

function buildConceptGraph(docEntries) {
  const nodes = docEntries.map((entry) => ({
    id: entry.paper.id,
    title: entry.paper.title,
    topic: entry.paper.topic,
    year: entry.paper.year,
    keywords: entry.keywords,
    authors: entry.paper.authors.map((a) => normalizeArabic(a.toLowerCase())),
    degree: 0,
    centrality: 0,
  }));

  const edges = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];

      const topicA = normalizeArabic(a.topic.toLowerCase());
      const topicB = normalizeArabic(b.topic.toLowerCase());
      const sharedTopics = topicA && topicB && topicA === topicB ? [a.topic] : [];

      const authorsB = new Set(b.authors);
      const sharedAuthors = a.authors.filter((author) => authorsB.has(author));

      const kwB = new Set(b.keywords);
      const sharedKeywords = a.keywords.filter((kw) => kwB.has(kw));

      const weight =
        sharedTopics.length * 3 +
        sharedAuthors.length * 2 +
        sharedKeywords.length * 1;

      if (weight > 0) {
        edges.push({
          source: a.id,
          target: b.id,
          weight,
          sharedTopics,
          sharedAuthors,
          sharedKeywords,
        });
        a.degree += 1;
        b.degree += 1;
        a.centrality += weight;
        b.centrality += weight;
      }
    }
  }

  const maxCentrality = nodes.reduce((max, n) => Math.max(max, n.centrality), 0);
  if (maxCentrality > 0) {
    for (const node of nodes) {
      node.centrality = Number((node.centrality / maxCentrality).toFixed(4));
    }
  }

  return { nodes, edges };
}

/**
 * Build BM25 stats and lightweight Paper-Concept Graph from papers.
 * @param {object[]} papers
 * @param {string} [guestSessionId='default']
 * @returns {object}
 */
export function buildRagIndex(papers, guestSessionId = 'default') {
  const sanitized = sanitizeRagPapers(papers);
  const docs = [];
  const df = Object.create(null);
  let totalDocLen = 0;

  for (const paper of sanitized) {
    const { chunks, tf, docLen } = buildPaperChunks(paper);
    const keywords = extractPaperKeywords(paper, 8);
    totalDocLen += docLen;

    for (const term of Object.keys(tf)) {
      df[term] = (df[term] || 0) + 1;
    }

    docs.push({ paper, chunks, tf, docLen, keywords });
  }

  const docCount = docs.length;
  const avgDocLen = docCount > 0 ? totalDocLen / docCount : 0;
  const idf = Object.create(null);

  for (const [term, freq] of Object.entries(df)) {
    // Non-negative Robertson-Sparck Jones IDF so small collections stay positive
    idf[term] = Math.log(1 + (docCount - freq + 0.5) / (freq + 0.5));
  }

  const graph = buildConceptGraph(docs);

  return {
    guestSessionId: String(guestSessionId || 'default'),
    builtAt: Date.now(),
    docCount,
    avgDocLen,
    docs,
    idf,
    graph,
  };
}

function computePapersHash(sanitizedPapers) {
  const compact = sanitizedPapers.map((p) => ({
    id: p.id,
    title: p.title,
    topic: p.topic,
    tags: p.tags,
    authors: p.authors,
    year: p.year,
    citedBy: p.citedBy,
    abstract: p.abstract,
    userNote: p.userNote,
    embLen: p.embedding ? p.embedding.length : 0,
    embHead: p.embedding ? p.embedding.slice(0, 4) : null,
  }));
  return createHash('sha256').update(JSON.stringify(compact)).digest('hex');
}

/**
 * Retrieve cached index for a guest session or rebuild on content change (max 50 LRU sessions).
 * @param {string} guestSessionId
 * @param {object[]} papers
 * @returns {object}
 */
export function getOrBuildSessionIndex(guestSessionId, papers) {
  const sessionKey = String(guestSessionId || 'default').trim() || 'default';
  const sanitized = sanitizeRagPapers(papers);
  const hash = computePapersHash(sanitized);

  const cached = sessionCache.get(sessionKey);
  if (cached && cached.hash === hash) {
    // Refresh LRU order
    sessionCache.delete(sessionKey);
    cached.updatedAt = Date.now();
    sessionCache.set(sessionKey, cached);
    return cached.index;
  }

  const index = buildRagIndex(sanitized, sessionKey);
  if (sessionCache.has(sessionKey)) {
    sessionCache.delete(sessionKey);
  } else if (sessionCache.size >= MAX_SESSION_CACHE) {
    const oldestKey = sessionCache.keys().next().value;
    if (oldestKey !== undefined) {
      sessionCache.delete(oldestKey);
    }
  }

  sessionCache.set(sessionKey, { hash, index, updatedAt: Date.now() });
  return index;
}

/**
 * Clear the in-memory RAG session cache (useful for tests/diagnostics).
 */
export function clearRagSessionCache() {
  sessionCache.clear();
}

/**
 * Return current number of cached sessions.
 * @returns {number}
 */
export function getRagSessionCacheSize() {
  return sessionCache.size;
}

const EN_PLANNING_REGEX = /\b(future\s+plan|research\s+plan|research\s+gaps?|roadmap|next\s+steps?|compare|comparison|synthesi[sz]e|synthesis|saved\s+papers|research\s+memory|future\s+work|future\s+directions?)\b/i;
const AR_PLANNING_REGEX = /((?:ال)?خط[ةه]\s+(?:ال)?بحث|(?:ال)?تخطيط\s+(?:ال)?مستقبل[ي]|(?:ال)?فجو[ةه]\s+(?:ال)?بحثي[ةه]|(?:ال)?فجوات\s+(?:ال)?بحثي[ةه]|(?:ال)?مقترح\s+(?:ال)?بحث[ي]|قارن|(?:ال)?مقارن[ةه]|(?:ال)?[اأإآ]وراق\s+(?:ال)?محفوظ[ةه]|(?:ال)?ذاكر[ةه]\s+(?:ال)?بحثي[ةه]|(?:ال)?خطوات\s+(?:ال)?مستقبلي[ةه])/;

/**
 * Detect whether the query or mode indicates research planning / synthesis across saved papers.
 * @param {string} query
 * @param {string} [mode]
 * @returns {boolean}
 */
export function isPlanningIntent(query, mode) {
  if (typeof mode === 'string' && mode.trim().toLowerCase() === 'planning') {
    return true;
  }
  if (!query || typeof query !== 'string') return false;
  const normalized = normalizeArabic(query);
  return (
    EN_PLANNING_REGEX.test(query) ||
    AR_PLANNING_REGEX.test(query) ||
    AR_PLANNING_REGEX.test(normalized)
  );
}

function normalizePreferences(preferences) {
  const prefs = preferences && typeof preferences === 'object' ? preferences : {};
  const minYearNum = Number(prefs.minPublicationYear);
  return {
    favoriteTopics: normalizeStringArray(prefs.favoriteTopics, 20, 120),
    preferredKeywords: normalizeStringArray(prefs.preferredKeywords, 30, 80),
    excludedKeywords: normalizeStringArray(prefs.excludedKeywords, 30, 80),
    minPublicationYear:
      Number.isFinite(minYearNum) && minYearNum >= 1900 && minYearNum <= 2100
        ? Math.trunc(minYearNum)
        : null,
  };
}

function matchesTermInDoc(term, docTextLower, docTextNormAr, docTokenSet) {
  if (!term) return false;
  const termLower = term.toLowerCase();
  const termNormAr = normalizeArabic(termLower);

  if (docTextLower.includes(termLower) || (termNormAr && docTextNormAr.includes(termNormAr))) {
    return true;
  }

  const termTokens = tokenizeBilingual(term);
  if (termTokens.length === 0) return false;
  return termTokens.every((t) => docTokenSet.has(t));
}

function computePreferenceScore(paper, docKeywords, prefs) {
  const rawCombined = [
    paper.title,
    paper.topic,
    ...(paper.tags || []),
    paper.abstract,
    paper.userNote,
  ]
    .filter(Boolean)
    .join(' ');

  const docTextLower = rawCombined.toLowerCase();
  const docTextNormAr = normalizeArabic(docTextLower);
  const docTokenSet = new Set([...docKeywords, ...tokenizeBilingual(rawCombined)]);

  let prefScore = 0;

  for (const topic of prefs.favoriteTopics) {
    if (matchesTermInDoc(topic, docTextLower, docTextNormAr, docTokenSet)) {
      prefScore += 2.5;
    }
  }

  for (const kw of prefs.preferredKeywords) {
    if (matchesTermInDoc(kw, docTextLower, docTextNormAr, docTokenSet)) {
      prefScore += 1.5;
    }
  }

  for (const excluded of prefs.excludedKeywords) {
    if (matchesTermInDoc(excluded, docTextLower, docTextNormAr, docTokenSet)) {
      prefScore -= 5.0;
    }
  }

  if (prefs.minPublicationYear !== null && paper.year !== null) {
    prefScore += paper.year >= prefs.minPublicationYear ? 1.0 : -2.5;
  }

  return prefScore;
}

function summarizeGraph(index) {
  const titleById = new Map(index.graph.nodes.map((n) => [n.id, n.title]));
  const topConnections = [...index.graph.edges]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 6)
    .map((e) => ({
      source: e.source,
      sourceTitle: titleById.get(e.source) || e.source,
      target: e.target,
      targetTitle: titleById.get(e.target) || e.target,
      weight: e.weight,
      sharedTopics: e.sharedTopics,
      sharedAuthors: e.sharedAuthors,
      sharedKeywords: e.sharedKeywords,
    }));

  const conceptFreq = new Map();
  for (const node of index.graph.nodes) {
    for (const kw of node.keywords) {
      conceptFreq.set(kw, (conceptFreq.get(kw) || 0) + 1);
    }
  }
  const sharedConcepts = [...conceptFreq.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([concept, count]) => ({ concept, count }));

  return {
    nodeCount: index.graph.nodes.length,
    edgeCount: index.graph.edges.length,
    topConnections,
    sharedConcepts,
  };
}

/**
 * Retrieve and rerank saved papers from session-scoped RAG memory using hybrid BM25 + semantic + preferences.
 * @param {string} query
 * @param {object} [options]
 * @returns {{ results: object[], graphSummary: object, isPlanning: boolean }}
 */
export function retrieveFromRagMemory(query, options = {}) {
  const {
    guestSessionId = 'default',
    papers = [],
    preferences = null,
    queryEmbedding = null,
    topK = 5,
    mode = undefined,
  } = options || {};

  const isPlanning = isPlanningIntent(query, mode);
  const index = getOrBuildSessionIndex(guestSessionId, papers);
  const graphSummary = summarizeGraph(index);

  if (index.docCount === 0) {
    return { results: [], graphSummary, isPlanning };
  }

  const queryText = typeof query === 'string' ? query.trim() : '';
  const queryTokens = [...new Set(tokenizeBilingual(queryText))];
  const validQueryEmbedding = sanitizeEmbedding(queryEmbedding);

  if (!queryText && !isPlanning && !validQueryEmbedding) {
    return { results: [], graphSummary, isPlanning };
  }

  const prefs = normalizePreferences(preferences);
  const nodeById = new Map(index.graph.nodes.map((n) => [n.id, n]));
  const k1 = 1.5;
  const b = 0.75;
  const avgLen = index.avgDocLen || 1;

  const scored = [];
  for (const doc of index.docs) {
    let bm25 = 0;
    const matchedKeywords = [];

    for (const term of queryTokens) {
      const tf = doc.tf[term] || 0;
      if (tf <= 0) continue;
      matchedKeywords.push(term);
      const idf = index.idf[term] || 0;
      const denom = tf + k1 * (1 - b + b * (doc.docLen / avgLen));
      bm25 += idf * ((tf * (k1 + 1)) / denom);
    }

    const semanticScore =
      validQueryEmbedding && doc.paper.embedding
        ? cosineSimilarity(validQueryEmbedding, doc.paper.embedding)
        : 0;

    if (!isPlanning && bm25 <= 0 && semanticScore <= 0.15) {
      continue;
    }

    const preferenceScore = computePreferenceScore(doc.paper, doc.keywords, prefs);
    const citedBoost = Math.log10(1 + (doc.paper.citedBy || 0)) * 0.25;
    const node = nodeById.get(doc.paper.id);
    const centralityBoost = isPlanning && node ? node.centrality * 1.5 : 0;

    const totalScore =
      bm25 +
      Math.max(0, semanticScore) * 4.0 +
      preferenceScore +
      citedBoost +
      centralityBoost;

    const connections = index.graph.edges
      .filter((e) => e.source === doc.paper.id || e.target === doc.paper.id)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 4)
      .map((e) => {
        const peerId = e.source === doc.paper.id ? e.target : e.source;
        const peerNode = nodeById.get(peerId);
        return {
          paperId: peerId,
          title: peerNode?.title || peerId,
          weight: e.weight,
          sharedTopics: e.sharedTopics,
          sharedAuthors: e.sharedAuthors,
          sharedKeywords: e.sharedKeywords,
        };
      });

    scored.push({
      paper: doc.paper,
      score: Number(totalScore.toFixed(4)),
      bm25Score: Number(bm25.toFixed(4)),
      semanticScore: Number(semanticScore.toFixed(4)),
      preferenceScore: Number(preferenceScore.toFixed(4)),
      matchedKeywords,
      connections,
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (b.paper.citedBy || 0) - (a.paper.citedBy || 0) ||
      (b.paper.year || 0) - (a.paper.year || 0)
  );

  const k = Number.isFinite(Number(topK)) ? Math.max(1, Math.trunc(Number(topK))) : 5;
  return {
    results: scored.slice(0, k),
    graphSummary,
    isPlanning,
  };
}

function translatePreferenceTermToEnglish(term) {
  if (!term || typeof term !== 'string') return '';
  const trimmed = term.trim();
  if (!trimmed) return '';

  // Keep English phrases as-is
  if (/^[a-zA-Z0-9\s\-_+.]+$/.test(trimmed)) {
    return trimmed;
  }

  const norm = normalizeArabic(trimmed);
  for (const entry of ARABIC_ACADEMIC_DICT) {
    if (entry.pattern.test(trimmed) || entry.pattern.test(norm)) {
      return entry.en;
    }
  }
  return trimmed;
}

/**
 * Derive OpenAlex preference modifiers (extra search terms, min year filter, excluded keywords).
 * @param {string} userMessage
 * @param {object} preferences
 * @returns {{ extraTerms: string[], minPublicationYear: number | null, excludedKeywords: string[] }}
 */
export function buildPreferenceAwareQuery(userMessage, preferences) {
  const prefs = normalizePreferences(preferences);
  const msgTokens = new Set(tokenizeBilingual(typeof userMessage === 'string' ? userMessage : ''));
  const excludedSet = new Set(prefs.excludedKeywords.map((k) => k.toLowerCase()));

  const candidates = [...prefs.favoriteTopics, ...prefs.preferredKeywords];
  const extraTerms = [];
  const seen = new Set();

  for (const rawTerm of candidates) {
    const translated = translatePreferenceTermToEnglish(rawTerm);
    const lower = translated.toLowerCase();
    if (!lower || seen.has(lower) || excludedSet.has(lower)) continue;

    const termTokens = tokenizeBilingual(translated);
    const alreadyInMessage =
      termTokens.length > 0 && termTokens.every((t) => msgTokens.has(t));
    if (alreadyInMessage) continue;

    seen.add(lower);
    extraTerms.push(translated);
    if (extraTerms.length >= 3) break;
  }

  return {
    extraTerms,
    minPublicationYear: prefs.minPublicationYear,
    excludedKeywords: prefs.excludedKeywords.map((k) => k.toLowerCase()),
  };
}

/**
 * Rerank live OpenAlex papers using user preferences without dropping items.
 * @param {object[]} papers
 * @param {object} preferences
 * @returns {object[]}
 */
export function rerankOpenAlexPapers(papers, preferences) {
  if (!Array.isArray(papers)) return [];
  if (!preferences || typeof preferences !== 'object') return [...papers];

  const prefs = normalizePreferences(preferences);
  const hasPrefs =
    prefs.favoriteTopics.length > 0 ||
    prefs.preferredKeywords.length > 0 ||
    prefs.excludedKeywords.length > 0 ||
    prefs.minPublicationYear !== null;

  if (!hasPrefs) return [...papers];

  const scored = papers.map((paper, idx) => {
    const normalized = {
      title: String(paper?.title || ''),
      topic: String(paper?.topic || ''),
      tags: normalizeStringArray(paper?.tags),
      abstract: String(paper?.abstract || ''),
      userNote: '',
      year: Number.isFinite(Number(paper?.year ?? paper?.publicationYear))
        ? Math.trunc(Number(paper?.year ?? paper?.publicationYear))
        : null,
    };
    const keywords = extractPaperKeywords(normalized, 8);
    const prefScore = computePreferenceScore(normalized, keywords, prefs);
    const citedBoost = Math.log10(1 + Math.max(0, Number(paper?.citedBy || 0))) * 0.15;
    return { paper, idx, score: prefScore + citedBoost };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((item) => item.paper);
}

/**
 * Compute text embedding via Gemini REST embedContent with 404 model fallback.
 * Never throws; returns null when API key is missing or on any error.
 * @param {string} text
 * @param {string} apiKey
 * @param {typeof fetch} [fetchFn=fetch]
 * @returns {Promise<number[] | null>}
 */
export async function computeTextEmbedding(text, apiKey, fetchFn = fetch) {
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) return null;
  if (!text || typeof text !== 'string' || !text.trim()) return null;
  if (typeof fetchFn !== 'function') return null;

  const cleanText = text.trim().slice(0, 4000);
  const cleanKey = apiKey.trim();
  const models = ['gemini-embedding-001', 'text-embedding-004'];

  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), EMBEDDING_TIMEOUT_MS);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent?key=${encodeURIComponent(cleanKey)}`;
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: `models/${model}`,
          content: { parts: [{ text: cleanText }] },
        }),
        signal: controller.signal,
      });

      if (res.status === 404) {
        continue;
      }
      if (!res.ok) {
        return null;
      }

      const data = await res.json();
      const values = data?.embedding?.values;
      return sanitizeEmbedding(values);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}
