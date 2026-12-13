import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import handleRequest, {
  buildFinalClaims,
  buildPrompt,
  cleanFinalAnswer,
  searchOpenAlex,
  normalizeThinkingLevel,
  buildGeminiThinkingConfig,
  buildOpenRouterReasoning,
  getModelThinkingCapabilities,
} from '../server.mjs';
import { clearRagSessionCache } from '../ragMemory.mjs';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearRagSessionCache();
});

/**
 * Start an ephemeral HTTP server on 127.0.0.1:0 for deterministic integration tests.
 * @param {(baseUrl: string) => Promise<void>} fn
 */
async function withTestServer(fn) {
  const server = http.createServer(handleRequest);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * Perform a local HTTP request using node:http so globalThis.fetch mocks only intercept outbound APIs.
 * @param {string} baseUrl
 * @param {string} method
 * @param {string} routePath
 * @param {object} [body]
 * @returns {Promise<{ status: number, headers: object, rawBody: string }>}
 */
function httpCall(baseUrl, method, routePath, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(routePath, baseUrl);
    const payload = body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const req = http.request(
      url,
      {
        method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        let rawBody = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          rawBody += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, rawBody });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Parse SSE `data: ...` lines into JSON event objects.
 * @param {string} rawSse
 * @returns {object[]}
 */
function parseSseEvents(rawSse) {
  return rawSse
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));
}

/**
 * Build a mocked Gemini SSE ReadableStream Response.
 * @param {string} answerText
 * @param {object} metadata
 * @returns {Response}
 */
function createMockGeminiSseResponse(answerText, metadata) {
  const fullText = `${answerText}\n<<<METADATA>>>\n${JSON.stringify(metadata)}\n<<<END_METADATA>>>`;
  const mid = Math.max(1, Math.floor(fullText.length / 2));
  const chunks = [fullText.slice(0, mid), fullText.slice(mid)];
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      for (const piece of chunks) {
        const payload = JSON.stringify({
          candidates: [{ content: { parts: [{ text: piece }] } }],
        });
        controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

test('GET /api returns 200 with endpoints.ragIndex === "/api/rag/index"', async () => {
  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'GET', '/api');
    assert.equal(res.status, 200);
    const json = JSON.parse(res.rawBody);
    assert.equal(json.status, 'online');
    assert.equal(json.endpoints.ragIndex, '/api/rag/index');
    assert.equal(json.endpoints.ask, '/api/chat/ask');
    assert.equal(json.endpoints.askStream, '/api/chat/ask-stream');
  });
});

