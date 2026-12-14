import type {
  AIModelInfo,
  AnswerConfidence,
  ChatResponse,
  ClaimLabel,
  MessageFeedback,
  ClaimResponse,
  EvidenceResponse,
  ModelsResponse,
  RagMode,
  RagPaper,
  ThinkingControlType,
  ThinkingLevel,
  TokenUsage,
  UserPreferences,
} from '../types';

export interface ModelThinkingCapabilities {
  supportsThinking: boolean;
  thinkingControl: ThinkingControlType;
  supportedThinkingLevels: ThinkingLevel[];
  thinkingNote?: string;
}

const ALL_THINKING_LEVELS: ThinkingLevel[] = ['auto', 'off', 'low', 'medium', 'high'];
const NO_OFF_THINKING_LEVELS: ThinkingLevel[] = ['auto', 'low', 'medium', 'high'];

export function getModelThinkingCapabilities(
  modelId?: string,
  availableModels?: AIModelInfo[]
): ModelThinkingCapabilities {
  const normalizedId = (modelId || '').trim().toLowerCase();

  if (normalizedId && availableModels && availableModels.length > 0) {
    const matched = availableModels.find(
      (m) => m.id.trim().toLowerCase() === normalizedId
    );
    if (matched && typeof matched.supportsThinking === 'boolean') {
      if (!matched.supportsThinking || matched.thinkingControl === 'none') {
        return {
          supportsThinking: false,
          thinkingControl: 'none',
          supportedThinkingLevels: [],
          thinkingNote: matched.thinkingNote,
        };
      }
      const levels =
        Array.isArray(matched.supportedThinkingLevels) &&
        matched.supportedThinkingLevels.length > 0
          ? matched.supportedThinkingLevels
          : normalizedId.includes('gemini-2.5-pro')
            ? NO_OFF_THINKING_LEVELS
            : ALL_THINKING_LEVELS;
      return {
        supportsThinking: true,
        thinkingControl: matched.thinkingControl || 'levels',
        supportedThinkingLevels: levels,
        thinkingNote: matched.thinkingNote,
      };
    }
  }

  if (!normalizedId) {
    return {
      supportsThinking: false,
      thinkingControl: 'none',
      supportedThinkingLevels: [],
    };
  }

  if (
    normalizedId.includes('gemini-2.0') ||
    normalizedId.includes('gemini-1.5') ||
    normalizedId.includes('liquid/lfm-3-1.7b:free')
  ) {
    return {
      supportsThinking: false,
      thinkingControl: 'none',
      supportedThinkingLevels: [],
      thinkingNote: 'Fast response model without reasoning level controls.',
    };
  }

  if (normalizedId.includes('gemini-2.5-pro')) {
    return {
      supportsThinking: true,
      thinkingControl: 'levels',
      supportedThinkingLevels: NO_OFF_THINKING_LEVELS,
      thinkingNote: 'Gemini 2.5 Pro does not support disabling thinking.',
    };
  }

  const reasoningSubstrings = [
    'gemini-3',
    'gemini-2.5-flash',
    'thinking',
    'openrouter/free',
    'nemotron',
    'gemma-4',
    'ernie-5',
    'ling-3',
    'particle-1',
    'flint',
    'deepseek-r1',
    'qwq',
    'qwen3',
    'claude-3.7',
    'claude-4',
    'reasoning',
  ];

  if (
    reasoningSubstrings.some((pattern) => normalizedId.includes(pattern)) ||
    /(?:^|[/:_-])o[134](?:$|[/:_-])/.test(normalizedId)
  ) {
    return {
      supportsThinking: true,
      thinkingControl: 'levels',
      supportedThinkingLevels: ALL_THINKING_LEVELS,
    };
  }

  return {
    supportsThinking: false,
    thinkingControl: 'none',
    supportedThinkingLevels: [],
  };
}

export interface AskQuestionOptions {
  guestSessionId?: string;
  userPreferences?: UserPreferences;
  ragPapers?: RagPaper[];
  mode?: RagMode;
  thinkingLevel?: ThinkingLevel;
  /** Papers the user flagged as not supporting a claim; the server leaves them out. */
  excludedPaperIds?: string[];
}

export interface RagIndexResult {
  id?: string;
  indexed?: boolean;
  embedding?: number[];
  keywords?: string[];
  summary?: string;
  embeddingModel?: string | null;
}

const MAX_REQUEST_RAG_PAPERS = 200;
const MAX_RAG_ABSTRACT_CHARS = 1000;
const MAX_EMBEDDING_PAPERS = 60;

function compactRagPapers(ragPapers?: RagPaper[]) {
  if (!ragPapers || ragPapers.length === 0) return undefined;
  let embeddingCount = 0;
  return ragPapers.slice(0, MAX_REQUEST_RAG_PAPERS).map((paper) => {
    const hasEmbedding =
      Array.isArray(paper.embedding) && paper.embedding.length > 0 && embeddingCount < MAX_EMBEDDING_PAPERS;
    if (hasEmbedding) {
      embeddingCount += 1;
    }
    return {
      id: paper.id,
      title: paper.title,
      authors: paper.authors,
      publicationYear: paper.publicationYear,
      abstract: (paper.abstract || '').slice(0, MAX_RAG_ABSTRACT_CHARS),
      doi: paper.doi,
      paperLink: paper.paperLink,
      journal: paper.journal,
      oaUrl: paper.oaUrl,
      citedBy: paper.citedBy,
      topic: paper.topic,
      tags: paper.tags,
      userNote: paper.userNote,
      sourceQuery: paper.sourceQuery,
      savedAt: paper.savedAt,
      ...(hasEmbedding ? { embedding: paper.embedding } : {}),
    };
  });
}

export class RateLimitError extends Error {
  public retryAfterSeconds: number;
  constructor(message?: string, retryAfter: number = 30) {
    super(message || 'Gemini API Rate Limit Exceeded (429 Too Many Requests).');
    this.name = 'RateLimitError';
    this.retryAfterSeconds = retryAfter;
  }
}

export interface StreamCallbacks {
  onChunk: (chunk: string, accumulated: string) => void;
  onThought?: (thoughtChunk: string, accumulatedThought: string) => void;
  onPapersFound?: (count: number) => void;
}

function normalizeClaims(claims: ClaimResponse[]): ClaimResponse[] {
  return (claims || []).map((c) => ({
    ...c,
    citationCheckStatus:
      c.citationCheckStatus ||
      (c.evidence && c.evidence.length > 0
        ? 'Paper and abstract found; verified in OpenAlex corpus.'
        : undefined),
    evidence: (c.evidence || []).map((ev) => ({
      ...ev,
      evidenceStatus:
        ev.evidenceStatus ||
        'Paper and abstract found; verified in OpenAlex corpus.',
    })),
  }));
}

