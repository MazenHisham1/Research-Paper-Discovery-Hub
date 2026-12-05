import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import handleRequest, {
  buildFinalClaims,
  buildPrompt,
  searchOpenAlex,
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
    assert.equal(firstClaim.citationCheckStatus, 'Paper and abstract found; verified in academic corpus.');
    assert.equal(firstClaim.evidence[0].sourceOrigin, 'rag_memory');
    assert.equal(firstClaim.evidence[0].paperLink, 'https://example.org/papers/cnn-plant');
    assert.equal(firstClaim.evidence[0].oaUrl, 'https://example.org/oa/cnn-plant.pdf');
    assert.equal(firstClaim.evidence[0].journal, 'AgriAI Journal');

    // Zero latency overhead: embedContent must NOT be called when no saved paper has embeddings
    assert.equal(
      fetchedUrls.some((u) => u.includes(':embedContent')),
      false
    );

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

    const events = parseSseEvents(res.rawBody);
    const papersEvent = events.find((e) => e.type === 'papers');
    // 1 RAG paper + 2 unique OpenAlex papers (shared paper deduplicated) = 3
    assert.equal(papersEvent.count, 3);

    const doneEvent = events.find((e) => e.type === 'done');
    const claimIds = doneEvent.claims.map((c) => c.evidence[0].paperId);
    assert.equal(claimIds[0], 'https://openalex.org/W_SHARED');
    assert.equal(doneEvent.claims[0].evidence[0].sourceOrigin, 'rag_memory');

    // Between the two OpenAlex-only papers, W_PREFERRED (transformer) must outrank W_EXCLUDED (virtualization)
    const prefIdx = claimIds.indexOf('https://openalex.org/W_PREFERRED');
    const exclIdx = claimIds.indexOf('https://openalex.org/W_EXCLUDED');
    assert.ok(prefIdx > 0 && exclIdx > prefIdx);
    assert.equal(doneEvent.claims[prefIdx].evidence[0].sourceOrigin, 'openalex');
    assert.equal(
      doneEvent.claims[prefIdx].citationCheckStatus,
      'Paper and abstract found; verified in OpenAlex corpus.'
    );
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
  assert.equal(claims[0].citationCheckStatus, 'Paper and abstract found; verified in academic corpus.');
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
    assert.equal(done.claims[0].citationCheckStatus, 'Paper and abstract found; verified in academic corpus.');
    assert.equal(done.claims[0].evidence[0].sourceOrigin, 'rag_memory');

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
