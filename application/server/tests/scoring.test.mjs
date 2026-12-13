// Unit and integration tests for features 9 (relevance score), 8 (answer confidence /
// "I am not sure"), 3 (claim labels), 4 (evidence states), 1 (persona), 6 (feedback)
// and 2 (research brief). Network calls (OpenAlex, Gemini) are always mocked.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import handleRequest, {
  SCORING_CONFIG,
  scorePapers,
  fetchOpenAlexSingle,
  extractQueryTerms,
  selectPapersForPrompt,
  clearScoringCache,
  createEvidenceItem,
  selectSupportingSentence,
  normalizeClaimLabel,
  computeClaimEvidenceState,
  computeAnswerConfidence,
  buildFinalClaims,
  buildPrompt,
  normalizeExpertiseLevel,
  buildBriefReferences,
  normalizeBrief,
  buildTemplateBrief,
} from '../server.mjs';
import { clearRagSessionCache } from '../ragMemory.mjs';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearRagSessionCache();
  clearScoringCache();
});

async function withTestServer(fn) {
  const server = http.createServer(handleRequest);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function httpCall(baseUrl, method, routePath, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(routePath, baseUrl);
    const payload = body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const req = http.request(
      url,
      {
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let rawBody = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          rawBody += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, rawBody }));
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function parseSseEvents(rawSse) {
  return rawSse
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));
}

function geminiSse(answerText, metadata) {
  const fullText = `${answerText}\n<<<METADATA>>>\n${JSON.stringify(metadata)}\n<<<END_METADATA>>>`;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: fullText }] } }] })}\n\n`)
      );
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function openAlexWork({ id, title, abstract = '', year = 2023, cited = 10, authors = ['Ann Author'] }) {
  const index = {};
  abstract
    .split(/\s+/)
    .filter(Boolean)
    .forEach((word, pos) => {
      (index[word] = index[word] || []).push(pos);
    });
  return {
    id: `https://openalex.org/${id}`,
    doi: `https://doi.org/10.1000/${id.toLowerCase()}`,
    title,
    publication_year: year,
    authorships: authors.map((name) => ({ author: { display_name: name } })),
    abstract_inverted_index: abstract ? index : null,
    primary_location: { source: { display_name: 'Test Journal' } },
    open_access: { oa_url: '' },
    cited_by_count: cited,
    primary_topic: { display_name: 'Test Topic' },
    relevance_score: 42.5,
  };
}

const PLANT_ABSTRACT =
  'Plant disease detection is critical for food security. We train a convolutional neural network on leaf images. The CNN achieves 97% accuracy in plant disease detection on the PlantVillage dataset.';

const plantPaper = {
  id: 'https://openalex.org/W_PLANT',
  title: 'Deep CNN for Plant Disease Detection from Leaf Images',
  abstract: PLANT_ABSTRACT,
  authors: ['Jane Doe'],
  publicationYear: 2023,
  citedBy: 40,
  sourceOrigin: 'openalex',
};

const potteryPaper = {
  id: 'https://openalex.org/W_POTTERY',
  title: 'Glaze Chemistry of Medieval Pottery in Northern Europe',
  abstract:
    'This archaeological study analyses lead glazes on medieval ceramic vessels using X-ray fluorescence and compares kiln practices.',
  authors: ['Old Potter'],
  publicationYear: 2015,
  citedBy: 900,
  sourceOrigin: 'openalex',
};

// Deterministic fake embedder: "plant" texts point one way, everything else another.
const fakeEmbed = async (text) => (/plant|leaf|crop/i.test(text) ? [1, 0, 0] : [0, 1, 0]);

// ---------- Feature 9: relevance score ----------

test('extractQueryTerms removes request words and maps Arabic concepts to English terms', () => {
  const en = extractQueryTerms('Can you find recent papers on CNN plant disease detection?');
  assert.deepEqual(
    en.map((t) => t.label),
    ['cnn', 'plant', 'disease', 'detection']
  );
  const ar = extractQueryTerms('ما هي أحدث الأبحاث عن التعلم العميق في كشف أمراض النباتات');
  assert.ok(ar.some((t) => t.label === 'deep learning'));
});

test('scorePapers: relevant paper scores high, unrelated paper falls below T_KEEP and is removed', async () => {
  const query = 'CNN plant disease detection';
  const scored = await scorePapers(query, [potteryPaper, plantPaper], 'unused', { embedFn: fakeEmbed });
  const plant = scored.find((p) => p.id === plantPaper.id);
  const pottery = scored.find((p) => p.id === potteryPaper.id);

  assert.equal(plant.relevanceBreakdown.scoreMethod, 'hybrid');
  assert.equal(plant.relevanceBreakdown.semantic, 1);
  assert.equal(plant.relevanceBreakdown.termCoverage, 1);
  assert.equal(plant.relevanceBreakdown.titleMatch, 1);
  assert.deepEqual(plant.relevanceBreakdown.termsFound, ['cnn', 'plant', 'disease', 'detection']);
  assert.equal(plant.relevanceBreakdown.termsTotal, 4);
  assert.ok(plant.relevance >= SCORING_CONFIG.T_STRONG);

  assert.ok(pottery.relevance < SCORING_CONFIG.T_KEEP, `pottery relevance ${pottery.relevance}`);
  // Citations never lift an unrelated paper over the threshold
  const { kept, candidates } = selectPapersForPrompt(scored);
  assert.equal(candidates.length, 2);
  assert.deepEqual(kept.map((p) => p.id), [plantPaper.id]);
});