test('POST /api/rag/index returns 400 on invalid payloads and 200 with extracted keywords and embedding on valid paper', async () => {
  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes(':embedContent')) {
      return new Response(
        JSON.stringify({ embedding: { values: [0.12, 0.34, 0.56] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  await withTestServer(async (baseUrl) => {
    const badMissing = await httpCall(baseUrl, 'POST', '/api/rag/index', {});
    assert.equal(badMissing.status, 400);

    const badEmpty = await httpCall(baseUrl, 'POST', '/api/rag/index', {
      paper: { title: '   ', abstract: '' },
    });
    assert.equal(badEmpty.status, 400);

    const badJson = await httpCall(baseUrl, 'POST', '/api/rag/index', '{not-json');
    assert.equal(badJson.status, 400);

    const goodEn = await httpCall(baseUrl, 'POST', '/api/rag/index', {
      apiKey: 'test-gemini-key',
      paper: {
        id: 'rag-cnn-1',
        title: 'Deep Learning for Plant Disease Detection',
        topic: 'Computer Vision',
        tags: ['CNN', 'agriculture'],
        abstract: 'Convolutional neural networks achieve strong plant disease detection accuracy.',
      },
    });
    assert.equal(goodEn.status, 200);
    const enJson = JSON.parse(goodEn.rawBody);
    assert.equal(enJson.id, 'rag-cnn-1');
    assert.ok(Array.isArray(enJson.keywords) && enJson.keywords.length > 0);
    assert.ok(enJson.keywords.includes('plant'));
    assert.ok(typeof enJson.summary === 'string' && enJson.summary.includes('Convolutional'));
    assert.deepEqual(enJson.embedding, [0.12, 0.34, 0.56]);
    assert.equal(enJson.embeddingModel, 'gemini-embedding-001');

    // Bilingual Arabic paper without API key falls back to null embedding cleanly
    globalThis.fetch = async () => new Response('not found', { status: 404 });
    const goodAr = await httpCall(baseUrl, 'POST', '/rag/index', {
      paper: {
        id: 'rag-ar-1',
        title: 'خوارزمية مستعمرة النحل الاصطناعي في اتخاذ القرار',
        abstract: 'تطبيق الذكاء الاصطناعي في تحسين القرارات المؤسسية.',
      },
    });
    assert.equal(goodAr.status, 200);
    const arJson = JSON.parse(goodAr.rawBody);
    assert.equal(arJson.id, 'rag-ar-1');
    assert.ok(arJson.keywords.includes('artificial'));
    assert.equal(arJson.embedding, null);
    assert.equal(arJson.embeddingModel, null);
  });
});

test('POST /api/chat/ask in mode: "planning" with ragPapers when OpenAlex returns 0 results grounds claims in RAG memory', async () => {
  const fetchedUrls = [];
  let capturedGeminiBody = null;

  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    fetchedUrls.push(urlStr);

    if (urlStr.startsWith('https://api.openalex.org/works')) {
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes(':streamGenerateContent')) {
      capturedGeminiBody = JSON.parse(init.body);
      return createMockGeminiSseResponse(
        '### Methodology Comparison\nComparing saved CNN and ViT baselines.\n### Research Gaps\nLimited cross-farm generalization.\n### Future Roadmap\nPhase 1: Domain adaptation experiments.',
        {
          updatedSummary: 'Planned future plant disease research using 2 saved RAG papers.',
          claims: [
            {
              text: 'CNN baseline achieves high accuracy on curated leaf datasets.',
              type: 'empirical',
              paperId: 'rag-paper-1',
            },
          ],
        }
      );
    }

    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'Build a future research plan comparing my saved papers on plant disease detection',
      language: 'en',
      mode: 'planning',
      guestSessionId: 'guest-plan-1',
      model: 'gemini-2.5-flash',
      apiKey: 'test-gemini-key',
      userPreferences: {
        enableRagMemory: true,
        favoriteTopics: ['Computer Vision'],
        researchGoal: 'Improve field generalization in crop leaf diagnostics',
      },
      ragPapers: [
        {
          id: 'rag-paper-1',
          title: 'Plant Disease Detection with CNNs',
          topic: 'Computer Vision',
          tags: ['CNN', 'plant disease'],
          authors: ['Alice Smith'],
          year: 2024,
          citedBy: 50,
          paperLink: 'https://example.org/papers/cnn-plant',
          oaUrl: 'https://example.org/oa/cnn-plant.pdf',
          journal: 'AgriAI Journal',
          abstract: 'CNNs classify crop leaf diseases under controlled lighting.',
          userNote: 'Primary CNN baseline.',
        },
        {
          id: 'rag-paper-2',
          title: 'Vision Transformers for Crop Pathology',
          topic: 'Computer Vision',
          tags: ['ViT', 'plant disease'],
          authors: ['Bob Lee'],
          year: 2023,
          citedBy: 35,
          url: 'https://example.org/papers/vit-crop',
          abstract: 'Vision transformers capture global leaf lesion patterns.',
          userNote: 'Needs data augmentation in field conditions.',
        },
      ],
    });

    assert.equal(res.status, 200);
    const events = parseSseEvents(res.rawBody);

    const papersEvent = events.find((e) => e.type === 'papers');
    assert.ok(papersEvent, 'Expected papers SSE event');
    assert.equal(papersEvent.count, 2);

    const chunkEvents = events.filter((e) => e.type === 'chunk');
    assert.ok(chunkEvents.length > 0, 'Expected streamed chunk events');

    const doneEvent = events.find((e) => e.type === 'done');
    assert.ok(doneEvent, 'Expected done SSE event');
    assert.ok(!doneEvent.answer.includes("couldn't find relevant papers"), 'Should not trigger no_papers guard');
    assert.equal(doneEvent.claims.length, 2);

    const firstClaim = doneEvent.claims[0];
    // Updated (features 3/4/9): the status no longer says "verified" because only the abstract
    // was matched, never the full text.
    assert.equal(
      firstClaim.citationCheckStatus,
      'Paper and abstract found in your saved papers (not checked against full text).'
    );
    assert.equal(firstClaim.evidence[0].sourceOrigin, 'rag_memory');
    assert.equal(firstClaim.evidence[0].paperLink, 'https://example.org/papers/cnn-plant');
    assert.equal(firstClaim.evidence[0].oaUrl, 'https://example.org/oa/cnn-plant.pdf');
    assert.equal(firstClaim.evidence[0].journal, 'AgriAI Journal');
    assert.equal(firstClaim.evidence[0].evidenceStatus, 'available');
    assert.equal(firstClaim.evidence[0].quoteLocation, 'Abstract');
    assert.ok(typeof firstClaim.evidence[0].relevance === 'number');
    assert.equal(firstClaim.evidence[0].retrievalScore, firstClaim.evidence[0].relevance);
    assert.equal(firstClaim.evidence[0].relevanceBreakdown.scoreMethod, 'keyword');
    // The uncited saved paper is listed as a related paper, not as a source-supported claim
    assert.equal(doneEvent.claims[1].label, 'related_paper');
    assert.ok(doneEvent.answerConfidence && typeof doneEvent.answerConfidence.level === 'string');

    // RAG retrieval itself still never embeds when no saved paper has an embedding.
    // Updated (feature 9): relevance scoring now tries ONE query embedding; it fails here
    // (the mock rejects it), so scoring falls back to keyword match without embedding each paper.
    assert.equal(fetchedUrls.filter((u) => u.includes(':embedContent')).length, 1);
    assert.equal(fetchedUrls.some((u) => u.includes(':batchEmbedContents')), false);

    const promptText = capturedGeminiBody.contents[0].parts.map((p) => p.text).join('\n');
    assert.ok(promptText.includes('[User Research Preferences & Goals]'));
    assert.ok(promptText.includes('[Private RAG Memory — Saved Papers]'));
    assert.ok(promptText.includes('[Saved Paper Connections (Concept Graph)]'));
    assert.ok(promptText.includes('Future Research Planning Mode'));
  });
});