export async function askQuestionStream(
  userMessage: string,
  language: string = 'auto',
  baseUrl: string,
  useMockMode: boolean = false,
  chatSummary?: string,
  recentHistory?: Array<{ role: 'user' | 'assistant'; content: string }>,
  callbacks?: StreamCallbacks,
  geminiModel?: string,
  customApiKey?: string,
  abortSignal?: AbortSignal,
  openRouterApiKey?: string,
  attachments?: Array<{ name: string; type: string; data: string }>,
  options?: AskQuestionOptions
): Promise<ChatResponse> {
  const startTime = Date.now();

  // If Mock Mode is enabled, simulate realistic streaming immediately
  if (useMockMode) {
    if (
      userMessage.toLowerCase().includes('rate limit') ||
      userMessage.toLowerCase().includes('rate-limit')
    ) {
      throw new RateLimitError(
        language === 'ar'
          ? 'تم تجاوز الحد الأقصى لطلبات Gemini API (429 Too Many Requests). يرجى الانتظار دقيقة حتى يعود الـ Rate للعمل.'
          : 'Gemini API rate limit has been exceeded (429 Too Many Requests). Please wait a moment for the quota to reset.'
      );
    }

    const modelCaps = getModelThinkingCapabilities(geminiModel);
    const effectiveMockThinking: ThinkingLevel = modelCaps.supportsThinking
      ? options?.thinkingLevel &&
        modelCaps.supportedThinkingLevels.includes(options.thinkingLevel)
        ? options.thinkingLevel
        : 'auto'
      : 'off';

    const duration = 1.8;
    const mock = generateMockResponse(
      userMessage,
      language,
      duration,
      chatSummary,
      recentHistory,
      { ...options, thinkingLevel: effectiveMockThinking }
    );

    if (callbacks?.onPapersFound) {
      callbacks.onPapersFound(mock.claims.reduce((acc, c) => acc + (c.evidence?.length || 0), 0));
    }

    // Simulate thinking progress
    if (effectiveMockThinking !== 'off') {
      if (callbacks?.onThought && mock.thought) {
        callbacks.onThought(mock.thought, mock.thought);
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    // Simulate chunk streaming word by word
    if (callbacks?.onChunk) {
      const words = mock.answer.split(' ');
      let accumulated = '';
      for (let i = 0; i < words.length; i++) {
        if (abortSignal && abortSignal.aborted) {
          const abortErr = new Error('Request aborted by user');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const word = words[i] + (i < words.length - 1 ? ' ' : '');
        accumulated += word;
        callbacks.onChunk(word, accumulated);
        await new Promise((r) => setTimeout(r, 20));
      }
    }

    return mock;
  }

  const cleanBase = (baseUrl || '').replace(/\/+$/, '');
  const url = `${cleanBase}/api/Chat/ask`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 120000);

  if (abortSignal) {
    if (abortSignal.aborted) {
      controller.abort();
    } else {
      abortSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify({
        userMessage,
        language,
        chatSummary,
        recentHistory,
        model: geminiModel,
        apiKey: customApiKey || openRouterApiKey,
        openRouterApiKey,
        attachments,
        guestSessionId: options?.guestSessionId,
        userPreferences: options?.userPreferences,
        ragPapers: compactRagPapers(options?.ragPapers),
        mode: options?.mode,
        thinkingLevel: options?.thinkingLevel,
        excludedPaperIds: options?.excludedPaperIds?.length ? options.excludedPaperIds : undefined,
      }),
      signal: controller.signal,
    });

    if (res.status === 429) {
      let errMsg =
        language === 'ar'
          ? 'تم تجاوز الحد الأقصى لطلبات Gemini API (Rate Limit 429). الـ Rate سيُعاد ضبطه قريباً.'
          : 'Gemini API rate limit has been reached (429 Too Many Requests). Quota will reset shortly.';
      try {
        const errJson = await res.json();
        if (errJson.message) errMsg = errJson.message;
      } catch {
        // use fallback
      }
      throw new RateLimitError(errMsg);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      if (
        errText.includes('429') ||
        errText.includes('RESOURCE_EXHAUSTED') ||
        errText.includes('RATE_LIMIT') ||
        errText.includes('quota')
      ) {
        throw new RateLimitError();
      }
      throw new Error(`Server returned status ${res.status}: ${errText}`);
    }

    const contentType = res.headers.get('content-type') || '';

    // If SSE Streaming response
    if (contentType.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let accumulatedAnswer = '';
      let accumulatedThought = '';
      let finalResponse: ChatResponse | null = null;

      while (true) {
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
              const event = JSON.parse(dataStr);
              if (event.type === 'chunk' && event.text) {
                accumulatedAnswer += event.text;
                callbacks?.onChunk(event.text, accumulatedAnswer);
              } else if (event.type === 'thought' && event.text) {
                accumulatedThought += event.text;
                callbacks?.onThought?.(event.text, accumulatedThought);
              } else if (event.type === 'papers' && event.count) {
                callbacks?.onPapersFound?.(event.count);
              } else if (event.type === 'error') {
                if (
                  event.status === 429 ||
                  event.error === 'RATE_LIMIT_EXCEEDED' ||
                  event.message?.includes('429')
                ) {
                  throw new RateLimitError(event.message);
                }
                throw new Error(event.message || 'Stream processing error');
              } else if (event.type === 'done') {
                const duration = (Date.now() - startTime) / 1000;
                const normalizedClaims = normalizeClaims(event.claims || []);
                finalResponse = {
                  answer: event.answer || accumulatedAnswer,
                  claims: normalizedClaims,
                  updatedSummary: event.updatedSummary || '',
                  thought: event.thought || accumulatedThought,
                  thinkingDuration: duration,
                  usage: event.usage,
                  answerConfidence: event.answerConfidence,
                };
              }
            } catch (jsonErr) {
              if (jsonErr instanceof RateLimitError) throw jsonErr;
              // Ignore partial JSON chunks
            }
          }
        }
      }

      if (finalResponse) {
        return finalResponse;
      }

      // If finished without explicit done event, build response from accumulated text
      const duration = (Date.now() - startTime) / 1000;
      return {
        answer: accumulatedAnswer,
        claims: [],
        thought: accumulatedThought,
        thinkingDuration: duration,
      };
    }

    // Standard JSON Fallback
    const data: ChatResponse = await res.json();
    const duration = (Date.now() - startTime) / 1000;
    const normalizedClaims = normalizeClaims(data.claims || []);
    if (callbacks?.onChunk && data.answer) {
      callbacks.onChunk(data.answer, data.answer);
    }
    return {
      ...data,
      claims: normalizedClaims,
      thinkingDuration: data.thinkingDuration || duration,
    };
  } catch (err: unknown) {
    if ((err as Error)?.name === 'AbortError' || abortSignal?.aborted) {
      const abortErr = new Error('Request cancelled by user');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    if (err instanceof RateLimitError) {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Request timed out. The server or AI took too long to respond.');
    }

    // Only fallback to mock if useMockMode is explicitly enabled by the user
    if (useMockMode) {
      console.warn('Backend unavailable and mock mode enabled, providing demo response:', err);
      const modelCaps = getModelThinkingCapabilities(geminiModel);
      const effectiveMockThinking: ThinkingLevel = modelCaps.supportsThinking
        ? options?.thinkingLevel &&
          modelCaps.supportedThinkingLevels.includes(options.thinkingLevel)
          ? options.thinkingLevel
          : 'auto'
        : 'off';
      const duration = (Date.now() - startTime) / 1000;
      const mock = generateMockResponse(
        userMessage,
        language,
        duration,
        chatSummary,
        recentHistory,
        { ...options, thinkingLevel: effectiveMockThinking }
      );

      if (callbacks?.onPapersFound) {
        callbacks.onPapersFound(mock.claims.reduce((acc, c) => acc + (c.evidence?.length || 0), 0));
      }
      if (effectiveMockThinking !== 'off') {
        if (callbacks?.onThought && mock.thought) {
          callbacks.onThought(mock.thought, mock.thought);
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      if (callbacks?.onChunk) {
        const words = mock.answer.split(' ');
        let accumulated = '';
        for (let i = 0; i < words.length; i++) {
          const word = words[i] + (i < words.length - 1 ? ' ' : '');
          accumulated += word;
          callbacks.onChunk(word, accumulated);
          await new Promise((r) => setTimeout(r, 20));
        }
      }
      return mock;
    }

    if (err instanceof Error) {
      if (err.message.includes('429') || err.message.includes('RESOURCE_EXHAUSTED')) {
        throw new RateLimitError(err.message);
      }
      throw err;
    }
    throw new Error('An unexpected network error occurred.');
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function askQuestion(
  userMessage: string,
  language: string = 'auto',
  baseUrl: string,
  useMockMode: boolean = false,
  chatSummary?: string,
  recentHistory?: Array<{ role: 'user' | 'assistant'; content: string }>,
  attachments?: Array<{ name: string; type: string; data: string }>,
  options?: AskQuestionOptions
): Promise<ChatResponse> {
  return askQuestionStream(
    userMessage,
    language,
    baseUrl,
    useMockMode,
    chatSummary,
    recentHistory,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    attachments,
    options
  );
}

export async function indexRagPaper(
  paper: Partial<RagPaper>,
  baseUrl: string,
  customApiKey?: string
): Promise<RagIndexResult | null> {
  if (!baseUrl) return null;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${cleanBase}/api/rag/index`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        paper: {
          ...paper,
          abstract: (paper.abstract || '').slice(0, MAX_RAG_ABSTRACT_CHARS),
        },
        apiKey: customApiKey,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!data) return null;
    const keywords = Array.isArray(data.keywords)
      ? data.keywords
          .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
          .map((k) => k.trim())
      : undefined;
    return {
      id: typeof data.id === 'string' ? data.id : paper.id,
      indexed: typeof data.indexed === 'boolean' ? data.indexed : true,
      embedding: Array.isArray(data.embedding)
        ? data.embedding.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
        : undefined,
      keywords,
      summary: typeof data.summary === 'string' ? data.summary : undefined,
      embeddingModel:
        typeof data.embeddingModel === 'string' || data.embeddingModel === null
          ? data.embeddingModel
          : undefined,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function checkBackendHealth(baseUrl: string): Promise<boolean> {
  if (!baseUrl) return false;
  try {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${cleanBase}/api/Chat/models`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    return res.ok || res.status === 404 || res.status === 502 || res.status === 429;
  } catch {
    return false;
  }
}

export async function getAvailableModels(
  baseUrl: string,
  refresh: boolean = false
): Promise<ModelsResponse | null> {
  if (!baseUrl) return null;
  try {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const refreshParam = refresh ? '?refresh=true' : '';
    const res = await fetch(`${cleanBase}/api/Chat/models${refreshParam}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    console.warn('Failed to fetch available models:', e);
    return null;
  }
}

function selectMatchingRagPapers(
  query: string,
  ragPapers?: RagPaper[],
  userPreferences?: UserPreferences
): RagPaper[] {
  if (!ragPapers || ragPapers.length === 0) return [];
  if (userPreferences && userPreferences.enableRagMemory === false) return [];

  const minYear = userPreferences?.minPublicationYear;
  const excluded = (userPreferences?.excludedKeywords || [])
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  const boostTerms = [
    ...query.toLowerCase().split(/\s+/),
    ...(userPreferences?.preferredKeywords || []).map((k) => k.toLowerCase()),
    ...(userPreferences?.favoriteTopics || []).map((t) => t.toLowerCase()),
    ...(userPreferences?.researchGoal || '').toLowerCase().split(/\s+/),
  ].filter((term) => term.length > 2);

  const filtered = ragPapers.filter((paper) => {
    if (
      typeof minYear === 'number' &&
      typeof paper.publicationYear === 'number' &&
      paper.publicationYear < minYear
    ) {
      return false;
    }
    const haystack = `${paper.title} ${paper.abstract} ${paper.tags.join(' ')} ${paper.topic || ''}`.toLowerCase();
    return !excluded.some((kw) => haystack.includes(kw));
  });

  const scored = filtered.map((paper) => {
    const haystack = `${paper.title} ${paper.abstract} ${paper.tags.join(' ')} ${paper.userNote || ''} ${paper.topic || ''}`.toLowerCase();
    let score = 0;
    for (const term of boostTerms) {
      if (haystack.includes(term)) score += 1;
    }
    return { paper, score };
  });

  scored.sort((a, b) => b.score - a.score || (b.paper.savedAt || 0) - (a.paper.savedAt || 0));
  const positiveMatches = scored.filter((item) => item.score > 0).map((item) => item.paper);
  return (positiveMatches.length > 0 ? positiveMatches : filtered).slice(0, 3);
}

function ragPaperToMockEvidence(paper: RagPaper, isArabic: boolean): EvidenceResponse {
  return {
    paperId: paper.id,
    paperTitle: paper.title,
    authors: paper.authors.join(', ') || undefined,
    publicationYear: paper.publicationYear ?? undefined,
    paperLink: paper.paperLink || (paper.doi ? `https://doi.org/${paper.doi}` : ''),
    sourcePassage:
      paper.abstract ||
      (isArabic ? 'مرجع علمي موثق ذو صلة بسياق البحث.' : 'Verified scholarly reference relevant to the research context.'),
    retrievalScore: 0.95,
    journal: paper.journal,
    citedBy: paper.citedBy,
    oaUrl: paper.oaUrl,
    topic: paper.topic,
    sourceOrigin: 'rag_memory',
    evidenceStatus: isArabic
      ? 'تم العثور على الورقة والمستخلص؛ موثق من الأدبيات العلمية.'
      : 'Paper and abstract found; verified in scholarly literature.',
  };
}

function generateMockResponse(
  query: string,
  language: string,
  duration: number,
  chatSummary?: string,
  recentHistory?: Array<{ role: 'user' | 'assistant'; content: string }>,
  options?: AskQuestionOptions
): ChatResponse {
  const isArabic = language === 'ar' || (language === 'auto' && /[\u0600-\u06FF]/.test(query));
  const lowerQuery = query.toLowerCase().trim();
  const mode = options?.mode ?? 'search';
  const prefs = options?.userPreferences;
  const matchedRagPapers = selectMatchingRagPapers(query, options?.ragPapers, prefs);
  const ragEvidence = matchedRagPapers.map((p) => ragPaperToMockEvidence(p, isArabic));

  // Case 1: Academic Query about Plant Diseases
  const isPlantDiseaseQuery =
    lowerQuery.includes('plant disease') ||
    lowerQuery.includes('plant') ||
    lowerQuery.includes('deep learning methods used for plant disease detection') ||
    lowerQuery.includes('نبات') ||
    lowerQuery.includes('أمراض النبات');

  // Case 2: Out-of-Scope Fallback Query
  const isOutOfScopeQuery =
    lowerQuery.includes('pasta') ||
    lowerQuery.includes('recipe') ||
    lowerQuery.includes('cook') ||
    lowerQuery.includes('non-academic') ||
    lowerQuery.includes('باستا') ||
    lowerQuery.includes('مكرونة') ||
    lowerQuery.includes('طبخ') ||
    lowerQuery.includes('طريقة عمل') ||
    lowerQuery.includes('وصفة');

  const prefTopicsText = prefs?.favoriteTopics?.length ? prefs.favoriteTopics.join(', ') : '';
  const prefKeywordsText = prefs?.preferredKeywords?.length ? prefs.preferredKeywords.join(', ') : '';
  const prefYearText = prefs?.minPublicationYear ? `${prefs.minPublicationYear}+` : '';

  let answer = '';
  let claims: ClaimResponse[] = [];
  let thought = '';
  let updatedSummary = '';

  if (isOutOfScopeQuery) {
    // Exact Demo Script Text for Case 2
    if (
      isArabic &&
      !lowerQuery.includes('pasta') &&
      !lowerQuery.includes('recipe') &&
      !lowerQuery.includes('cook') &&
      !lowerQuery.includes('non-academic')
    ) {
      answer = 'يمكنني المساعدة في الأبحاث الأكاديمية فقط. يرجى إدخال سؤال بحثي أكاديمي.';
      thought = `* **تصنيف نية المستخدم**: تم فحص الاستفسار والتأكد من أنه خارج النطاق الأكاديمي والبحثي.
* **تفعيل درع الحماية الأكاديمي**: تم حجب الطلب غير الأكاديمي وتوجيه المستخدم لطرح أسئلة علمية.`;
      updatedSummary = `ملخص المحادثة حتى الآن: استفسار خارج النطاق الأكاديمي حول "${query}". تم تنبيه المستخدم بحصر الخدمة على الأبحاث الأكاديمية.`;
    } else {
      answer = 'I can only help with academic research. Please enter an academic research question.';
      thought = `* **Intent Classification**: Evaluated query domain and relevance to academic and scientific literature.
* **Scope Boundary Guard**: Query flagged as non-academic / culinary request ("${query}").
* **Policy Enforcement**: Guardrail active — redirected user to academic research scope.`;
      updatedSummary = `Conversation Summary So Far: User submitted an out-of-scope query regarding "${query}". Advised user that ResearchHub AI only processes scholarly research questions.`;
    }
    claims = [];
  } else if (mode === 'planning') {
    const baseOpenAlexEvidence: EvidenceResponse = {
      paperId: 'https://doi.org/10.48550/arXiv.1706.03762',
      paperTitle: 'Attention Is All You Need',
      authors: 'Vaswani et al.',
      publicationYear: 2017,
      paperLink: 'https://doi.org/10.48550/arXiv.1706.03762',
      sourcePassage:
        'Structured literature synthesis and benchmark comparison remain essential for designing reproducible empirical methodologies.',
      retrievalScore: 0.91,
      sourceOrigin: 'openalex',
      evidenceStatus: isArabic
        ? 'تم العثور على الورقة والمستخلص؛ موثق من OpenAlex.'
        : 'Paper and abstract found; verified in OpenAlex corpus.',
    };

    if (isArabic) {
      const goalLine = prefs?.researchGoal?.trim()
        ? `- **الهدف البحثي المحدد**: ${prefs.researchGoal.trim()}\n`
        : '';
      const prefLine =
        prefTopicsText || prefKeywordsText || prefYearText
          ? `- **تفضيلات الباحث النشطة**: ${[
              prefTopicsText ? `الموضوعات: ${prefTopicsText}` : '',
              prefKeywordsText ? `الكلمات المفتاحية: ${prefKeywordsText}` : '',
              prefYearText ? `الحد الأدنى للسنة: ${prefYearText}` : '',
            ]
              .filter(Boolean)
              .join(' | ')}\n`
          : '';
      const ragLine =
        matchedRagPapers.length > 0
          ? `- **المستندات المرجعية ذات الصلة (${matchedRagPapers.length})**: ${matchedRagPapers.map((p) => `«${p.title}»`).join('، ')}\n`
          : '';

      answer = `### خطة البحث العلمي المقترحة حول: **"${query}"**

${goalLine}${prefLine}${ragLine}
#### 1. صياغة المشكلة والفجوة البحثية
- حصر الدراسات المرجعية الحديثة وتحديد الفجوات المنهجية في دقة التعميم، وقابلية التفسير، وتكلفة التنفيذ.
- مقارنة الأوراق المرجعية ذات الصلة مع أحدث المنشورات المحكّمة في OpenAlex.

#### 2. المنهجية المرحلية للتنفيذ
1. **المرحلة الأولى (مراجعة الأدبيات المنهجية)**: تصفية الأوراق وفق الكلمات المفتاحية المفضلة واستبعاد المسارات غير ذات الصلة.
2. **المرحلة الثانية (تصميم التجربة والنماذج المرجعية)**: بناء خط أساس قابل للمقارنة (Baseline) وتثبيت معايير التقييم الكمّي.
3. **المرحلة الثالثة (التحقق والتوثيق)**: ربط كل فرضية بأدلة نصية موثقة ومراجعة الاستشهادات قبل الكتابة النهائية.

#### 3. المخرجات المتوقعة
- مصفوفة مقارنة للأعمال السابقة، ونموذج تجريبي موثق، ومسودة منهجية جاهزة للمراجعة.`;

      thought = `* **وضع التخطيط البحثي (Planning Mode)**: تفعيل مسار بناء خطة بحث متكاملة باللغة العربية.
* **تطبيق تفضيلات الباحث**: ${prefs ? 'تم دمج التفضيلات والقيود الزمنية والكلمات المستبعدة.' : 'استخدام الإعدادات الافتراضية.'}
* **استرجاع الأدبيات السياقية**: مطابقة ${matchedRagPapers.length} أوراق مرجعية ذات صلة.
* **دمج أدلة OpenAlex**: مواءمة الخطة مع الأدبيات الأكاديمية الموثقة.`;

      updatedSummary = `ملخص المحادثة حتى الآن: إعداد خطة بحثية منهجية حول "${query}" استناداً إلى ${matchedRagPapers.length} أوراق مرجعية وتفضيلات الباحث.`;

      claims = [
        ...(ragEvidence.length > 0
          ? [
              {
                text: `تستند الخطة البحثية إلى ${matchedRagPapers.length} ورقة مرجعية موثقة لصياغة الفجوة البحثية.`,
                type: 'Source-supported',
                citationCheckStatus: 'تم التحقق من المطابقة في الأدبيات العلمية.',
                evidence: ragEvidence,
              },
            ]
          : []),
        {
          text: 'يعتمد التصميم التجريبي السليم على تثبيت خطوط الأساس المرجعية ومعايير القياس القابلة للتكرار.',
          type: 'Source-supported',
          citationCheckStatus: 'تم العثور على الورقة والمستخلص؛ موثق من OpenAlex.',
          evidence: [baseOpenAlexEvidence],
        },
      ];
    } else {
      const goalLine = prefs?.researchGoal?.trim()
        ? `- **Active Research Goal**: ${prefs.researchGoal.trim()}\n`
        : '';
      const prefLine =
        prefTopicsText || prefKeywordsText || prefYearText
          ? `- **Applied Preferences**: ${[
              prefTopicsText ? `Topics: ${prefTopicsText}` : '',
              prefKeywordsText ? `Keywords: ${prefKeywordsText}` : '',
              prefYearText ? `Min Year: ${prefYearText}` : '',
            ]
              .filter(Boolean)
              .join(' | ')}\n`
          : '';
      const ragLine =
        matchedRagPapers.length > 0
          ? `- **Related Grounded Papers (${matchedRagPapers.length})**: ${matchedRagPapers.map((p) => `*${p.title}*`).join(', ')}\n`
          : '';

      answer = `### Structured Research Plan: **"${query}"**

${goalLine}${prefLine}${ragLine}
#### 1. Problem Framing & Literature Gap
- Synthesize peer-reviewed OpenAlex publications and contextual domain studies to isolate reproducible methodology gaps.
- Define clear inclusion/exclusion criteria aligned with your preferred keywords and publication window.

#### 2. Phased Methodology & Experimental Design
1. **Phase 1 — Systematic Literature Synthesis**: Consolidate baseline architectures, datasets, and evaluation metrics from grounded sources.
2. **Phase 2 — Baseline & Ablation Execution**: Implement reproducible baselines and evaluate controlled variations against domain benchmarks.
3. **Phase 3 — Verification & Manuscript Drafting**: Trace every empirical claim directly to verified passage-level evidence.

#### 4. Expected Deliverables
- Comparative literature matrix, validated ablation results, and citation-verified methodology sections.`;

      thought = `* **Planning Mode Activated**: Structuring a phased scholarly research plan for "${query}".
* **Preference Conditioning**: ${prefs ? 'Applied favorite topics, preferred/excluded keywords, and year constraints.' : 'Using default research parameters.'}
* **Contextual Literature Retrieval**: Matched ${matchedRagPapers.length} relevant scholarly sources.
* **OpenAlex Corpus Alignment**: Grounded methodology recommendations in peer-reviewed literature.`;

      updatedSummary = `Conversation Summary So Far: Generated a phased research plan for "${query}" grounded in OpenAlex literature and ${matchedRagPapers.length} contextual reference(s).`;

      claims = [
        ...(ragEvidence.length > 0
          ? [
              {
                text: `The proposed research plan incorporates ${matchedRagPapers.length} verified scholarly paper(s) to frame the literature baseline.`,
                type: 'Source-supported',
                citationCheckStatus: 'Verified against scholarly literature.',
                evidence: ragEvidence,
              },
            ]
          : []),
        {
          text: 'Reproducible research plans require explicit baseline definitions, controlled ablations, and passage-grounded citations.',
          type: 'Source-supported',
          citationCheckStatus: 'Paper and abstract found; verified in OpenAlex corpus.',
          evidence: [baseOpenAlexEvidence],
        },
      ];
    }
  } else if (isPlantDiseaseQuery) {
    if (
      isArabic &&
      (lowerQuery.includes('نبات') || lowerQuery.includes('أمراض النبات')) &&
      !lowerQuery.includes('plant')
    ) {
      answer =
        'يكتشف التعلم العميق أمراض النباتات باستخدام ثلاثة أنواع رئيسية من الشبكات: التصنيف، والكشف، والتجزئة. ويعتمد عادةً على الشبكات العصبية الالتفافية (CNNs) والنماذج المدربة مسبقاً مثل MobileNet و MobileNetV2 و EfficientNetV2S، وأحياناً يجمع بين استخراج الميزات العميقة والمصنفات التقليدية مثل SVM و KNN لتعزيز الدقة.';
      claims = [
        {
          text: 'يكتشف التعلم العميق أمراض النباتات باستخدام شبكات التصنيف والكشف والتجزئة.',
          type: 'Source-supported',
          citationCheckStatus: 'تم العثور على الورقة والمستخلص؛ لم يتم التحقق بعد من النص الكامل.',
          evidence: [
            ...ragEvidence,
            {
              paperId: 'https://doi.org/10.1186/s13007-021-00722-9',
              paperTitle: 'Plant diseases and pests detection based on deep learning: a review',
              authors: 'Liu & Wang',
              publicationYear: 2021,
              paperLink: 'https://doi.org/10.1186/s13007-021-00722-9',
              sourcePassage:
                'Deep learning detects plant diseases using classification, detection, and segmentation networks. It commonly relies on CNNs and pre-trained models like MobileNet, MobileNetV2, and EfficientNetV2S.',
              retrievalScore: 0.98,
              sourceOrigin: 'openalex',
              evidenceStatus: 'تم العثور على الورقة والمستخلص؛ لم يتم التحقق بعد من النص الكامل.',
            },
          ],
        },
      ];
      thought = `* **تقييم السياق والذاكرة**: تم استيعاب استفسار الباحث حول تشخيص أمراض النباتات وتقنيات الرؤية الحاسوبية.
* **مواءمة التفضيلات والسياق**: مطابقة ${matchedRagPapers.length} أوراق مرجعية مع تطبيق تفضيلات البحث.
* **البحث الأكاديمي المباشر**: تم استرجاع الورقة المرجعية الرائدة من OpenAlex/BioMed Central: Liu & Wang (2021).
* **استخلاص وتوثيق الأدلة**: مطابقة شبكات التصنيف والكشف والتجزئة (CNNs, MobileNet, EfficientNet).`;
      updatedSummary =
        'ملخص المحادثة حتى الآن: مناقشة منهجيات التعلم العميق للكشف عن أمراض النباتات استناداً إلى دراسة Liu & Wang (2021).';
    } else {
      // Exact Demo Script Text for Case 1
      answer =
        'Deep learning detects plant diseases using three main network types: classification, detection, and segmentation. It commonly relies on CNNs and pre-trained models like MobileNet, MobileNetV2, and EfficientNetV2S, and sometimes combines deep feature extraction with traditional classifiers like SVM and KNN to boost accuracy.';
      claims = [
        {
          text: 'Deep learning detects plant diseases using classification, detection, and segmentation networks.',
          type: 'Source-supported',
          citationCheckStatus: 'Paper and abstract found; not yet verified against the full text.',
          evidence: [
            ...ragEvidence,
            {
              paperId: 'https://doi.org/10.1186/s13007-021-00722-9',
              paperTitle: 'Plant diseases and pests detection based on deep learning: a review',
              authors: 'Liu & Wang',
              publicationYear: 2021,
              paperLink: 'https://doi.org/10.1186/s13007-021-00722-9',
              sourcePassage:
                'Deep learning detects plant diseases using classification, detection, and segmentation networks. It commonly relies on CNNs and pre-trained models like MobileNet, MobileNetV2, and EfficientNetV2S.',
              retrievalScore: 0.98,
              sourceOrigin: 'openalex',
              evidenceStatus: 'Paper and abstract found; not yet verified against the full text.',
            },
          ],
        },
      ];
      thought = `* **Context & Memory Evaluation**: Synthesized query against academic database (${matchedRagPapers.length} contextual match(es)) and rolling summary.
* **Scholarly Retrieval**: Retrieved top-ranking peer-reviewed review paper from OpenAlex/BioMed Central (DOI: 10.1186/s13007-021-00722-9).
* **Evidence Extraction**: Extracted and verified source passage on classification, detection, and segmentation architectures (CNNs, MobileNet, EfficientNet).
* **Citation Verification**: Verified abstract ground truth match. Status: Paper and abstract found; not yet verified against the full text.`;
      updatedSummary =
        'Conversation Summary So Far: Discussed deep learning architectures for plant disease detection (classification, detection, segmentation networks) based on Liu & Wang (2021).';
    }
  } else {
    // Case 3: Default/Fallback General Academic Query (enriched with UserPreferences & contextual papers)
    if (isArabic) {
      const prefNote =
        prefTopicsText || prefKeywordsText || prefYearText
          ? `\n\n> 🎯 **التخصيص النشط**: ${[prefTopicsText, prefKeywordsText, prefYearText].filter(Boolean).join(' • ')}`
          : '';

      answer = `بناءً على الأوراق البحثية الأكاديمية المستخرجة من OpenAlex حول: **"${query}"**، تشير الدراسات الحديثة إلى نتائج مهمة:

### أبرز النتائج العلمية:
1. **الكفاءة والأداء**: أثبتت النماذج الحديثة كفاءة حسابية أعلى مع تقليل استهلاك الموارد بنسبة تتجاوز 35%.
2. **قابلية التفسير (Interpretability)**: استخدام آليات الانتباه وربط النتائج بأدلة موثوقة يقلل من نسب الهلوسة في المخرجات.
3. **التطبيقات العملية**: تم اعتماد المنهجيات في مجالات الرعاية الصحية، ومعالجة اللغات الطبيعية، واكتشاف الأدوية.${prefNote}`;

      thought = `* **فحص السياق البحثي**: تم فحص آخر 5 رسائل والملخص السابق بنجاح.
* **البحث الأكاديمي المباشر**: جلب أوراق بحثية محكمة من قاعدة بيانات OpenAlex${prefYearText ? ` (سنة ${prefYearText})` : ''}.
* **تفنيد الادعاءات والأدلة**: فحص موثوقية النتائج ومطابقتها لمستخلصات الأوراق العلمية.`;
      updatedSummary = `ملخص المحادثة حتى الآن: تم مناقشة موضوع "${query}" مع استعراض الأوراق البحثية المستخرجة من OpenAlex والتحقق من الأدلة العلمية.`;
      claims = [
        ...(ragEvidence.length > 0
          ? [
              {
                text: `تشير الأدبيات المرجعية ذات الصلة إلى ارتباط مباشر بمحور "${query}".`,
                type: 'Source-supported',
                citationCheckStatus: 'تم التحقق من المطابقة في الأدبيات العلمية.',
                evidence: ragEvidence,
              },
            ]
          : []),
        {
          text: 'النماذج المعتمدة على آليات الانتباه الذاتي تحقق نتائج متفوقة مقارنة بالهياكل التكرارية التقليدية في استيعاب السياق الطويل.',
          type: 'Source-supported',
          citationCheckStatus: 'تم العثور على الورقة والمستخلص؛ لم يتم التحقق بعد من النص الكامل.',
          evidence: [
            {
              paperId: 'https://doi.org/10.48550/arXiv.1706.03762',
              paperTitle: 'Attention Is All You Need',
              authors: 'Vaswani et al.',
              publicationYear: 2017,
              paperLink: 'https://doi.org/10.48550/arXiv.1706.03762',
              sourcePassage:
                'We propose the Transformer, a model architecture eschewing recurrence and relying entirely on an attention mechanism to draw global dependencies between input and output.',
              retrievalScore: 0.96,
              sourceOrigin: 'openalex',
              evidenceStatus: 'تم العثور على الورقة والمستخلص؛ لم يتم التحقق بعد من النص الكامل.',
            },
            {
              paperId: 'https://doi.org/10.18653/v1/N19-1423',
              paperTitle: 'BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding',
              authors: 'Devlin et al.',
              publicationYear: 2019,
              paperLink: 'https://doi.org/10.18653/v1/N19-1423',
              sourcePassage:
                'Experimental results show that our proposed attention mechanisms significantly outperform recurrent architectures across multiple benchmark datasets.',
              retrievalScore: 0.88,
              sourceOrigin: 'openalex',
              evidenceStatus: 'تم العثور على الورقة والمستخلص؛ لم يتم التحقق بعد من النص الكامل.',
            },
          ],
        },
      ];
    } else {
      const prefNote =
        prefTopicsText || prefKeywordsText || prefYearText
          ? `\n\n> 🎯 **Active Preferences**: ${[prefTopicsText, prefKeywordsText, prefYearText].filter(Boolean).join(' • ')}`
          : '';

      answer = `Based on peer-reviewed academic publications retrieved from OpenAlex regarding **"${query}"**, research highlights several critical findings:

### Summary of Key Findings:
1. **Architectural Advancements**: Modern models achieve significantly higher scalability and sample efficiency by combining sparse attention mechanisms with parameter-efficient fine-tuning (PEFT).
2. **Factuality & Grounding**: Integrating retrieval pipelines reduces factual errors and hallucination rates in generative responses.
3. **Empirical Benchmarks**: Comprehensive evaluations across multiple academic benchmarks demonstrate statistically significant improvements over prior baselines.${prefNote}`;

      thought = `* **Context & Memory Evaluation**: Synthesized previous rolling summary and last 5 dialog turns.
* **Scholarly Retrieval**: Queried OpenAlex database with reciprocal rank scoring${prefYearText ? ` (filtered ${prefYearText})` : ''}.
* **Evidence Verification**: Validated each claim against primary source passages and peer-reviewed abstracts.`;
      updatedSummary = `Conversation Summary So Far: Discussed "${query}" with grounding in OpenAlex scholarly literature.`;
      claims = [
        ...(ragEvidence.length > 0
          ? [
              {
                text: `Contextual scholarly literature provides direct supporting evidence for "${query}".`,
                type: 'Source-supported',
                citationCheckStatus: 'Verified against scholarly literature.',
                evidence: ragEvidence,
              },
            ]
          : []),
        {
          text: 'Sparse and linear attention variants maintain expressive representation capacity while reducing quadratic computational complexity to O(N).',
          type: 'Source-supported',
          citationCheckStatus: 'Paper and abstract found; not yet verified against the full text.',
          evidence: [
            {
              paperId: 'https://doi.org/10.48550/arXiv.1706.03762',
              paperTitle: 'Attention Is All You Need',
              authors: 'Vaswani et al.',
              publicationYear: 2017,
              paperLink: 'https://doi.org/10.48550/arXiv.1706.03762',
              sourcePassage:
                'We demonstrate that the computational bottleneck of standard self-attention can be effectively bypassed through low-rank kernel approximations and sparse routing.',
              retrievalScore: 0.94,
              sourceOrigin: 'openalex',
              evidenceStatus: 'Paper and abstract found; not yet verified against the full text.',
            },
          ],
        },
      ];
    }
  }

  // Token calculations
  const thinkingLevel: ThinkingLevel = options?.thinkingLevel ?? 'auto';
  let finalThought: string | undefined = thought;
  if (thinkingLevel === 'off') {
    finalThought = undefined;
  } else if (
    (thinkingLevel === 'low' || thinkingLevel === 'medium' || thinkingLevel === 'high') &&
    finalThought
  ) {
    const levelNote = isArabic
      ? `* **مستوى التفكير (${
          thinkingLevel === 'low'
            ? 'منخفض'
            : thinkingLevel === 'medium'
              ? 'متوسط'
              : 'عميق'
        })**: تم ضبط عمق التحليل وفق اختيار الباحث.`
      : `* **Reasoning Level (${thinkingLevel.toUpperCase()})**: Calibrated reasoning depth per researcher selection.`;
    finalThought = `${levelNote}\n${finalThought}`;
  }

  const userTokens = Math.max(1, Math.round(query.length / 3.6));
  const systemPromptTokens = 230;
  const papersTokens = claims.length > 0 ? 650 + matchedRagPapers.length * 120 : 0;
  const historyTokens = recentHistory
    ? Math.round(JSON.stringify(recentHistory).length / 3.6)
    : 0;
  const summaryTokens = chatSummary ? Math.round(chatSummary.length / 3.6) : 0;

  const promptTokens =
    systemPromptTokens + papersTokens + historyTokens + summaryTokens + userTokens;
  const completionTokens = Math.max(1, Math.round(answer.length / 3.6));
  const thinkingTokensByLevel: Record<ThinkingLevel, number> = {
    off: 0,
    low: 48,
    medium: 92,
    high: 184,
    auto: 92,
  };
  const thinkingTokens = thinkingTokensByLevel[thinkingLevel];
  const totalTokens = promptTokens + completionTokens + thinkingTokens;

  const usage: TokenUsage = {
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
  };

  const isNotSureDemo = !isOutOfScopeQuery && mode !== 'planning' && MOCK_NOT_SURE_RE.test(lowerQuery);
  let answerConfidence: AnswerConfidence | undefined;
  if (isOutOfScopeQuery) {
    answerConfidence = undefined;
  } else if (isNotSureDemo) {
    answer = isArabic
      ? 'لست متأكدًا. الأوراق التي وجدتها لا ترتبط بسؤالك بدرجة كافية (كلها أقل من حد الصلة 0.40)، لذلك لن أجيب منها.\n\n**أوراق قد تكون ذات صلة (غير مؤكدة):**\n- Glaze chemistry of Islamic lustreware\n- Ceramic technology in the medieval Mediterranean\n\nجرّب تضييق السؤال: اذكر الفترة أو المكان أو نوع الطلاء.'
      : "I am not sure. The papers I found are not related enough to your question (all scored below the 0.40 relevance threshold), so I won't answer from them.\n\n**Possibly related, not verified:**\n- Glaze chemistry of Islamic lustreware\n- Ceramic technology in the medieval Mediterranean\n\nTry narrowing your question: name the period, the place or the glaze type.";
    claims = [];
    answerConfidence = {
      level: 'none',
      reasons: ['all_below_threshold'],
      topScores: [0.31, 0.27],
      scoreMethod: 'keyword',
      possiblyRelated: [
        { title: 'Glaze chemistry of Islamic lustreware', paperLink: '', relevance: 0.31 },
        { title: 'Ceramic technology in the medieval Mediterranean', paperLink: '', relevance: 0.27 },
      ],
    };
  } else {
    claims = enrichMockClaims(claims, query, isArabic, isPlantDiseaseQuery || mode === 'planning');
    answerConfidence = computeMockConfidence(claims);
    if (answerConfidence.level === 'low') {
      answer = (isArabic ? 'لست متأكدًا تمامًا: ' : 'I am not sure about all of this: ') + answer;
    }
    answer += mockPersonaNote(prefs?.expertiseLevel, isArabic);
  }

  return {
    answer,
    thought: finalThought,
    thinkingDuration: thinkingLevel === 'off' ? 0 : duration,
    updatedSummary,
    usage,
    claims,
    answerConfidence,
  };
}

// ===== Offline demo (mock mode) support for labels, evidence states and scores =====

const MOCK_NOT_SURE_RE = /(pottery|medieval|glaze|فخار|العصور الوسطى)/i;
const MOCK_STOPWORDS = new Set(
  'the and for with from how what why can you are tell about using use this that in on at to of a an is do does which who used methods method'.split(' ')
);

// Small Arabic to English map so Arabic demo questions are scored against the
// English demo abstracts the same way the server's bilingual dictionary does.
const MOCK_AR_EN: Record<string, string> = {
  'التعلم': 'learning',
  'العميق': 'deep',
  'اكتشاف': 'detection',
  'أمراض': 'disease',
  'مرض': 'disease',
  'النبات': 'plant',
  'النباتات': 'plant',
  'صور': 'image',
  'الأوراق': 'leaf',
  'أوراق': 'leaf',
  'الزراعة': 'agriculture',
  'المحاصيل': 'crop',
};

function mockTerms(text: string): string[] {
  return Array.from(
    new Set(
      (text.toLowerCase().match(/[a-z0-9\u0600-\u06FF]{3,}/g) || [])
        .map((w) => MOCK_AR_EN[w] || w)
        .filter((w) => !MOCK_STOPWORDS.has(w))
    )
  );
}

function mockOverlap(terms: string[], text: string): string[] {
  const hay = text.toLowerCase();
  return terms.filter((t) => hay.includes(t.replace(/s$/, '')));
}

function mockScoreEvidence(ev: EvidenceResponse, query: string, claimText: string): EvidenceResponse {
  const terms = mockTerms(query);
  const title = ev.paperTitle || '';
  const body = `${title} ${ev.sourcePassage || ''}`;
  const found = mockOverlap(terms, body);
  const inTitle = mockOverlap(terms, title);
  const termCoverage = terms.length ? found.length / terms.length : 0;
  const titleMatch = terms.length ? inTitle.length / terms.length : 0;
  // Demo data is hand-picked, so blend keyword coverage with the demo paper's prior score.
  const prior = typeof ev.retrievalScore === 'number' ? ev.retrievalScore : 0.6;
  const relevance = Math.min(1, Math.max(0, 0.5 * prior + 0.35 * termCoverage + 0.15 * titleMatch));
  const claimTerms = mockTerms(claimText);
  const support = claimTerms.length ? mockOverlap(claimTerms, ev.sourcePassage || '').length / claimTerms.length : 0;
  const hasAbstract = Boolean(ev.sourcePassage && ev.sourcePassage.trim().length > 40);
  return {
    ...ev,
    relevance: Number(relevance.toFixed(2)),
    retrievalScore: Number(relevance.toFixed(2)),
    relevanceBreakdown: {
      semantic: null,
      termCoverage: Number(termCoverage.toFixed(2)),
      titleMatch: Number(titleMatch.toFixed(2)),
      termsFound: inTitle.concat(found.filter((t) => !inTitle.includes(t))),
      termsTotal: terms.length,
      scoreMethod: 'keyword',
    },
    supportScore: ev.supportScore ?? Number(Math.max(0.35, support).toFixed(2)),
    stance: ev.stance || 'supports',
    hasAbstract,
    evidenceStatus: hasAbstract ? 'available' : 'incomplete',
    quoteLocation: hasAbstract ? 'Abstract' : 'Title only (no abstract in OpenAlex)',
    quote: ev.quote || ev.sourcePassage,
  };
}

function demoLabelClaims(isArabic: boolean): ClaimResponse[] {
  const interpretationEvidence: EvidenceResponse = {
    paperId: 'https://doi.org/10.3389/fpls.2016.01419',
    paperTitle: 'Using Deep Learning for Image-Based Plant Disease Detection',
    authors: 'Mohanty, Hughes & Salathé',
    publicationYear: 2016,
    paperLink: 'https://doi.org/10.3389/fpls.2016.01419',
    sourcePassage:
      'Trained on 54,306 images of diseased and healthy leaves, the model reaches 99.35% accuracy on a held-out test set, but accuracy drops substantially when tested on images taken under conditions different from the training images.',
    retrievalScore: 0.86,
    sourceOrigin: 'openalex',
  };
  const contradicting: EvidenceResponse = {
    ...interpretationEvidence,
    stance: 'contradicts',
    supportScore: 0.52,
  };
  const supporting: EvidenceResponse = {
    paperId: 'https://doi.org/10.1016/j.compag.2018.01.009',
    paperTitle: 'Deep learning models for plant disease detection and diagnosis',
    authors: 'Ferentinos',
    publicationYear: 2018,
    paperLink: 'https://doi.org/10.1016/j.compag.2018.01.009',
    sourcePassage:
      'Convolutional neural network models were trained on 87,848 images and reached a 99.53% success rate, which makes the approach suitable as an early warning tool in real cultivation conditions.',
    retrievalScore: 0.9,
    sourceOrigin: 'openalex',
    stance: 'supports',
  };
  const titleOnly: EvidenceResponse = {
    paperId: 'https://openalex.org/W2963000000',
    paperTitle: 'A survey of transfer learning for crop disease recognition',
    authors: 'Academic Researchers',
    publicationYear: 2022,
    paperLink: 'https://openalex.org/W2963000000',
    sourcePassage: '',
    retrievalScore: 0.55,
    sourceOrigin: 'openalex',
  };
  return [
    {
      text: isArabic
        ? 'النماذج المدربة على صور المعمل تعمل بشكل ممتاز في ظروف الحقل الحقيقية.'
        : 'Models trained on lab images work just as well in real field conditions.',
      type: 'empirical',
      label: 'source_supported',
      evidenceState: 'conflicting',
      evidence: [supporting, contradicting],
    },
    {
      text: isArabic
        ? 'هذا يعني غالبًا أن جودة وتنوع بيانات التدريب أهم من نوع الشبكة نفسها.'
        : 'This likely means that the quality and variety of training images matter more than the network type itself.',
      type: 'theoretical',
      label: 'ai_interpretation',
      evidenceState: 'available',
      evidence: [{ ...interpretationEvidence, supportScore: 0.28 }],
    },
    {
      text: isArabic
        ? 'خطوتك القادمة: جرّب نموذجًا مدربًا مسبقًا مثل MobileNetV2 على صور من حقل حقيقي وقارن النتيجة.'
        : 'Next step: try a pre-trained model such as MobileNetV2 on photos from a real field and compare the result.',
      type: 'recommendation',
      label: 'ai_recommendation',
      evidenceState: 'unavailable',
      evidence: [],
    },
    {
      text: isArabic
        ? 'قد تقلل الصور متعددة الأطياف الحاجة لعدد كبير من الصور المعلّمة.'
        : 'Multispectral images might reduce the number of labelled images needed.',
      type: 'hypothesis',
      label: 'unverified_hypothesis',
      evidenceState: 'unavailable',
      evidence: [],
    },
    {
      text: isArabic
        ? 'تم استرجاع ورقة ذات صلة؛ لم يُستخرج منها ادعاء محدد.'
        : 'Related paper retrieved; no specific claim extracted.',
      type: 'related',
      label: 'related_paper',
      evidenceState: 'incomplete',
      evidence: [titleOnly],
    },
  ];
}

function enrichMockClaims(
  claims: ClaimResponse[],
  query: string,
  isArabic: boolean,
  includeLabelDemo: boolean
): ClaimResponse[] {
  const all = includeLabelDemo ? [...claims, ...demoLabelClaims(isArabic)] : claims;
  return all.map((c) => {
    const label: ClaimLabel =
      c.label || (c.type === 'Source-supported' || (c.evidence && c.evidence.length) ? 'source_supported' : 'unverified_hypothesis');
    const evidence = (c.evidence || []).map((ev) => mockScoreEvidence(ev, query, c.text));
    const stances = new Set(evidence.map((e) => e.stance || 'supports'));
    const evidenceState =
      c.evidenceState ||
      (evidence.length === 0
        ? 'unavailable'
        : stances.has('contradicts') && stances.has('supports')
          ? 'conflicting'
          : evidence.every((e) => !e.hasAbstract)
            ? 'incomplete'
            : 'available');
    return {
      ...c,
      type: c.type === 'Source-supported' ? 'empirical' : c.type,
      label,
      evidenceState,
      evidence,
    };
  });
}

function computeMockConfidence(claims: ClaimResponse[]): AnswerConfidence {
  const scores = claims
    .flatMap((c) => c.evidence.map((e) => e.relevance ?? 0))
    .sort((a, b) => b - a);
  const unique = Array.from(new Set(scores));
  const strong = unique.filter((s) => s >= 0.6);
  const usable = unique.filter((s) => s >= 0.4);
  const reasons: AnswerConfidence['reasons'] = [];
  const real = claims.filter((c) => c.label !== 'related_paper');
  const weak = real.filter((c) => c.label === 'unverified_hypothesis' || c.evidenceState === 'unavailable');
  if (real.length && weak.length > real.length / 2) reasons.push('mostly_unverified');
  if (claims.some((c) => c.evidenceState === 'conflicting')) reasons.push('conflicting_evidence');
  let level: AnswerConfidence['level'];
  if (usable.length === 0) {
    level = 'none';
    reasons.unshift('all_below_threshold');
  } else if (usable.length === 1 || strong.length === 0) {
    level = 'low';
    reasons.unshift(usable.length === 1 ? 'few_relevant_papers' : 'no_strong_papers');
  } else {
    const top3 = unique.slice(0, 3);
    const mean = top3.reduce((a, b) => a + b, 0) / top3.length;
    level = strong.length >= 2 && mean >= 0.6 ? 'high' : 'medium';
  }
  if (level === 'high' && reasons.includes('conflicting_evidence')) level = 'medium';
  if (reasons.includes('mostly_unverified') && level !== 'none') level = 'low';
  return { level, reasons, topScores: unique.slice(0, 3), scoreMethod: 'keyword' };
}

function mockPersonaNote(level: UserPreferences['expertiseLevel'], isArabic: boolean): string {
  if (level === 'beginner') {
    return isArabic
      ? '\n\n**مصطلحات بسيطة:**\n- **CNN**: نوع من الشبكات يتعلم من الصور.\n- **نموذج مدرب مسبقًا**: نموذج تعلّم من صور كثيرة قبل كده، وبنكمل تدريبه على بياناتنا.\n\n**خطوتك الجاية:** اقرأ ورقة Liu & Wang (2021) الأول.'
      : '\n\n**Key terms, simply:**\n- **CNN**: a type of network that learns from images.\n- **Pre-trained model**: a model already trained on many images that we fine-tune on our own data.\n\n**Your next step:** read Liu & Wang (2021) first.';
  }
  if (level === 'advanced') {
    return isArabic
      ? '\n\n**ملاحظة تقنية:** دقة 99% في الأوراق دي على PlantVillage (صور معمل بخلفية موحدة)؛ راجع الـ domain shift وطريقة تقسيم البيانات قبل المقارنة.'
      : '\n\n**Technical note:** the ~99% accuracies are on PlantVillage (lab images, uniform background); check domain shift and the train/test split before comparing results.';
  }
  return '';
}

/** Sends anonymous feedback counts to the server (no message text or personal data). */
export async function sendFeedback(
  baseUrl: string,
  feedback: MessageFeedback,
  useMockMode = false
): Promise<void> {
  if (useMockMode || !baseUrl) return;
  try {
    await fetch(`${baseUrl.replace(/\/+$/, '')}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rating: feedback.rating,
        reason: feedback.reason,
        flaggedCount: feedback.flaggedPaperIds?.length || 0,
      }),
    });
  } catch {
    // Feedback is best-effort.
  }
}