test('scorePapers without an API key uses the keyword formula (scoreMethod "keyword")', async () => {
  const scored = await scorePapers('CNN plant disease detection', [plantPaper, potteryPaper], '');
  for (const p of scored) {
    assert.equal(p.relevanceBreakdown.scoreMethod, 'keyword');
    assert.equal(p.relevanceBreakdown.semantic, null);
  }
  // 0.7 * coverage + 0.3 * titleMatch, both 1.0 for the plant paper
  assert.equal(scored[0].relevance, 1);
  assert.equal(scored[1].relevance, 0);
});

test('scorePapers never throws when embeddings fail, and falls back to keyword scoring', async () => {
  const failing = async () => {
    throw new Error('embedding service down');
  };
  const scored = await scorePapers('plant disease', [plantPaper], 'key', { embedFn: failing });
  assert.equal(scored[0].relevanceBreakdown.scoreMethod, 'keyword');
  assert.ok(scored[0].relevance > 0.9);

  // Default embedder: query embedding rejected by the API -> no paper embedding calls at all
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return new Response('{}', { status: 403 });
  };
  const scored2 = await scorePapers('plant disease', [plantPaper, potteryPaper], 'AIza-test');
  assert.equal(scored2[0].relevanceBreakdown.scoreMethod, 'keyword');
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes(':embedContent'));
});

test('scorePapers uses Gemini batchEmbedContents and caches paper embeddings by id', async () => {
  const calls = { single: 0, batch: 0 };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes(':batchEmbedContents')) {
      calls.batch += 1;
      const body = JSON.parse(init.body);
      return new Response(
        JSON.stringify({ embeddings: body.requests.map((r) => ({ values: /plant/i.test(r.content.parts[0].text) ? [1, 0] : [0, 1] })) }),
        { status: 200 }
      );
    }
    if (u.includes(':embedContent')) {
      calls.single += 1;
      return new Response(JSON.stringify({ embedding: { values: [1, 0] } }), { status: 200 });
    }
    throw new Error(`unexpected ${u}`);
  };
  const first = await scorePapers('plant disease', [plantPaper, potteryPaper], 'AIza-test');
  assert.equal(first[0].relevanceBreakdown.scoreMethod, 'hybrid');
  assert.equal(first[0].relevanceBreakdown.semantic, 1);
  assert.equal(first[1].relevanceBreakdown.semantic, 0);
  assert.deepEqual(calls, { single: 1, batch: 1 });

  await scorePapers('plant leaves', [plantPaper, potteryPaper], 'AIza-test');
  // Second question: only the query is embedded, papers come from the cache
  assert.deepEqual(calls, { single: 2, batch: 1 });
});

test('selectPapersForPrompt removes excludedPaperIds (id or DOI, any URL form) and keeps top K by relevance', () => {
  const scored = [
    { id: 'https://openalex.org/W1', doi: 'https://doi.org/10.1/a', relevance: 0.9, citedBy: 1 },
    { id: 'https://openalex.org/W2', doi: 'https://doi.org/10.1/b', relevance: 0.7, citedBy: 5 },
    { id: 'https://openalex.org/W3', doi: '', relevance: 0.7, citedBy: 50 },
    { id: 'https://openalex.org/W4', doi: '', relevance: 0.2, citedBy: 999 },
  ];
  const { kept, candidates, excludedCount } = selectPapersForPrompt(scored, {
    excludedPaperIds: ['W1', '10.1/B'],
    topK: 5,
  });
  assert.equal(excludedCount, 2);
  assert.deepEqual(candidates.map((p) => p.id), ['https://openalex.org/W3', 'https://openalex.org/W4']);
  assert.deepEqual(kept.map((p) => p.id), ['https://openalex.org/W3']);

  // citedBy is only a tie-break
  const tie = selectPapersForPrompt(scored, { topK: 2 });
  assert.deepEqual(tie.kept.map((p) => p.id), ['https://openalex.org/W1', 'https://openalex.org/W3']);
});

