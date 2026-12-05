import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ARABIC_ACADEMIC_DICT,
  correctAcademicTypos,
  normalizeArabic,
  tokenizeBilingual,
  sanitizeRagPapers,
  extractPaperKeywords,
  buildRagIndex,
  getOrBuildSessionIndex,
  clearRagSessionCache,
  getRagSessionCacheSize,
  cosineSimilarity,
  isPlanningIntent,
  retrieveFromRagMemory,
  buildPreferenceAwareQuery,
  rerankOpenAlexPapers,
  computeTextEmbedding,
} from '../ragMemory.mjs';

const SAMPLE_PAPERS = [
  {
    id: 'paper-plant-dl',
    title: 'Deep Learning for Plant Disease Detection Using Convolutional Neural Networks',
    topic: 'Computer Vision',
    tags: ['deep learning', 'agriculture', 'CNN'],
    authors: ['Alice Smith', 'Bob Jones'],
    year: 2024,
    citedBy: 120,
    abstract: 'This paper applies deep learning and convolutional neural networks for automated plant disease detection in leaf imagery with high accuracy.',
    userNote: 'Strong baseline for crop leaf classification.',
  },
  {
    id: 'paper-abc-opt',
    title: 'Artificial Bee Colony Algorithm for Enterprise Decision Making',
    topic: 'Optimization',
    tags: ['swarm intelligence', 'optimization'],
    authors: ['Alice Smith', 'Carol Lee'],
    year: 2021,
    citedBy: 45,
    abstract: 'We investigate artificial bee colony optimization to improve multi-criteria decision making across enterprise organizations.',
    userNote: 'Useful swarm baseline.',
  },
  {
    id: 'paper-old-survey',
    title: 'A Survey on Legacy Cloud Computing Architectures',
    topic: 'Cloud Computing',
    tags: ['survey', 'cloud'],
    authors: ['David Kim'],
    year: 2016,
    citedBy: 300,
    abstract: 'An outdated survey covering early cloud computing virtualization patterns and legacy enterprise hosting.',
    userNote: 'Skip outdated survey methods.',
  },
  {
    id: 'paper-ar-bee',
    title: 'تطبيق خوارزمية مستعمرة النحل الاصطناعي في اتخاذ القرار',
    topic: 'الذكاء الاصطناعي',
    tags: ['ذكاء اصطناعي', 'تحسين'],
    authors: ['أحمد حسن', 'Alice Smith'],
    year: 2023,
    citedBy: 18,
    abstract: 'تتناول هذه الدراسة استخدام خوارزمية مستعمرة النحل الاصطناعي لتحسين جودة اتخاذ القرار في المؤسسات الحديثة.',
    userNote: 'مرجع عربي ممتاز.',
  },
];

test('ARABIC_ACADEMIC_DICT and correctAcademicTypos clean phonetic typos and handle empty inputs', () => {
  assert.ok(Array.isArray(ARABIC_ACADEMIC_DICT) && ARABIC_ACADEMIC_DICT.length >= 20);
  assert.equal(correctAcademicTypos(null), '');
  assert.equal(correctAcademicTypos(''), '');
  assert.equal(
    correctAcademicTypos('artificial peak colony and abc algorithm with convolution neural network'),
    'artificial bee colony and artificial bee colony algorithm with convolutional neural network'
  );
  assert.equal(correctAcademicTypos('pso algorithm and support vector'), 'particle swarm optimization and support vector machine');
});

test('normalizeArabic strips diacritics and normalizes Alef, Teh Marbuta, and Alef Maksura', () => {
  assert.equal(normalizeArabic(null), '');
  assert.equal(normalizeArabic(''), '');
  assert.equal(normalizeArabic('التَّعَلُّمُ العَمِيقُ لأَمْرَاضِ النَّبَاتَاتِ'), 'التعلم العميق لامراض النباتات');
  assert.equal(normalizeArabic('إدارة المدرسة الكبرى إلى أعلى'), 'اداره المدرسه الكبري الي اعلي');
});

test('tokenizeBilingual removes stopwords, drops <2 char tokens, and expands EN<->AR concepts', () => {
  assert.deepEqual(tokenizeBilingual(''), []);
  assert.deepEqual(tokenizeBilingual(null), []);

  const arTokens = tokenizeBilingual('ما هي استخدامات التعلّم العميق في أمراض النبات؟');
  assert.ok(!arTokens.includes('ما'));
  assert.ok(!arTokens.includes('هي'));
  assert.ok(!arTokens.includes('في'));
  assert.ok(arTokens.includes('deep'));
  assert.ok(arTokens.includes('learning'));
  assert.ok(arTokens.includes('plant'));
  assert.ok(arTokens.includes('disease'));

  const enTokens = tokenizeBilingual('The deep learning approach for a plant disease');
  assert.ok(!enTokens.includes('the'));
  assert.ok(!enTokens.includes('for'));
  assert.ok(!enTokens.includes('a'));
  assert.ok(enTokens.includes('deep'));
  assert.ok(enTokens.includes('learning'));
  assert.ok(enTokens.some((t) => t.includes('تعلم') || t.includes('عميق')));
});