test('POST /api/chat/ask with userPreferences passes publication_year filter to OpenAlex, reranks results, and deduplicates against RAG memory', async () => {
  const openAlexUrls = [];

  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.startsWith('https://api.openalex.org/works')) {
      openAlexUrls.push(urlStr);
      return new Response(
        JSON.stringify({
          results: [
            {
              id: 'https://openalex.org/W_EXCLUDED',
              doi: 'https://doi.org/10.1000/legacy',
              title: 'Legacy Virtualization Survey',
              publication_year: 2022,
              authorships: [{ author: { display_name: 'Old Author' } }],
              abstract_inverted_index: { Legacy: [0], virtualization: [1], survey: [2] },
              primary_location: { source: { display_name: 'Legacy Conf' } },
              open_access: { oa_url: '' },
              cited_by_count: 400,
              primary_topic: { display_name: 'Cloud' },
            },
            {
              id: 'https://openalex.org/W_PREFERRED',
              doi: 'https://doi.org/10.1000/transformer',
              title: 'Vision Transformer Benchmarks for Leaf Diagnosis',
              publication_year: 2024,
              authorships: [{ author: { display_name: 'Jane Doe' } }],
              abstract_inverted_index: { Vision: [0], transformer: [1], benchmarks: [2], outperform: [3], baselines: [4] },
              primary_location: { source: { display_name: 'CVPR' } },
              open_access: { oa_url: 'https://oa.example/vit.pdf' },
              cited_by_count: 60,
              primary_topic: { display_name: 'Computer Vision' },
            },
            {
              id: 'https://openalex.org/W_SHARED',
              doi: 'https://doi.org/10.1000/shared',
              title: 'Shared Saved Paper on Plant Disease',
              publication_year: 2024,
              authorships: [{ author: { display_name: 'Saved Author' } }],
              abstract_inverted_index: { Shared: [0], abstract: [1] },
              primary_location: { source: { display_name: 'Nature Plants' } },
              open_access: { oa_url: 'https://oa.example/shared.pdf' },
              cited_by_count: 80,
              primary_topic: { display_name: 'Computer Vision' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.includes(':streamGenerateContent')) {
      return createMockGeminiSseResponse('Synthesized transformer and saved paper evidence.', {
        updatedSummary: 'Reviewed filtered OpenAlex and RAG results.',
        claims: [],
      });
    }

    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'POST', '/api/chat/ask-stream', {
      userMessage: 'plant disease benchmarks',
      language: 'en',
      model: 'gemini-2.5-flash',
      apiKey: 'test-gemini-key',
      userPreferences: {
        minPublicationYear: 2022,
        preferredKeywords: ['transformer'],
        excludedKeywords: ['virtualization'],
      },
      ragPapers: [
        {
          id: 'https://openalex.org/W_SHARED',
          doi: 'https://doi.org/10.1000/shared',
          title: 'Shared Saved Paper on Plant Disease',
          year: 2024,
          abstract: 'Saved study on plant disease.',
        },
      ],
    });

    assert.equal(res.status, 200);
    assert.ok(openAlexUrls.length >= 1);
    assert.ok(
      openAlexUrls[0].includes('filter=publication_year:>=2022'),
      `Expected publication_year filter in OpenAlex URL, got: ${openAlexUrls[0]}`
    );
    // Feature 9: 20 candidates per query, and relevance_score requested for logging only
    assert.ok(openAlexUrls[0].includes('per-page=20'));
    assert.ok(openAlexUrls[0].includes('relevance_score'));

    const events = parseSseEvents(res.rawBody);
    const papersEvent = events.find((e) => e.type === 'papers');
    // 1 RAG paper + 2 unique OpenAlex papers (shared paper deduplicated) = 3 candidates.
    // Updated (feature 9): candidates are now filtered by an absolute relevance threshold
    // (keyword-only here because the embedding call is rejected by the mock).
    // "Legacy Virtualization Survey" matches no query term and "Vision Transformer Benchmarks
    // for Leaf Diagnosis" matches only "benchmarks" (1 of 3 terms), so both fall below T_KEEP.
    assert.equal(papersEvent.retrieved, 3);
    assert.equal(papersEvent.count, 1);

    const doneEvent = events.find((e) => e.type === 'done');
    const claimIds = doneEvent.claims.map((c) => c.evidence[0].paperId);
    assert.equal(claimIds[0], 'https://openalex.org/W_SHARED');
    assert.equal(doneEvent.claims[0].evidence[0].sourceOrigin, 'rag_memory');
    assert.equal(claimIds.includes('https://openalex.org/W_EXCLUDED'), false);
    assert.equal(claimIds.includes('https://openalex.org/W_PREFERRED'), false);
    assert.ok(doneEvent.claims[0].evidence[0].relevance >= 0.4);
    // One usable paper only: the answer must be flagged as low confidence
    assert.equal(doneEvent.answerConfidence.level, 'low');
    assert.ok(doneEvent.answerConfidence.reasons.includes('few_relevant_papers'));
  });
});

test('Arabic planning request via POST /api/chat/ask works cleanly and injects Arabic Future Planning instructions', async () => {
  let capturedGeminiBody = null;

  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.startsWith('https://api.openalex.org/works')) {
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.includes(':embedContent')) {
      return new Response(
        JSON.stringify({ embedding: { values: [0.8, 0.2] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.includes(':streamGenerateContent')) {
      capturedGeminiBody = JSON.parse(init.body);
      return createMockGeminiSseResponse(
        '### مقارنة المنهجيات\nتمت مقارنة الأوراق المحفوظة.\n### الفجوات البحثية\nنقص التجارب الميدانية.\n### خارطة الطريق المستقبلية\nالمرحلة الأولى: التحقق التجريبي.',
        {
          updatedSummary: 'تخطيط بحثي مستقبلي بالعربية.',
          claims: [],
        }
      );
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'ضع لي خطة بحث مستقبلية بناءً على الأوراق المحفوظة حول مستعمرة النحل',
      language: 'ar',
      mode: 'planning',
      model: 'gemini-2.5-flash',
      apiKey: 'test-gemini-key',
      ragPapers: [
        {
          id: 'ar-bee-1',
          title: 'تطبيق خوارزمية مستعمرة النحل الاصطناعي في اتخاذ القرار',
          topic: 'الذكاء الاصطناعي',
          year: 2023,
          abstract: 'دراسة تطبيقية لاستخدام خوارزمية مستعمرة النحل في المؤسسات.',
          embedding: [0.8, 0.2],
        },
      ],
    });

    assert.equal(res.status, 200);
    const events = parseSseEvents(res.rawBody);
    const doneEvent = events.find((e) => e.type === 'done');
    assert.ok(doneEvent);
    assert.ok(doneEvent.answer.includes('مقارنة المنهجيات'));
    assert.equal(doneEvent.claims.length, 1);
    assert.equal(doneEvent.claims[0].evidence[0].sourceOrigin, 'rag_memory');

    const promptText = capturedGeminiBody.contents[0].parts.map((p) => p.text).join('\n');
    assert.ok(promptText.includes('Answer the user in Arabic.'));
    assert.ok(promptText.includes('وضع التخطيط البحثي المستقبلي'));
    assert.ok(promptText.includes('[Private RAG Memory — Saved Papers]'));
  });
});

test('POST /api/chat/ask triggers no_papers guard when OpenAlex returns 0 results and ragPapers is empty', async () => {
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://api.openalex.org/works')) {
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'obscure nonexistent topic xyzzy999',
      language: 'en',
      ragPapers: [],
    });

    assert.equal(res.status, 200);
    const events = parseSseEvents(res.rawBody);
    const doneEvent = events.find((e) => e.type === 'done');
    assert.ok(doneEvent);
    assert.ok(doneEvent.answer.includes("couldn't find relevant papers in OpenAlex"));
    assert.deepEqual(doneEvent.claims, []);
  });
});