test('fetchOpenAlexSingle asks for 20 results and relevance_score, and retries without it on HTTP 400', async () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes('relevance_score')) return new Response('bad select', { status: 400 });
    return new Response(JSON.stringify({ results: [openAlexWork({ id: 'W_R', title: 'Retry Works', abstract: 'Some abstract text here.' })] }), { status: 200 });
  };
  const results = await fetchOpenAlexSingle('plant disease', undefined, {});
  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes('per-page=20') && urls[0].includes(',relevance_score'));
  assert.ok(!urls[1].includes('relevance_score'));
  assert.equal(results.length, 1);
  assert.equal(results[0].title, 'Retry Works');

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ results: [openAlexWork({ id: 'W_S', title: 'Scored', abstract: 'x y z' })] }), { status: 200 });
  const [withScore] = await fetchOpenAlexSingle('plant disease', undefined, {});
  assert.equal(withScore.openAlexRelevance, 42.5);
});

// ---------- Claim support, labels, evidence states (features 3 and 4) ----------

test('selectSupportingSentence picks the abstract sentence that supports the claim', () => {
  const best = selectSupportingSentence(PLANT_ABSTRACT, 'A CNN reached 97% accuracy for plant disease detection.');
  assert.ok(best.sentence.startsWith('The CNN achieves 97% accuracy'));
  assert.ok(best.score >= SCORING_CONFIG.T_SUPPORT);

  const item = createEvidenceItem({ ...plantPaper, relevance: 0.8 }, 0, 'CNN achieves high accuracy on plant disease detection');
  assert.equal(item.quote, best.sentence);
  assert.ok(item.supportScore >= SCORING_CONFIG.T_SUPPORT);
  assert.equal(item.relevance, 0.8);
  assert.equal(item.retrievalScore, 0.8);
  assert.equal(item.hasAbstract, true);
  assert.equal(item.evidenceStatus, 'available');
  assert.equal(item.quoteLocation, 'Abstract');
  assert.equal(item.stance, 'supports');
  assert.equal(item.citationCheckStatus, 'Paper and abstract found in OpenAlex (not checked against full text).');
  assert.equal('locationDescriptors' in item, false);
});

test('createEvidenceItem marks a paper without abstract as incomplete / title only', () => {
  const item = createEvidenceItem({ id: 'W9', title: 'A Title Only Paper', abstract: '' }, 2, 'some claim');
  assert.equal(item.hasAbstract, false);
  assert.equal(item.evidenceStatus, 'incomplete');
  assert.equal(item.quoteLocation, 'Title only (no abstract in OpenAlex)');
  assert.equal(
    item.citationCheckStatus,
    'Paper found in OpenAlex; no abstract available (title only, not checked against full text).'
  );
  assert.equal(item.publicationYear, undefined, 'no invented year');
});

test('normalizeClaimLabel: the server decides the final label', () => {
  const strong = [{ supportScore: 0.8, stance: 'supports' }];
  const weak = [{ supportScore: 0.1, stance: 'supports' }];
  assert.equal(normalizeClaimLabel('source_supported', strong), 'source_supported');
  assert.equal(normalizeClaimLabel('Source-supported', strong), 'source_supported');
  // source_supported with no paper -> unverified_hypothesis
  assert.equal(normalizeClaimLabel('source_supported', []), 'unverified_hypothesis');
  // weak support -> ai_interpretation
  assert.equal(normalizeClaimLabel('source_supported', weak), 'ai_interpretation');
  // unknown label -> default (source_supported), then checked
  assert.equal(normalizeClaimLabel('totally_made_up', strong), 'source_supported');
  assert.equal(normalizeClaimLabel(undefined, weak), 'ai_interpretation');
  // other labels are kept; a recommendation without papers stays a recommendation
  assert.equal(normalizeClaimLabel('ai_recommendation', []), 'ai_recommendation');
  assert.equal(normalizeClaimLabel('ai_interpretation', weak), 'ai_interpretation');
  assert.equal(normalizeClaimLabel('unverified_hypothesis', strong), 'unverified_hypothesis');
});

test('computeClaimEvidenceState: unavailable, incomplete, conflicting, available', () => {
  assert.equal(computeClaimEvidenceState([]), 'unavailable');
  assert.equal(computeClaimEvidenceState(undefined), 'unavailable');
  assert.equal(computeClaimEvidenceState([{ hasAbstract: false, stance: 'supports' }]), 'incomplete');
  assert.equal(
    computeClaimEvidenceState([
      { hasAbstract: true, stance: 'supports' },
      { hasAbstract: true, stance: 'contradicts' },
    ]),
    'conflicting'
  );
  assert.equal(computeClaimEvidenceState([{ hasAbstract: true, stance: 'supports' }]), 'available');
});