test('sanitizeRagPapers truncates fields, caps count, and handles malformed entries', () => {
  assert.deepEqual(sanitizeRagPapers(null), []);
  assert.deepEqual(sanitizeRagPapers('invalid'), []);

  const longAbstract = 'A'.repeat(1500);
  const longNote = 'N'.repeat(700);
  const input = [
    null,
    42,
    {},
    {
      id: 'p1',
      title: 'Valid Paper',
      abstract: longAbstract,
      userNote: longNote,
      publicationYear: 2024,
      cited_by_count: 15,
      tags: 'ml, vision',
      authors: [{ display_name: 'Dr. Jane' }],
    },
    { id: 'p2', title: 'Second Paper' },
    { id: 'p3', title: 'Third Paper' },
  ];

  const sanitized = sanitizeRagPapers(input, 2);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0].id, 'p1');
  assert.equal(sanitized[0].abstract.length, 1200);
  assert.equal(sanitized[0].userNote.length, 500);
  assert.equal(sanitized[0].year, 2024);
  assert.equal(sanitized[0].citedBy, 15);
  assert.deepEqual(sanitized[0].tags, ['ml', 'vision']);
  assert.deepEqual(sanitized[0].authors, ['Dr. Jane']);
  assert.equal(sanitized[1].id, 'p2');
});

test('extractPaperKeywords extracts bounded clean bilingual keywords', () => {
  assert.deepEqual(extractPaperKeywords(null), []);
  const keywords = extractPaperKeywords(SAMPLE_PAPERS[0], 6);
  assert.ok(Array.isArray(keywords));
  assert.ok(keywords.length > 0 && keywords.length <= 6);
  assert.ok(keywords.includes('deep') || keywords.includes('plant') || keywords.includes('learning'));
});