test('Exported helpers (buildPrompt, buildFinalClaims, searchOpenAlex) handle EN/AR and preferences directly', async () => {
  const { prompt: enPrompt } = buildPrompt({
    userMessage: 'Plan next experiments',
    language: 'en',
    papers: [{ id: 'p1', title: 'Study 1', authors: ['A'], publicationYear: 2024, sourceOrigin: 'rag_memory' }],
    isPlanning: true,
    userPreferences: { favoriteTopics: ['AI'] },
  });
  assert.ok(enPrompt.includes('Future Research Planning Mode'));
  assert.ok(enPrompt.includes('[User Research Preferences & Goals]'));

  const claims = buildFinalClaims(
    [],
    [{ id: 'rag-1', title: 'Saved Study', authors: ['Dr. X'], publicationYear: 2024, sourceOrigin: 'rag_memory' }],
    'Summarize saved study',
    'en'
  );
  assert.equal(claims.length, 1);
  // Updated (features 3/4): a paper with no claim is a "related paper", and a paper without
  // an abstract is reported as title-only instead of "verified".
  assert.equal(claims[0].label, 'related_paper');
  assert.equal(claims[0].evidenceState, 'incomplete');
  assert.equal(
    claims[0].citationCheckStatus,
    'Paper found in your saved papers; no abstract available (title only, not checked against full text).'
  );
  assert.equal(claims[0].evidence[0].sourceOrigin, 'rag_memory');

  globalThis.fetch = async (url) => {
    assert.ok(String(url).includes('filter=publication_year:>=2023'));
    return new Response(JSON.stringify({ results: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const oaResults = await searchOpenAlex('deep learning', undefined, { minPublicationYear: 2023 });
  assert.deepEqual(oaResults, []);
});

test('POST /api/chat/ask falls back to RAG literature synthesis when LLM fails and respects enableRagMemory: false', async () => {
  // 1. LLM error fallback using RAG-only papers
  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.startsWith('https://api.openalex.org/works')) {
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.includes(':streamGenerateContent')) {
      return new Response('Service Unavailable', { status: 503 });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  await withTestServer(async (baseUrl) => {
    const fallbackRes = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'Summarize plant disease CNN study',
      language: 'en',
      model: 'gemini-2.5-flash',
      apiKey: 'test-gemini-key',
      ragPapers: [
        {
          id: 'rag-fallback-1',
          title: 'CNN Study on Plant Disease',
          year: 2024,
          authors: ['Dr. Lee'],
          abstract: 'CNN achieves 97% accuracy on plant disease classification.',
        },
      ],
    });
    assert.equal(fallbackRes.status, 200);
    const events = parseSseEvents(fallbackRes.rawBody);
    const done = events.find((e) => e.type === 'done');
    assert.ok(done, 'Expected done event from synthesizeFromOpenAlex fallback');
    assert.ok(done.answer.includes('verified peer-reviewed literature'));
    assert.ok(!done.answer.includes('RAG Memory'));
    assert.equal(done.claims.length, 1);
    // Updated (features 3/4/8): fallback claims come straight from the abstract, so they are
    // source-supported; the status text no longer claims full-text verification.
    assert.equal(
      done.claims[0].citationCheckStatus,
      'Paper and abstract found in your saved papers (not checked against full text).'
    );
    assert.equal(done.claims[0].label, 'source_supported');
    assert.equal(done.claims[0].evidence[0].sourceOrigin, 'rag_memory');
    assert.ok(done.answerConfidence && typeof done.answerConfidence.level === 'string');

    // 2. enableRagMemory: false skips RAG papers and triggers no_papers when OpenAlex is empty
    const disabledRes = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'Summarize plant disease CNN study',
      language: 'en',
      userPreferences: { enableRagMemory: false },
      ragPapers: [
        {
          id: 'rag-fallback-1',
          title: 'CNN Study on Plant Disease',
          abstract: 'CNN achieves 97% accuracy on plant disease classification.',
        },
      ],
    });
    assert.equal(disabledRes.status, 200);
    const disabledEvents = parseSseEvents(disabledRes.rawBody);
    const disabledDone = disabledEvents.find((e) => e.type === 'done');
    assert.ok(disabledDone.answer.includes("couldn't find relevant papers in OpenAlex"));
  });
});