test('buildFinalClaims: labels, stances, unmatched claims kept as unverified, template claims are related_paper', () => {
  const papers = [
    { ...plantPaper, relevance: 0.9 },
    { id: 'https://openalex.org/W_CONTRA', title: 'CNNs Fail on Field Images of Plant Disease', abstract: 'In real field conditions CNN accuracy for plant disease detection drops sharply below 60%, contradicting lab results.', relevance: 0.7 },
    { id: 'https://openalex.org/W_UNCITED', title: 'Uncited Related Paper on Plant Disease', abstract: '', relevance: 0.5 },
  ];
  const claims = buildFinalClaims(
    [
      {
        text: 'CNNs achieve high accuracy in plant disease detection.',
        label: 'source_supported',
        evidence: [
          { paperId: 'https://openalex.org/W_PLANT', stance: 'supports' },
          { paperId: 'W_CONTRA', stance: 'contradicts' },
        ],
      },
      { text: 'Quantum computing will replace CNNs in agriculture.', label: 'source_supported', evidence: [{ paperId: 'W_NOT_RETRIEVED' }] },
      { text: 'Start by collecting field images from local farms.', label: 'ai_recommendation', evidence: [] },
      // Older format with a single paperId still works
      { text: 'A deep CNN reaches 97% accuracy on PlantVillage.', paperId: 'https://openalex.org/W_PLANT', type: 'empirical' },
    ],
    papers,
    'CNN plant disease detection',
    'en'
  );

  assert.equal(claims.length, 5);
  const [conflict, unverified, recommendation, legacy, related] = claims;

  assert.equal(conflict.evidence.length, 2);
  assert.equal(conflict.evidence[1].stance, 'contradicts');
  assert.equal(conflict.evidenceState, 'conflicting');
  assert.equal(conflict.label, 'source_supported');
  assert.equal(conflict.type, 'empirical');

  assert.equal(unverified.label, 'unverified_hypothesis');
  assert.deepEqual(unverified.evidence, []);
  assert.equal(unverified.evidenceState, 'unavailable');

  assert.equal(recommendation.label, 'ai_recommendation');

  assert.equal(legacy.label, 'source_supported');
  assert.equal(legacy.evidence[0].paperId, 'https://openalex.org/W_PLANT');

  assert.equal(related.label, 'related_paper');
  assert.equal(related.text, 'Related paper retrieved; no specific claim extracted.');
  assert.equal(related.evidenceState, 'incomplete');

  const arabic = buildFinalClaims([], [papers[2]], 'سؤال', 'ar');
  assert.equal(arabic[0].label, 'related_paper');
  assert.ok(/ورقة ذات صلة/.test(arabic[0].text));
});

// ---------- Feature 8: answer confidence ----------

const P = (relevance, extra = {}) => ({
  id: `W${Math.random().toString(36).slice(2)}`,
  title: 'Paper',
  abstract: 'A sufficiently long abstract that reports 12 experiments and their measured results.',
  relevance,
  relevanceBreakdown: { scoreMethod: 'keyword' },
  publicationYear: 2023,
  ...extra,
});

test('computeAnswerConfidence returns none, low, medium and high', () => {
  assert.equal(computeAnswerConfidence({ papers: [], allScoredPapers: [] }).level, 'none');
  assert.equal(computeAnswerConfidence({ papers: [P(0.65)] }).level, 'low');
  assert.equal(computeAnswerConfidence({ papers: [P(0.7), P(0.45)] }).level, 'medium');
  const high = computeAnswerConfidence({ papers: [P(0.8), P(0.7), P(0.65)] });
  assert.equal(high.level, 'high');
  assert.deepEqual(high.reasons, []);
  assert.deepEqual(high.topScores, [0.8, 0.7, 0.65]);
  assert.equal(high.scoreMethod, 'keyword');
});

test('not-sure condition 1: no papers at all', () => {
  const c = computeAnswerConfidence({ papers: [], allScoredPapers: [], userMessage: 'x' });
  assert.deepEqual(c.reasons, ['no_papers']);
  assert.equal(c.level, 'none');
});

test('not-sure condition 2: papers found but all below T_KEEP, with up to 3 possibly related titles', () => {
  const weak = [P(0.1, { title: 'A', paperLink: 'https://x/a' }), P(0.3, { title: 'B' }), P(0.2, { title: 'C' }), P(0.05, { title: 'D' })];
  const c = computeAnswerConfidence({ papers: [], allScoredPapers: weak });
  assert.equal(c.level, 'none');
  assert.deepEqual(c.reasons, ['all_below_threshold']);
  assert.deepEqual(c.possiblyRelated.map((p) => p.title), ['B', 'C', 'A']);
  assert.equal(c.possiblyRelated[2].paperLink, 'https://x/a');
});

test('not-sure condition 3: one usable paper, or no strong paper -> low', () => {
  const one = computeAnswerConfidence({ papers: [P(0.9)] });
  assert.equal(one.level, 'low');
  assert.ok(one.reasons.includes('few_relevant_papers'));
  const noStrong = computeAnswerConfidence({ papers: [P(0.5), P(0.45), P(0.42)] });
  assert.equal(noStrong.level, 'low');
  assert.ok(noStrong.reasons.includes('no_strong_papers'));
});

