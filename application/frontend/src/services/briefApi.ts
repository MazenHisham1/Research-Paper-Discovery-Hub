/**
 * Research brief builder API (feature 2).
 *
 * generateBrief() calls POST /api/brief on the backend.
 * buildLocalTemplateBrief() is a client-side port of the server's buildTemplateBrief:
 * same structure, labels, P-keys and metadata-only references. It is used in mock
 * mode and whenever the request fails, so the offline demo always works.
 */
import type {
  BriefParagraph,
  BriefReference,
  BriefRequest,
  BriefSection,
  ClaimLabel,
  PaperType,
  RagPaper,
  ResearchBrief,
} from '../types';
import { formatApa, formatBibtex, shortAuthorText } from '../utils/citations';

export const MAX_BRIEF_PAPERS = 30;

const VALID_PAPER_TYPES: PaperType[] = ['research_brief', 'literature_review', 'proposal'];
const VALID_LABELS: ClaimLabel[] = [
  'source_supported',
  'ai_interpretation',
  'ai_recommendation',
  'unverified_hypothesis',
  'related_paper',
];

export const BRIEF_HEADINGS: Record<'en' | 'ar', Record<string, string>> = {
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

export const PAPER_TYPE_NAMES: Record<'en' | 'ar', Record<PaperType, string>> = {
  en: { research_brief: 'Research brief', literature_review: 'Literature review', proposal: 'Research proposal' },
  ar: { research_brief: 'ملخص بحثي', literature_review: 'مراجعة أدبيات', proposal: 'مقترح بحثي' },
};

function cleanText(value: unknown, maxLen = 500): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, maxLen) : '';
}