test('normalizeThinkingLevel, buildGeminiThinkingConfig, and buildOpenRouterReasoning handle all model families and edge cases', () => {
  assert.equal(normalizeThinkingLevel(undefined), 'auto');
  assert.equal(normalizeThinkingLevel(null), 'auto');
  assert.equal(normalizeThinkingLevel('invalid'), 'auto');
  assert.equal(normalizeThinkingLevel(' HIGH '), 'high');
  assert.equal(normalizeThinkingLevel('Off'), 'off');
  assert.equal(normalizeThinkingLevel('medium'), 'medium');
  assert.equal(normalizeThinkingLevel('low'), 'low');

  // Gemini 3.x models
  assert.equal(buildGeminiThinkingConfig('gemini-3.5-flash', 'auto'), undefined);
  assert.deepEqual(buildGeminiThinkingConfig('gemini-3.5-flash', 'off'), {
    thinkingLevel: 'MINIMAL',
    includeThoughts: false,
  });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-3.8-flash', 'low'), {
    thinkingLevel: 'LOW',
    includeThoughts: true,
  });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-3.5-flash', 'medium'), {
    thinkingLevel: 'MEDIUM',
    includeThoughts: true,
  });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-3.5-flash', 'high'), {
    thinkingLevel: 'HIGH',
    includeThoughts: true,
  });

  // Gemini 2.5 and thinking models
  assert.equal(buildGeminiThinkingConfig('gemini-2.5-flash', 'auto'), undefined);
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-flash', 'off'), {
    thinkingBudget: 0,
    includeThoughts: false,
  });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-flash', 'low'), {
    thinkingBudget: 1024,
    includeThoughts: true,
  });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-flash', 'medium'), {
    thinkingBudget: 4096,
    includeThoughts: true,
  });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-flash', 'high'), {
    thinkingBudget: 8192,
    includeThoughts: true,
  });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.0-flash-thinking-exp', 'low'), {
    thinkingBudget: 1024,
    includeThoughts: true,
  });

  // Older Gemini models omit thinkingConfig
  assert.equal(buildGeminiThinkingConfig('gemini-2.0-flash', 'high'), undefined);
  assert.equal(buildGeminiThinkingConfig('gemini-1.5-flash', 'high'), undefined);
  assert.equal(buildGeminiThinkingConfig('', 'high'), undefined);

  // OpenRouter reasoning config
  assert.equal(buildOpenRouterReasoning('auto'), undefined);
  assert.equal(buildOpenRouterReasoning('unknown'), undefined);
  assert.deepEqual(buildOpenRouterReasoning('off'), { enabled: false, exclude: true });
  assert.deepEqual(buildOpenRouterReasoning('low'), { enabled: true, effort: 'low' });
  assert.deepEqual(buildOpenRouterReasoning('medium'), { enabled: true, effort: 'medium' });
  assert.deepEqual(buildOpenRouterReasoning('high'), { enabled: true, effort: 'high' });
});