test('not-sure condition 4: most claims unverified -> low', () => {
  const claims = [
    { label: 'unverified_hypothesis', evidenceState: 'unavailable', evidence: [] },
    { label: 'unverified_hypothesis', evidenceState: 'unavailable', evidence: [] },
    { label: 'source_supported', evidenceState: 'available', evidence: [{ quote: 'value 3' }] },
    { label: 'related_paper', evidenceState: 'available', evidence: [] },
  ];
  const c = computeAnswerConfidence({ papers: [P(0.8), P(0.7)], claims });
  assert.equal(c.level, 'low');
  assert.ok(c.reasons.includes('mostly_unverified'));
});

test('not-sure condition 5: conflicting main claim -> medium with reason', () => {
  const claims = [{ label: 'source_supported', evidenceState: 'conflicting', evidence: [] }];
  const c = computeAnswerConfidence({ papers: [P(0.8), P(0.7)], claims });
  assert.equal(c.level, 'medium');
  assert.ok(c.reasons.includes('conflicting_evidence'));
});

test('not-sure condition 6: only titles (no abstracts) -> low', () => {
  const c = computeAnswerConfidence({ papers: [P(0.8, { abstract: '' }), P(0.7, { abstract: 'short' })] });
  assert.equal(c.level, 'low');
  assert.ok(c.reasons.includes('titles_only'));
});

test('not-sure conditions 7 and 8 (best effort): number not reported, year range empty', () => {
  const noNumbers = [P(0.8, { abstract: 'An abstract that describes the method in words only, without any figures.' }), P(0.7, { abstract: 'Another descriptive abstract with qualitative findings and no figures at all.' })];
  const c7 = computeAnswerConfidence({ papers: noNumbers, userMessage: 'What accuracy do CNNs reach on plant disease?' });
  assert.equal(c7.level, 'low');
  assert.ok(c7.reasons.includes('number_not_reported'));

  const c8 = computeAnswerConfidence({ papers: [P(0.8, { publicationYear: 2018 }), P(0.7, { publicationYear: 2019 })], userMessage: 'CNN plant disease papers after 2021' });
  assert.equal(c8.level, 'low');
  assert.ok(c8.reasons.includes('year_range_empty'));
});

// ---------- Feature 1: persona ----------

test('persona rules appear in the prompt; unknown level falls back to intermediate', () => {
  const base = { userMessage: 'CNN plant disease', language: 'en', papers: [plantPaper] };
  const beginner = buildPrompt({ ...base, userPreferences: { expertiseLevel: 'beginner', simplifiedReading: true } }).prompt;
  assert.ok(beginner.includes('Define every technical term'));
  assert.ok(beginner.includes('do not use tables'));
  const advanced = buildPrompt({ ...base, userPreferences: { expertiseLevel: 'advanced' } }).prompt;
  assert.ok(advanced.includes('methods, datasets, evaluation metrics and limitations'));
  const unknown = buildPrompt({ ...base, userPreferences: { expertiseLevel: 'wizard' } }).prompt;
  assert.ok(unknown.includes('Standard profile (intermediate)'));
  assert.ok(!unknown.includes('Define every technical term'));
  assert.equal(normalizeExpertiseLevel('ADVANCED'), 'advanced');
  assert.equal(normalizeExpertiseLevel(42), 'intermediate');
});

test('buildPrompt asks for labels/evidence stances and adds the weak-evidence instruction when confidence is low', () => {
  const { prompt } = buildPrompt({
    userMessage: 'CNN plant disease',
    language: 'en',
    papers: [{ ...plantPaper, relevance: 0.5 }],
    answerConfidence: { level: 'low', reasons: ['few_relevant_papers'] },
  });
  assert.ok(prompt.includes('"label": "source_supported | ai_interpretation | ai_recommendation | unverified_hypothesis"'));
  assert.ok(prompt.includes('If two papers disagree on a claim, list both with their stance.'));
  assert.ok(prompt.includes("Evidence is weak. Start your answer with 'I am not sure'"));
  assert.ok(prompt.includes('"relevance": 0.5'));

  const normal = buildPrompt({ userMessage: 'CNN plant disease', language: 'en', papers: [plantPaper] }).prompt;
  assert.ok(!normal.includes('Evidence is weak'));
});

// ---------- /api/chat/ask integration ----------