/** Papers trimmed for the request body (no embeddings, bounded text). */
function toRequestPaper(p: RagPaper): Partial<RagPaper> {
  return {
    id: p.id,
    title: p.title,
    authors: Array.isArray(p.authors) ? p.authors : [],
    publicationYear: p.publicationYear ?? null,
    abstract: typeof p.abstract === 'string' ? p.abstract.slice(0, 1500) : '',
    doi: p.doi,
    paperLink: p.paperLink,
    journal: p.journal,
    savedFrom: p.savedFrom,
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Validates and normalizes a brief from the network. Throws when unusable. */
function parseBriefResponse(raw: unknown, req: BriefRequest): ResearchBrief {
  if (!isObject(raw) || !Array.isArray(raw.sections) || raw.sections.length === 0) {
    throw new Error('Invalid brief response');
  }
  const sections: BriefSection[] = raw.sections.filter(isObject).map((s, i) => {
    const paragraphs: BriefParagraph[] = (Array.isArray(s.paragraphs) ? s.paragraphs : [])
      .filter(isObject)
      .map((p) => ({
        text: typeof p.text === 'string' ? p.text : '',
        label: VALID_LABELS.includes(p.label as ClaimLabel) ? (p.label as ClaimLabel) : 'ai_interpretation',
        paperIds: Array.isArray(p.paperIds) ? p.paperIds.filter((x): x is string => typeof x === 'string') : [],
      }))
      .filter((p) => p.text.trim().length > 0);
    let table: BriefSection['table'];
    if (isObject(s.table) && Array.isArray(s.table.columns) && Array.isArray(s.table.rows)) {
      table = {
        columns: s.table.columns.map((c) => String(c ?? '')),
        rows: s.table.rows.filter(Array.isArray).map((r) => (r as unknown[]).map((c) => String(c ?? ''))),
      };
    }
    return {
      id: typeof s.id === 'string' && s.id ? s.id : `section_${i + 1}`,
      heading: typeof s.heading === 'string' ? s.heading : '',
      paragraphs,
      ...(table ? { table } : {}),
    };
  });
  const references: BriefReference[] = (Array.isArray(raw.references) ? raw.references : [])
    .filter(isObject)
    .map((r) => ({
      paperId: String(r.paperId ?? ''),
      key: String(r.key ?? ''),
      apa: String(r.apa ?? ''),
      bibtex: String(r.bibtex ?? ''),
    }))
    .filter((r) => r.key && r.apa);
  const lang = raw.language === 'ar' || raw.language === 'en' ? raw.language : req.language;
  return {
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : req.topic,
    paperType: VALID_PAPER_TYPES.includes(raw.paperType as PaperType) ? (raw.paperType as PaperType) : req.paperType,
    language: lang,
    sections,
    // References are always rebuilt locally when the server sent none.
    references: references.length ? references : buildReferences(req.papers),
    generatedBy: raw.generatedBy === 'model' ? 'model' : 'template',
  };
}

/** POST `${baseUrl}/api/brief`. Throws on network/HTTP/shape errors. */
export async function generateBrief(
  baseUrl: string,
  req: BriefRequest,
  signal?: AbortSignal
): Promise<ResearchBrief> {
  const cleanBase = (baseUrl || '').replace(/\/+$/, '');
  if (!cleanBase) throw new Error('No backend URL configured');
  const body: Record<string, unknown> = {
    topic: req.topic,
    researchQuestion: req.researchQuestion,
    papers: req.papers.slice(0, MAX_BRIEF_PAPERS).map(toRequestPaper),
    language: req.language,
    expertiseLevel: req.expertiseLevel,
    paperType: req.paperType,
  };
  if (req.model) body.model = req.model;
  if (req.apiKey) body.apiKey = req.apiKey;
  const res = await fetch(`${cleanBase}/api/brief`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let detail = '';
    try {
      const data: unknown = await res.json();
      if (isObject(data) && typeof data.error === 'string') detail = data.error;
    } catch {
      // ignore
    }
    throw new Error(detail || `Brief request failed (${res.status})`);
  }
  const data: unknown = await res.json();
  return parseBriefResponse(data, req);
}

/**
 * Regenerate one section: builds a new brief (server, or local template in mock mode)
 * and returns the section with the same id, or null if it is missing.
 */
export async function regenerateSection(
  baseUrl: string,
  req: BriefRequest,
  sectionId: string,
  options: { useMockMode?: boolean; signal?: AbortSignal } = {}
): Promise<{ section: BriefSection | null; offline: boolean }> {
  let brief: ResearchBrief;
  let offline = false;
  if (options.useMockMode) {
    brief = buildLocalTemplateBrief(req);
  } else {
    try {
      brief = await generateBrief(baseUrl, req, options.signal);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      brief = buildLocalTemplateBrief(req);
      offline = true;
    }
  }
  return { section: brief.sections.find((s) => s.id === sectionId) ?? null, offline };
}

/* ------------------------------------------------------------------ */
/* Local template (port of server buildTemplateBrief)                  */
/* ------------------------------------------------------------------ */

interface KeyedPaper {
  paper: RagPaper;
  id: string;
  key: string;
  title: string;
  abstract: string;
  publicationYear: number | null;
}

function keyPapers(papers: RagPaper[]): KeyedPaper[] {
  return papers
    .filter((p) => p && typeof p === 'object')
    .slice(0, MAX_BRIEF_PAPERS)
    .map((p, i) => {
      const y = Number(p.publicationYear);
      return {
        paper: p,
        id: cleanText(String(p.id ?? ''), 300) || `paper-${i + 1}`,
        key: `P${i + 1}`,
        title: cleanText(p.title, 400) || 'Untitled paper',
        abstract: typeof p.abstract === 'string' ? p.abstract.replace(/\s+/g, ' ').trim().slice(0, 1500) : '',
        publicationYear: Number.isFinite(y) && y >= 1000 && y <= 2100 ? Math.trunc(y) : null,
      };
    });
}

/** References from metadata only, keys P1..Pn in input order. */
export function buildReferences(papers: RagPaper[]): BriefReference[] {
  return keyPapers(papers).map((k) => ({
    paperId: k.id,
    key: k.key,
    apa: formatApa(k.paper),
    bibtex: formatBibtex(k.paper, k.key),
  }));
}

function hasAbstract(abstract: string): boolean {
  return abstract.trim().length > 40;
}

function splitSentences(text: string): string[] {
  const c = String(text || '').replace(/\s+/g, ' ').trim();
  if (!c) return [];
  const sentences = c
    .split(/(?<=[.?!؟])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);
  return sentences.length > 0 ? sentences : [c];
}

function firstSentences(text: string, count = 2, maxLen = 420): string {
  const joined = splitSentences(text).slice(0, count).join(' ');
  return joined.length > maxLen ? `${joined.slice(0, maxLen - 3).trimEnd()}...` : joined;
}

function findSentence(text: string, re: RegExp): string {
  const sentence = splitSentences(text).find((s) => re.test(s)) || '';
  return sentence.length > 200 ? `${sentence.slice(0, 197).trimEnd()}...` : sentence;
}

export function buildLocalTemplateBrief(req: BriefRequest): ResearchBrief {
  const lang: 'en' | 'ar' = req.language === 'ar' ? 'ar' : 'en';
  const type: PaperType = VALID_PAPER_TYPES.includes(req.paperType) ? req.paperType : 'research_brief';
  const papers = keyPapers(req.papers || []);
  const H = BRIEF_HEADINGS[lang];
  const topicText =
    cleanText(req.topic, 300) ||
    cleanText(req.researchQuestion, 300) ||
    (lang === 'ar' ? 'الموضوع المختار' : 'the selected topic');
  const rq = cleanText(req.researchQuestion, 400);
  const n = papers.length;
  const range = n > 1 ? `[P1]–[P${n}]` : '[P1]';

  const intro =
    lang === 'ar'
      ? `يتناول هذا ${PAPER_TYPE_NAMES.ar[type]} موضوع "${topicText}"${rq ? `، انطلاقًا من السؤال البحثي: "${rq}"` : ''}. يعتمد على ${n} ${n === 1 ? 'ورقة مختارة' : 'أوراق مختارة'} ${range}، ويلخصها من المستخلصات المتاحة فقط، لذلك يجب الرجوع إلى النص الكامل لكل ورقة قبل الاعتماد عليها.`
      : `This ${PAPER_TYPE_NAMES.en[type].toLowerCase()} looks at ${topicText}${rq ? `, guided by the research question: "${rq}"` : ''}. It draws on ${n} selected paper${n === 1 ? '' : 's'} ${range} and summarizes them from their abstracts only, so check each paper's full text before relying on it.`;

  const litParagraphs: BriefParagraph[] = papers.map((p) => {
    const who = `${shortAuthorText(p.paper, lang)} (${p.publicationYear || (lang === 'ar' ? 'بدون تاريخ' : 'n.d.')})`;
    if (hasAbstract(p.abstract)) {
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
  const methodRe =
    /\b(we propose|we present|we develop|we introduce|we use|using|based on|method|approach|framework|model|this (?:study|paper|work))\b/i;
  const findingRe = /\b(results?|show|shows|showed|found|find|achiev|outperform|improv|conclud|demonstrat|reveal|indicat|suggest)/i;
  const table = {
    columns:
      lang === 'ar' ? ['الورقة', 'السنة', 'المنهج/التركيز', 'النتيجة الرئيسية'] : ['Paper', 'Year', 'Method/Focus', 'Key finding'],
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
    title: `${PAPER_TYPE_NAMES[lang][type]}: ${topicText}`,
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
    references: buildReferences(req.papers || []),
    generatedBy: 'template',
  };
}