test('cosineSimilarity handles matching, orthogonal, mismatched, zero, and null vectors', () => {
  assert.equal(cosineSimilarity(null, [1, 2]), 0);
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity([1, 2], [1]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
  assert.equal(cosineSimilarity([1, NaN], [1, 1]), 0);
  assert.ok(Math.abs(cosineSimilarity([1, 2, 3], [1, 2, 3]) - 1) < 1e-9);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.ok(Math.abs(cosineSimilarity([1, 0], [-1, 0]) - (-1)) < 1e-9);
});

test('buildRagIndex builds BM25 stats and Paper-Concept Graph links across shared authors/topics/keywords', () => {
  const index = buildRagIndex(SAMPLE_PAPERS, 'sess-1');
  assert.equal(index.docCount, 4);
  assert.ok(index.avgDocLen > 0);
  assert.equal(index.graph.nodes.length, 4);
  assert.ok(index.graph.edges.length >= 2);

  // Alice Smith co-authors paper-plant-dl, paper-abc-opt, and paper-ar-bee
  const hasSharedAuthorEdge = index.graph.edges.some(
    (e) =>
      ((e.source === 'paper-plant-dl' && e.target === 'paper-abc-opt') ||
        (e.source === 'paper-abc-opt' && e.target === 'paper-plant-dl')) &&
      e.sharedAuthors.includes('alice smith')
  );
  assert.ok(hasSharedAuthorEdge);
});

test('getOrBuildSessionIndex isolates sessions and enforces 50-session LRU cap', () => {
  clearRagSessionCache();

  const indexA = getOrBuildSessionIndex('user-A', [SAMPLE_PAPERS[0]]);
  const indexB = getOrBuildSessionIndex('user-B', [SAMPLE_PAPERS[1], SAMPLE_PAPERS[2]]);
  assert.equal(indexA.docCount, 1);
  assert.equal(indexB.docCount, 2);

  // Cache hit returns identical index reference
  const indexA2 = getOrBuildSessionIndex('user-A', [SAMPLE_PAPERS[0]]);
  assert.equal(indexA2, indexA);

  // Content change invalidates only that session
  const indexAUpdated = getOrBuildSessionIndex('user-A', [SAMPLE_PAPERS[0], SAMPLE_PAPERS[3]]);
  assert.equal(indexAUpdated.docCount, 2);
  assert.equal(getOrBuildSessionIndex('user-B', [SAMPLE_PAPERS[1], SAMPLE_PAPERS[2]]), indexB);

  // Verify retrieval isolation
  const resA = retrieveFromRagMemory('cloud computing', {
    guestSessionId: 'user-A',
    papers: [SAMPLE_PAPERS[0]],
  });
  assert.equal(resA.results.length, 0);

  // LRU eviction at 50 max sessions
  clearRagSessionCache();
  for (let i = 0; i < 55; i++) {
    getOrBuildSessionIndex(`session-${i}`, [SAMPLE_PAPERS[0]]);
  }
  assert.equal(getRagSessionCacheSize(), 50);
  clearRagSessionCache();
});

test('retrieveFromRagMemory supports EN, AR, and cross-lingual AR<->EN retrieval', () => {
  clearRagSessionCache();

  // Happy path EN
  const enRes = retrieveFromRagMemory('plant disease convolutional neural', {
    guestSessionId: 'test-en',
    papers: SAMPLE_PAPERS,
  });
  assert.equal(enRes.isPlanning, false);
  assert.ok(enRes.results.length >= 1);
  assert.equal(enRes.results[0].paper.id, 'paper-plant-dl');

  // Cross-lingual AR query -> EN paper
  const crossArToEn = retrieveFromRagMemory('التعلم العميق لاكتشاف أمراض النباتات', {
    guestSessionId: 'test-cross-1',
    papers: SAMPLE_PAPERS,
  });
  assert.ok(crossArToEn.results.length >= 1);
  assert.equal(crossArToEn.results[0].paper.id, 'paper-plant-dl');

  // Cross-lingual EN query -> retrieves both EN and AR bee colony papers
  const crossEnToAr = retrieveFromRagMemory('artificial bee colony decision making', {
    guestSessionId: 'test-cross-2',
    papers: SAMPLE_PAPERS,
  });
  const matchedIds = crossEnToAr.results.map((r) => r.paper.id);
  assert.ok(matchedIds.includes('paper-abc-opt'));
  assert.ok(matchedIds.includes('paper-ar-bee'));
});

test('retrieveFromRagMemory applies semantic cosine similarity, preferences, excludedKeywords, and minPublicationYear', () => {
  clearRagSessionCache();

  const papersWithEmbeddings = [
    {
      id: 'p-old-excluded',
      title: 'Machine Learning Survey in Vision',
      topic: 'Machine Learning',
      year: 2017,
      citedBy: 500,
      abstract: 'A survey of machine learning algorithms.',
      embedding: [0.0, 1.0, 0.0],
    },
    {
      id: 'p-new-preferred',
      title: 'Machine Learning Models for Medical Imaging',
      topic: 'Healthcare',
      tags: ['diagnostic'],
      year: 2024,
      citedBy: 10,
      abstract: 'Modern machine learning models in healthcare.',
      embedding: [1.0, 0.0, 0.0],
    },
  ];

  const out = retrieveFromRagMemory('machine learning', {
    guestSessionId: 'test-pref',
    papers: papersWithEmbeddings,
    queryEmbedding: [0.99, 0.01, 0.0],
    preferences: {
      favoriteTopics: ['Healthcare'],
      preferredKeywords: ['diagnostic'],
      excludedKeywords: ['survey'],
      minPublicationYear: 2022,
    },
  });

  assert.equal(out.results.length, 2);
  assert.equal(out.results[0].paper.id, 'p-new-preferred');
  assert.ok(out.results[0].score > out.results[1].score);
  assert.ok(out.results[0].semanticScore > 0.9);
  assert.ok(out.results[1].preferenceScore < 0);
});

test('isPlanningIntent and planning-mode retrieval handle broad EN and AR planning queries', () => {
  clearRagSessionCache();

  assert.equal(isPlanningIntent('make a future plan from my saved papers'), true);
  assert.equal(isPlanningIntent('identify research gaps and roadmap'), true);
  assert.equal(isPlanningIntent('اعمل لي خطة بحث مستقبلية من الأوراق المحفوظة'), true);
  assert.equal(isPlanningIntent('ما هي الفجوات البحثية والمقترح البحثي؟'), true);
  assert.equal(isPlanningIntent('any query', 'planning'), true);
  assert.equal(isPlanningIntent('what is convolutional neural network'), false);

  // Broad query with zero exact paper keywords still returns saved papers & graphSummary
  const broadEn = retrieveFromRagMemory('make a future research plan from my saved papers', {
    guestSessionId: 'test-plan-en',
    papers: SAMPLE_PAPERS,
    preferences: { favoriteTopics: ['Computer Vision'] },
    topK: 3,
  });
  assert.equal(broadEn.isPlanning, true);
  assert.equal(broadEn.results.length, 3);
  assert.equal(broadEn.graphSummary.nodeCount, 4);
  assert.ok(broadEn.graphSummary.edgeCount >= 1);
  assert.ok(Array.isArray(broadEn.graphSummary.topConnections));

  const broadAr = retrieveFromRagMemory('اقترح لي خطة بحث والتخطيط المستقبلي من الذاكرة البحثية', {
    guestSessionId: 'test-plan-ar',
    papers: SAMPLE_PAPERS,
    mode: 'planning',
    topK: 4,
  });
  assert.equal(broadAr.isPlanning, true);
  assert.equal(broadAr.results.length, 4);
});

test('retrieveFromRagMemory handles empty, null, and no-match inputs gracefully', () => {
  clearRagSessionCache();

  const emptyPapers = retrieveFromRagMemory('deep learning', { guestSessionId: 'e1', papers: [] });
  assert.deepEqual(emptyPapers.results, []);
  assert.equal(emptyPapers.graphSummary.nodeCount, 0);

  const nullPapers = retrieveFromRagMemory('deep learning', { guestSessionId: 'e2', papers: null });
  assert.deepEqual(nullPapers.results, []);

  const emptyQuery = retrieveFromRagMemory('', { guestSessionId: 'e3', papers: SAMPLE_PAPERS });
  assert.deepEqual(emptyQuery.results, []);
  assert.equal(emptyQuery.isPlanning, false);
});

test('buildPreferenceAwareQuery and rerankOpenAlexPapers apply user preferences', () => {
  const queryPrefs = buildPreferenceAwareQuery('image segmentation', {
    favoriteTopics: ['التعلم العميق', 'Medical Imaging'],
    preferredKeywords: ['transformer', 'image'],
    excludedKeywords: ['survey', ''],
    minPublicationYear: 2021,
  });

  assert.equal(queryPrefs.minPublicationYear, 2021);
  assert.deepEqual(queryPrefs.excludedKeywords, ['survey']);
  assert.ok(Array.isArray(queryPrefs.extraTerms));
  assert.ok(queryPrefs.extraTerms.some((t) => t.toLowerCase().includes('deep learning')));
  assert.ok(!queryPrefs.extraTerms.includes('image'));

  const openAlexInput = [
    { id: 'oa-1', title: 'A Survey on Segmentation', publicationYear: 2018, abstract: 'Old survey', topic: 'Other' },
    { id: 'oa-2', title: 'Transformer Medical Imaging Segmentation', publicationYear: 2024, abstract: 'Deep learning', topic: 'Medical Imaging' },
  ];
  const reranked = rerankOpenAlexPapers(openAlexInput, {
    favoriteTopics: ['Medical Imaging'],
    preferredKeywords: ['transformer'],
    excludedKeywords: ['survey'],
    minPublicationYear: 2021,
  });
  assert.equal(reranked[0].id, 'oa-2');
  assert.deepEqual(rerankOpenAlexPapers(null, {}), []);
});

test('computeTextEmbedding handles no-key, success, 404 fallback, and errors without throwing', async () => {
  let called = 0;
  const neverCalledFetch = async () => {
    called += 1;
    throw new Error('should not be called');
  };

  assert.equal(await computeTextEmbedding('deep learning', '', neverCalledFetch), null);
  assert.equal(await computeTextEmbedding('deep learning', null, neverCalledFetch), null);
  assert.equal(await computeTextEmbedding('   ', 'fake-key', neverCalledFetch), null);
  assert.equal(called, 0);

  // Primary model success
  const okFetch = async (url) => {
    assert.ok(url.includes('gemini-embedding-001:embedContent'));
    return {
      ok: true,
      status: 200,
      json: async () => ({ embedding: { values: [0.1, 0.2, 0.3] } }),
    };
  };
  assert.deepEqual(await computeTextEmbedding('deep learning', 'test-key', okFetch), [0.1, 0.2, 0.3]);

  // 404 fallback to text-embedding-004
  const attemptedUrls = [];
  const fallbackFetch = async (url) => {
    attemptedUrls.push(url);
    if (url.includes('gemini-embedding-001')) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ embedding: { values: [0.4, 0.5] } }),
    };
  };
  assert.deepEqual(await computeTextEmbedding('deep learning', 'test-key', fallbackFetch), [0.4, 0.5]);
  assert.equal(attemptedUrls.length, 2);
  assert.ok(attemptedUrls[1].includes('text-embedding-004:embedContent'));

  // Network error returns null cleanly
  const failingFetch = async () => {
    throw new Error('network down');
  };
  assert.equal(await computeTextEmbedding('deep learning', 'test-key', failingFetch), null);
});