test('POST /api/chat/ask replies "I am not sure" (no model call) when every paper is below T_KEEP', async () => {
  let modelCalled = false;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://api.openalex.org/works')) {
      return new Response(
        JSON.stringify({
          results: [
            openAlexWork({ id: 'W_A', title: 'Lead Glazes in Roman Amphorae', abstract: 'Ceramic glaze chemistry of ancient amphorae.' }),
            openAlexWork({ id: 'W_B', title: 'Kiln Temperatures in Song Dynasty Porcelain', abstract: 'Firing temperatures of porcelain kilns.' }),
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes('GenerateContent') || u.includes('openrouter')) modelCalled = true;
    throw new Error(`Unexpected fetch URL: ${u}`);
  };

  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'quantum error correction surface codes',
      language: 'en',
    });
    const done = parseSseEvents(res.rawBody).find((e) => e.type === 'done');
    assert.ok(done.answer.startsWith('I am not sure.'));
    assert.ok(done.answer.includes('Possibly related, not verified:'));
    assert.ok(done.answer.includes('Lead Glazes in Roman Amphorae'));
    assert.deepEqual(done.claims, []);
    assert.equal(done.answerConfidence.level, 'none');
    assert.deepEqual(done.answerConfidence.reasons, ['all_below_threshold']);
    assert.equal(done.answerConfidence.possiblyRelated.length, 2);
    assert.equal(modelCalled, false);

    // Arabic variant
    const resAr = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'ما هي أحدث الأبحاث عن الحوسبة الكمومية',
      language: 'ar',
    });
    const doneAr = parseSseEvents(resAr.rawBody).find((e) => e.type === 'done');
    assert.ok(doneAr.answer.startsWith('لست متأكدًا'));
  });
});

test('POST /api/chat/ask no_papers guard carries answerConfidence none/no_papers', async () => {
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://api.openalex.org/works')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'POST', '/api/chat/ask', { userMessage: 'xyzzy999 topic', language: 'en' });
    const done = parseSseEvents(res.rawBody).find((e) => e.type === 'done');
    assert.deepEqual(done.answerConfidence, { level: 'none', reasons: ['no_papers'], topScores: [] });
  });
});