test('POST /api/chat/ask with thinkingLevel: "off" sends thinkingBudget: 0 to Gemini 2.5 and suppresses thought SSE events', async () => {
  let capturedGeminiBody = null;

  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.includes(':streamGenerateContent')) {
      capturedGeminiBody = JSON.parse(init.body);
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                candidates: [{ content: { parts: [{ thought: true, text: 'Secret chain of thought' }] } }],
              })}\n\n`
            )
          );
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [
                        {
                          text: 'Hello! I am ready to assist.\n<<<METADATA>>>\n{"updatedSummary":"Greeted user.","claims":[]}\n<<<END_METADATA>>>',
                        },
                      ],
                    },
                  },
                ],
              })}\n\n`
            )
          );
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'hello',
      language: 'en',
      model: 'gemini-2.5-flash',
      apiKey: 'test-gemini-key',
      thinkingLevel: 'off',
    });

    assert.equal(res.status, 200);
    assert.deepEqual(capturedGeminiBody.generationConfig?.thinkingConfig, {
      thinkingBudget: 0,
      includeThoughts: false,
    });

    const events = parseSseEvents(res.rawBody);
    const thoughtEvents = events.filter((e) => e.type === 'thought');
    assert.equal(thoughtEvents.length, 0);

    const doneEvent = events.find((e) => e.type === 'done');
    assert.ok(doneEvent);
    assert.equal(doneEvent.thought, undefined);
    assert.equal(doneEvent.usage.thinkingTokens, 0);
  });
});

test('POST /api/chat/ask with thinkingLevel: "high" sends reasoning config to OpenRouter and streams thought events', async () => {
  let capturedOpenRouterBody = null;

  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr === 'https://openrouter.ai/api/v1/chat/completions') {
      capturedOpenRouterBody = JSON.parse(init.body);
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                choices: [{ delta: { reasoning: 'Deeply analyzing academic framing...' } }],
              })}\n\n`
            )
          );
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      content:
                        'Final answer ready.\n<<<METADATA>>>\n{"updatedSummary":"Greeted user with reasoning.","claims":[]}\n<<<END_METADATA>>>',
                    },
                  },
                ],
              })}\n\n`
            )
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'hello',
      language: 'en',
      model: 'openrouter/free',
      apiKey: 'test-openrouter-key',
      thinkingLevel: 'high',
    });

    assert.equal(res.status, 200);
    assert.deepEqual(capturedOpenRouterBody.reasoning, {
      enabled: true,
      effort: 'high',
    });

    const events = parseSseEvents(res.rawBody);
    const thoughtEvents = events.filter((e) => e.type === 'thought');
    assert.equal(thoughtEvents.length, 1);
    assert.equal(thoughtEvents[0].text, 'Deeply analyzing academic framing...');

    const doneEvent = events.find((e) => e.type === 'done');
    assert.ok(doneEvent);
    assert.equal(doneEvent.thought, 'Deeply analyzing academic framing...');
    assert.ok(doneEvent.usage.thinkingTokens > 0);
  });
});