test('POST /api/chat/ask removes excludedPaperIds, labels claims and returns answerConfidence', async () => {
  let prompt = '';
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://api.openalex.org/works')) {
      return new Response(
        JSON.stringify({
          results: [
            openAlexWork({ id: 'W_GOOD', title: 'CNN Plant Disease Detection in the Field', abstract: PLANT_ABSTRACT, cited: 10 }),
            openAlexWork({ id: 'W_FLAGGED', title: 'Plant Disease Detection with CNN Ensembles', abstract: PLANT_ABSTRACT, cited: 500 }),
            openAlexWork({ id: 'W_SECOND', title: 'Transfer Learning CNN for Plant Disease Detection', abstract: PLANT_ABSTRACT, cited: 5 }),
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes(':streamGenerateContent')) {
      prompt = JSON.parse(init.body).contents[0].parts.map((p) => p.text).join('\n');
      return geminiSse('CNNs detect plant disease well [W_GOOD].', {
        updatedSummary: 's',
        claims: [
          {
            text: 'The CNN achieves 97% accuracy in plant disease detection.',
            type: 'empirical',
            label: 'source_supported',
            evidence: [{ paperId: 'https://openalex.org/W_GOOD', stance: 'supports' }],
          },
          { text: 'Nobody has tried drones yet.', label: 'source_supported', evidence: [] },
        ],
      });
    }
    // embeddings are unavailable in this test -> keyword scoring
    return new Response('{}', { status: 403 });
  };

  await withTestServer(async (baseUrl) => {
    const res = await httpCall(baseUrl, 'POST', '/api/chat/ask', {
      userMessage: 'CNN plant disease detection',
      language: 'en',
      model: 'gemini-2.5-flash',
      apiKey: 'test-gemini-key',
      excludedPaperIds: ['W_FLAGGED'],
      userPreferences: { expertiseLevel: 'beginner' },
    });
    const events = parseSseEvents(res.rawBody);
    const papersEvent = events.find((e) => e.type === 'papers');
    assert.equal(papersEvent.count, 2);
    assert.equal(papersEvent.retrieved, 2);
    assert.ok(!prompt.includes('W_FLAGGED'));
    assert.ok(prompt.includes('Define every technical term'));

    const done = events.find((e) => e.type === 'done');
    const ids = done.claims.flatMap((c) => c.evidence.map((e) => e.paperId));
    assert.ok(!ids.includes('https://openalex.org/W_FLAGGED'));
    assert.equal(done.claims[0].label, 'source_supported');
    assert.equal(done.claims[0].evidenceState, 'available');
    assert.ok(done.claims[0].evidence[0].supportScore >= SCORING_CONFIG.T_SUPPORT);
    assert.equal(done.claims[1].label, 'unverified_hypothesis');
    assert.equal(done.claims[2].label, 'related_paper');
    assert.equal(done.answerConfidence.level, 'high');
    assert.equal(done.answerConfidence.scoreMethod, 'keyword');
  });
});

// ---------- Feature 6: feedback ----------

test('POST /api/feedback validates input and returns ok; OPTIONS is allowed', async () => {
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    await withTestServer(async (baseUrl) => {
      const ok = await httpCall(baseUrl, 'POST', '/api/feedback', {
        rating: 'down',
        reason: 'not_relevant',
        flaggedPaperIds: ['W1', 'W2'],
        messageText: 'private text that must not be logged',
      });
      assert.equal(ok.status, 200);
      assert.deepEqual(JSON.parse(ok.rawBody), { ok: true });
      const bad = await httpCall(baseUrl, 'POST', '/feedback', { rating: 'meh' });
      assert.equal(bad.status, 400);
      const badJson = await httpCall(baseUrl, 'POST', '/api/feedback', '{nope');
      assert.equal(badJson.status, 400);
      const options = await httpCall(baseUrl, 'OPTIONS', '/api/feedback');
      assert.equal(options.status, 204);
      assert.equal(options.headers['access-control-allow-origin'], '*');
    });
  } finally {
    console.log = originalLog;
  }
  const line = logs.find((l) => l.startsWith('[FEEDBACK]'));
  assert.equal(line, '[FEEDBACK] {"rating":"down","reason":"not_relevant","flaggedCount":2}');
  assert.ok(!logs.some((l) => l.includes('private text')));
});

// ---------- Feature 2: research brief ----------

const briefPapers = [
  {
    id: 'https://openalex.org/W1',
    title: 'Deep CNN for Plant Disease Detection',
    authors: ['Jane Q. Doe', 'Ali Hassan'],
    publicationYear: 2023,
    abstract: PLANT_ABSTRACT,
    doi: 'https://doi.org/10.1000/xyz1',
    journal: 'Computers & Electronics in Agriculture',
    paperLink: 'https://doi.org/10.1000/xyz1',
  },
  {
    id: 'W2',
    title: 'Vision Transformers for Crop Pathology',
    authors: ['Bob Lee'],
    publicationYear: 2024,
    abstract: '',
    paperLink: 'https://example.org/w2',
  },
];

test('buildBriefReferences builds APA and BibTeX from metadata with keys P1..Pn', () => {
  const refs = buildBriefReferences(briefPapers);
  assert.equal(refs.length, 2);
  assert.equal(refs[0].key, 'P1');
  assert.equal(refs[0].paperId, 'https://openalex.org/W1');
  assert.equal(
    refs[0].apa,
    'Doe, J. Q., & Hassan, A. (2023). Deep CNN for Plant Disease Detection. Computers & Electronics in Agriculture. https://doi.org/10.1000/xyz1'
  );
  assert.ok(refs[0].bibtex.startsWith('@article{P1,'));
  assert.ok(refs[0].bibtex.includes('author = {Doe, Jane Q. and Hassan, Ali}'));
  assert.ok(refs[0].bibtex.includes('journal = {Computers \\& Electronics in Agriculture}'));
  assert.ok(refs[0].bibtex.includes('doi = {10.1000/xyz1}'));
  assert.equal(refs[1].key, 'P2');
  assert.ok(refs[1].bibtex.startsWith('@misc{P2,'));
  assert.equal(refs[1].apa, 'Lee, B. (2024). Vision Transformers for Crop Pathology. https://example.org/w2');
});

test('normalizeBrief removes unknown paperIds and [Pn] markers and forces gaps/method labels', () => {
  const brief = normalizeBrief(
    {
      title: 'CNNs for plant disease',
      sections: [
        {
          id: 'lit_review',
          heading: 'Literature',
          paragraphs: [
            {
              text: 'A CNN achieves 97% accuracy in plant disease detection on PlantVillage leaf images [P1] [P7].',
              label: 'source_supported',
              paperIds: ['https://openalex.org/W1', 'W_FAKE'],
            },
            { text: 'A made-up finding with no citation.', label: 'source_supported', paperIds: ['W_FAKE'] },
          ],
        },
        { id: 'gaps', paragraphs: [{ text: 'Field data is missing [P2].', label: 'source_supported', paperIds: ['P2'] }] },
        { id: 'method', paragraphs: [{ text: 'Collect field images.', label: 'unverified_hypothesis', paperIds: [] }] },
      ],
      references: [{ apa: 'Fake, F. (2099). Invented.' }],
    },
    briefPapers,
    { topic: 'plant disease', language: 'en', paperType: 'literature_review' }
  );
  assert.equal(brief.generatedBy, 'model');
  assert.deepEqual(brief.sections.map((s) => s.id), ['intro', 'lit_review', 'comparison', 'gaps', 'method']);
  const lit = brief.sections.find((s) => s.id === 'lit_review');
  assert.deepEqual(lit.paragraphs[0].paperIds, ['https://openalex.org/W1']);
  assert.ok(!lit.paragraphs[0].text.includes('[P7]'));
  assert.ok(lit.paragraphs[0].text.includes('[P1]'));
  assert.equal(lit.paragraphs[0].label, 'source_supported');
  assert.deepEqual(lit.paragraphs[1].paperIds, []);
  assert.equal(lit.paragraphs[1].label, 'unverified_hypothesis');
  assert.equal(brief.sections.find((s) => s.id === 'gaps').paragraphs[0].label, 'unverified_hypothesis');
  assert.deepEqual(brief.sections.find((s) => s.id === 'gaps').paragraphs[0].paperIds, ['W2']);
  assert.equal(brief.sections.find((s) => s.id === 'method').paragraphs[0].label, 'ai_recommendation');
  // missing comparison filled from the template table
  assert.deepEqual(brief.sections.find((s) => s.id === 'comparison').table.columns, ['Paper', 'Year', 'Method/Focus', 'Key finding']);
  // references always from metadata, never from the model
  assert.equal(brief.references.length, 2);
  assert.ok(!JSON.stringify(brief.references).includes('Invented'));
});

test('buildTemplateBrief is deterministic and honest (EN and AR)', () => {
  const en = buildTemplateBrief(briefPapers, { topic: 'plant disease detection', language: 'en', paperType: 'research_brief' });
  assert.equal(en.generatedBy, 'template');
  assert.equal(en.sections.length, 5);
  const lit = en.sections.find((s) => s.id === 'lit_review');
  assert.equal(lit.paragraphs.length, 2);
  assert.equal(lit.paragraphs[0].label, 'source_supported');
  assert.ok(lit.paragraphs[1].text.includes('no abstract is available'));
  assert.equal(en.sections.find((s) => s.id === 'gaps').paragraphs[0].label, 'unverified_hypothesis');
  assert.equal(en.sections.find((s) => s.id === 'method').paragraphs[0].label, 'ai_recommendation');
  const table = en.sections.find((s) => s.id === 'comparison').table;
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[1][2], '—');
  assert.deepEqual(en, buildTemplateBrief(briefPapers, { topic: 'plant disease detection', language: 'en', paperType: 'research_brief' }));

  const ar = buildTemplateBrief(briefPapers, { topic: 'كشف أمراض النبات', language: 'ar', paperType: 'proposal' });
  assert.equal(ar.language, 'ar');
  assert.equal(ar.sections[0].heading, 'المقدمة');
  assert.ok(ar.title.startsWith('مقترح بحثي'));
});

test('POST /api/brief: model JSON is normalized; junk falls back to template; no key -> template; validation', async () => {
  let geminiCalls = 0;
  let mode = 'good';
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes(':generateContent')) {
      geminiCalls += 1;
      const text =
        mode === 'good'
          ? JSON.stringify({
              title: 'Model brief',
              sections: [
                { id: 'intro', heading: 'Intro', paragraphs: [{ text: 'Plant disease detection matters [P1].', label: 'ai_interpretation', paperIds: ['P1', 'W_UNKNOWN'] }] },
                { id: 'gaps', heading: 'Gaps', paragraphs: [{ text: 'No field trials [P1].', label: 'source_supported', paperIds: ['P1'] }] },
              ],
            })
          : 'Sorry, I cannot produce JSON today.';
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${u}`);
  };

  await withTestServer(async (baseUrl) => {
    const body = {
      topic: 'plant disease detection',
      researchQuestion: 'How accurate are CNNs in the field?',
      papers: briefPapers,
      language: 'en',
      expertiseLevel: 'beginner',
      paperType: 'research_brief',
      model: 'gemini-2.5-flash',
      apiKey: 'test-gemini-key',
    };
    const good = await httpCall(baseUrl, 'POST', '/api/brief', body);
    assert.equal(good.status, 200);
    const brief = JSON.parse(good.rawBody);
    assert.equal(brief.generatedBy, 'model');
    assert.equal(brief.title, 'Model brief');
    const intro = brief.sections.find((s) => s.id === 'intro');
    assert.deepEqual(intro.paragraphs[0].paperIds, ['https://openalex.org/W1']);
    assert.equal(brief.sections.find((s) => s.id === 'gaps').paragraphs[0].label, 'unverified_hypothesis');
    assert.equal(brief.references[0].key, 'P1');
    assert.equal(brief.references.length, 2);

    mode = 'junk';
    const junk = await httpCall(baseUrl, 'POST', '/brief', body);
    assert.equal(junk.status, 200);
    assert.equal(JSON.parse(junk.rawBody).generatedBy, 'template');

    const callsBefore = geminiCalls;
    const noKey = await httpCall(baseUrl, 'POST', '/api/brief', { ...body, apiKey: undefined, model: undefined });
    assert.equal(JSON.parse(noKey.rawBody).generatedBy, 'template');
    assert.equal(geminiCalls, callsBefore, 'no model call without a key');

    const empty = await httpCall(baseUrl, 'POST', '/api/brief', { ...body, papers: [] });
    assert.equal(empty.status, 400);
    const tooMany = await httpCall(baseUrl, 'POST', '/api/brief', {
      ...body,
      papers: Array.from({ length: 31 }, (_, i) => ({ id: `W${i}`, title: `T${i}` })),
    });
    assert.equal(tooMany.status, 400);
    const badJson = await httpCall(baseUrl, 'POST', '/api/brief', '{oops');
    assert.equal(badJson.status, 400);
  });
});