test('POST /api/chat/ask retries cleanly without thinkingConfig/reasoning on HTTP 400 rejection', async () => {
  const geminiBodies = [];
  const openRouterBodies = [];

  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.includes(':streamGenerateContent')) {
      const bodyObj = JSON.parse(init.body);
      geminiBodies.push(bodyObj);
      if (geminiBodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Unknown field thinkingBudget in thinkingConfig' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return createMockGeminiSseResponse('Gemini retry succeeded!', {
        updatedSummary: 'Gemini 400 fallback succeeded.',
        claims: [],
      });
    }

    if (urlStr === 'https://openrouter.ai/api/v1/chat/completions') {
      const bodyObj = JSON.parse(init.body);
      openRouterBodies.push(bodyObj);
      if (openRouterBodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Unsupported parameter: reasoning' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      content:
                        'OpenRouter retry succeeded!\n<<<METADATA>>>\n{"updatedSummary":"OpenRouter 400 fallback succeeded.","claims":[]}\n<<<END_METADATA>>>',
                    },
                  },
                ],
              })}\n\n`
            )
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }

    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  await withTestServer(async (baseUrl) => {
    // 1. Gemini 400 thinkingConfig fallback
    const geminiRes = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'hello',
      language: 'en',
      model: 'gemini-2.5-flash',
      apiKey: 'test-gemini-key',
      thinkingLevel: 'medium',
    });
    assert.equal(geminiRes.status, 200);
    assert.equal(geminiBodies.length, 2);
    assert.ok(geminiBodies[0].generationConfig?.thinkingConfig);
    assert.equal(geminiBodies[1].generationConfig, undefined);
    const geminiDone = parseSseEvents(geminiRes.rawBody).find((e) => e.type === 'done');
    assert.equal(geminiDone.answer, 'Gemini retry succeeded!');

    // 2. OpenRouter 400 reasoning fallback
    const orRes = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'hello',
      language: 'en',
      model: 'openrouter/free',
      apiKey: 'test-openrouter-key',
      thinkingLevel: 'low',
    });
    assert.equal(orRes.status, 200);
    assert.equal(openRouterBodies.length, 2);
    assert.deepEqual(openRouterBodies[0].reasoning, { enabled: true, effort: 'low' });
    assert.equal(openRouterBodies[1].reasoning, undefined);
    const orDone = parseSseEvents(orRes.rawBody).find((e) => e.type === 'done');
    assert.equal(orDone.answer, 'OpenRouter retry succeeded!');
  });
});

test('getModelThinkingCapabilities accurately classifies Gemini, curated OpenRouter, and dynamic supported_parameters models', () => {
  // Gemini 3+
  const g3 = getModelThinkingCapabilities('gemini-3.8-flash');
  assert.equal(g3.supportsThinking, true);
  assert.equal(g3.thinkingControl, 'levels');
  assert.deepEqual(g3.supportedThinkingLevels, ['auto', 'off', 'low', 'medium', 'high']);

  // Gemini 2.5 Flash
  const g25Flash = getModelThinkingCapabilities('gemini-2.5-flash');
  assert.equal(g25Flash.supportsThinking, true);
  assert.equal(g25Flash.thinkingControl, 'levels');
  assert.deepEqual(g25Flash.supportedThinkingLevels, ['auto', 'off', 'low', 'medium', 'high']);

  // Gemini 2.5 Pro cannot fully turn off thinking
  const g25Pro = getModelThinkingCapabilities('gemini-2.5-pro');
  assert.equal(g25Pro.supportsThinking, true);
  assert.equal(g25Pro.thinkingControl, 'levels');
  assert.deepEqual(g25Pro.supportedThinkingLevels, ['auto', 'low', 'medium', 'high']);
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-pro', 'off'), {
    thinkingBudget: 128,
    includeThoughts: false,
  });

  // Older Gemini
  const g20 = getModelThinkingCapabilities('gemini-2.0-flash');
  assert.equal(g20.supportsThinking, false);
  assert.equal(g20.thinkingControl, 'none');
  assert.deepEqual(g20.supportedThinkingLevels, []);

  // OpenRouter curated defaults
  const liquid = getModelThinkingCapabilities('liquid/lfm-3-1.7b:free');
  assert.equal(liquid.supportsThinking, false);
  assert.equal(liquid.thinkingControl, 'none');
  assert.deepEqual(liquid.supportedThinkingLevels, []);

  const nemotron = getModelThinkingCapabilities('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free');
  assert.equal(nemotron.supportsThinking, true);
  assert.equal(nemotron.thinkingControl, 'levels');
  assert.deepEqual(nemotron.supportedThinkingLevels, ['auto', 'off', 'low', 'medium', 'high']);

  const routerAuto = getModelThinkingCapabilities('openrouter/free');
  assert.equal(routerAuto.supportsThinking, true);
  assert.equal(routerAuto.thinkingControl, 'levels');

  // Unknown model without supported_parameters defaults to none
  const unknown = getModelThinkingCapabilities('acme/plain-chat-model:free');
  assert.equal(unknown.supportsThinking, false);
  assert.equal(unknown.thinkingControl, 'none');

  // Dynamic OpenRouter supported_parameters overrides heuristics cleanly
  const dynReasoning = getModelThinkingCapabilities('acme/custom-model:free', ['temperature', 'reasoning']);
  assert.equal(dynReasoning.supportsThinking, true);
  assert.equal(dynReasoning.thinkingControl, 'levels');
  assert.deepEqual(dynReasoning.supportedThinkingLevels, ['auto', 'off', 'low', 'medium', 'high']);

  const dynIncludeReasoning = getModelThinkingCapabilities('acme/custom-model-2:free', ['include_reasoning']);
  assert.equal(dynIncludeReasoning.supportsThinking, true);
  assert.equal(dynIncludeReasoning.thinkingControl, 'levels');

  const dynNoReasoning = getModelThinkingCapabilities('nvidia/nemotron-custom:free', ['temperature', 'top_p']);
  assert.equal(dynNoReasoning.supportsThinking, false);
  assert.equal(dynNoReasoning.thinkingControl, 'none');
  assert.deepEqual(dynNoReasoning.supportedThinkingLevels, []);
});

test('GET /api/chat/models returns thinking capability metadata and OpenRouter skips reasoning for unsupported models', async () => {
  let capturedLiquidBody = null;

  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr === 'https://openrouter.ai/api/v1/models') {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'acme/dynamic-thinker:free',
              name: 'Dynamic Thinker',
              context_length: 64000,
              pricing: { prompt: '0', completion: '0' },
              supported_parameters: ['temperature', 'reasoning'],
            },
            {
              id: 'acme/dynamic-standard:free',
              name: 'Dynamic Standard',
              context_length: 32000,
              pricing: { prompt: '0', completion: '0' },
              supported_parameters: ['temperature'],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr === 'https://openrouter.ai/api/v1/chat/completions') {
      capturedLiquidBody = JSON.parse(init.body);
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      content:
                        'Fast answer without reasoning param.\n<<<METADATA>>>\n{"updatedSummary":"Fast reply.","claims":[]}\n<<<END_METADATA>>>',
                    },
                  },
                ],
              })}\n\n`
            )
          );
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  await withTestServer(async (baseUrl) => {
    const modelsRes = await httpCall(baseUrl, 'GET', '/api/chat/models?refresh=true');
    assert.equal(modelsRes.status, 200);
    const modelsJson = JSON.parse(modelsRes.rawBody);

    assert.ok(Array.isArray(modelsJson.openRouterModels) && modelsJson.openRouterModels.length > 0);
    assert.ok(Array.isArray(modelsJson.geminiModels) && modelsJson.geminiModels.length > 0);

    for (const m of [...modelsJson.openRouterModels, ...modelsJson.geminiModels]) {
      assert.equal(typeof m.supportsThinking, 'boolean', `Missing supportsThinking on ${m.id}`);
      assert.ok(m.thinkingControl === 'none' || m.thinkingControl === 'levels', `Invalid thinkingControl on ${m.id}`);
      assert.ok(Array.isArray(m.supportedThinkingLevels), `Missing supportedThinkingLevels on ${m.id}`);
      assert.equal(typeof m.thinkingNote, 'string', `Missing thinkingNote on ${m.id}`);
    }

    const g25Pro = modelsJson.geminiModels.find((m) => m.id === 'gemini-2.5-flash');
    assert.equal(g25Pro.supportsThinking, true);
    assert.equal(g25Pro.thinkingControl, 'levels');

    const g20 = modelsJson.geminiModels.find((m) => m.id === 'gemini-2.0-flash');
    assert.equal(g20.supportsThinking, false);
    assert.equal(g20.thinkingControl, 'none');

    const liquid = modelsJson.openRouterModels.find((m) => m.id === 'liquid/lfm-3-1.7b:free');
    assert.equal(liquid.supportsThinking, false);
    assert.equal(liquid.thinkingControl, 'none');

    const nemotron = modelsJson.openRouterModels.find(
      (m) => m.id === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'
    );
    assert.equal(nemotron.supportsThinking, true);
    assert.equal(nemotron.thinkingControl, 'levels');

    // Sending thinkingLevel: 'high' to unsupported liquid model must NOT attach reasoning
    const chatRes = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'hello',
      language: 'en',
      model: 'liquid/lfm-3-1.7b:free',
      apiKey: 'test-openrouter-key',
      thinkingLevel: 'high',
    });
    assert.equal(chatRes.status, 200);
    assert.equal(capturedLiquidBody.reasoning, undefined);
  });
});


test('cleanFinalAnswer strips leaked metadata markers, instructions, and raw claim JSON', () => {
  const dirty = [
    'Real scientific answer paragraph.',
    '<<METADATA>>> and <<<END_METADATA>>>. Include updatedSummary (concise, max 10,000 tokens) and claims.',
    '{"text": "The retrieved paper does not address farm map generation.", "type": "review", "paperId": "https://openalex.org/W2313104562"} — but is that "citing"? The type options: empirical | theoretical | review. Hmm.',
  ].join('\n\n');

  const cleaned = cleanFinalAnswer(dirty);
  assert.equal(cleaned.includes('Real scientific answer paragraph.'), true);
  assert.equal(cleaned.includes('METADATA'), false);
  assert.equal(cleaned.includes('updatedSummary'), false);
  assert.equal(cleaned.includes('paperId'), false);
  assert.equal(cleaned.includes('type options'), false);
});
