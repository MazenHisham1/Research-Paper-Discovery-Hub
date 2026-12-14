import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Input,
  Select,
  Button,
  Tag,
  Typography,
  Alert,
  Checkbox,
  Tooltip,
  Popconfirm,
  Empty,
  message,
} from 'antd';
import {
  ArrowUpOutlined,
  ArrowDownOutlined,
  DeleteOutlined,
  ReloadOutlined,
  PlusOutlined,
  FileMarkdownOutlined,
  FilePdfOutlined,
  FileWordOutlined,
  CodeOutlined,
  ThunderboltOutlined,
  SafetyCertificateOutlined,
  FileAddOutlined,
} from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {
  BriefParagraph,
  BriefRequest,
  ClaimLabel,
  ExpertiseLevel,
  PaperType,
  RagPaper,
  ResearchBrief,
} from '../types';
import { buildLocalTemplateBrief, generateBrief, regenerateSection } from '../services/briefApi';
import {
  LABEL_META,
  LEGEND_LABELS,
  documentToMarkdown,
  exportLatex,
  exportMarkdown,
  exportPdf,
  exportWord,
  labelText,
  sectionToMarkdown,
} from '../utils/paperExport';
import type { MarkdownOptions, PaperDocument, VerificationItem } from '../utils/paperExport';

const { Text, Title } = Typography;

export interface PaperBuilderProps {
  open: boolean;
  onClose: () => void;
  language: 'en' | 'ar';
  isDarkMode: boolean;
  /** The papers selected on the reading list. */
  papers: RagPaper[];
  backendUrl: string;
  useMockMode: boolean;
  expertiseLevel?: ExpertiseLevel;
  model?: string;
  apiKey?: string;
}

/* ------------------------------------------------------------------ */
/* Draft state + localStorage persistence                               */
/* ------------------------------------------------------------------ */

interface EditorSection {
  uid: string;
  id: string;
  heading: string;
  markdown: string;
  /** Paragraphs as generated (labels and cited papers), for badges and the checklist. */
  paragraphs: BriefParagraph[];
}

interface StoredDraft {
  id: string;
  paperKey: string;
  updatedAt: number;
  topic: string;
  researchQuestion: string;
  paperType: PaperType;
  docLanguage: 'en' | 'ar';
  title: string;
  brief: ResearchBrief | null;
  sections: EditorSection[];
  checked: Record<string, boolean>;
  includeAppendix: boolean;
}

const DRAFTS_KEY = 'pp_paper_drafts_v1';
const MAX_STORED_DRAFTS = 10;
const PAPER_TYPES: PaperType[] = ['research_brief', 'literature_review', 'proposal'];

let uidCounter = 0;
function newUid(prefix = 's'): string {
  uidCounter += 1;
  return `${prefix}${Date.now().toString(36)}${uidCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function paperSetKey(papers: RagPaper[]): string {
  return papers
    .map((p) => p.id)
    .sort()
    .join('|');
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function parseSection(raw: unknown): EditorSection | null {
  if (!isRecord(raw)) return null;
  const paragraphs = Array.isArray(raw.paragraphs)
    ? raw.paragraphs.filter(isRecord).map((p) => ({
        text: typeof p.text === 'string' ? p.text : '',
        label: (typeof p.label === 'string' && p.label in LABEL_META ? p.label : 'ai_interpretation') as ClaimLabel,
        paperIds: Array.isArray(p.paperIds) ? p.paperIds.filter((x): x is string => typeof x === 'string') : [],
      }))
    : [];
  return {
    uid: typeof raw.uid === 'string' && raw.uid ? raw.uid : newUid(),
    id: typeof raw.id === 'string' ? raw.id : 'custom',
    heading: typeof raw.heading === 'string' ? raw.heading : '',
    markdown: typeof raw.markdown === 'string' ? raw.markdown : '',
    paragraphs,
  };
}

function parseDraft(raw: unknown): StoredDraft | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.paperKey !== 'string') return null;
  const brief = isRecord(raw.brief) && Array.isArray(raw.brief.sections) && Array.isArray(raw.brief.references)
    ? (raw.brief as unknown as ResearchBrief)
    : null;
  const checked: Record<string, boolean> = {};
  if (isRecord(raw.checked)) {
    for (const [k, v] of Object.entries(raw.checked)) if (v === true) checked[k] = true;
  }
  return {
    id: raw.id,
    paperKey: raw.paperKey,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    topic: typeof raw.topic === 'string' ? raw.topic : '',
    researchQuestion: typeof raw.researchQuestion === 'string' ? raw.researchQuestion : '',
    paperType: PAPER_TYPES.includes(raw.paperType as PaperType) ? (raw.paperType as PaperType) : 'research_brief',
    docLanguage: raw.docLanguage === 'ar' ? 'ar' : 'en',
    title: typeof raw.title === 'string' ? raw.title : '',
    brief,
    sections: Array.isArray(raw.sections)
      ? raw.sections.map(parseSection).filter((s): s is EditorSection => Boolean(s))
      : [],
    checked,
    includeAppendix: raw.includeAppendix === true,
  };
}

function loadDrafts(): StoredDraft[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(DRAFTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    const list = isRecord(parsed) && Array.isArray(parsed.drafts) ? parsed.drafts : [];
    return list.map(parseDraft).filter((d): d is StoredDraft => Boolean(d));
  } catch {
    return [];
  }
}

function persistDraft(draft: StoredDraft): void {
  try {
    if (typeof localStorage === 'undefined') return;
    let drafts = [draft, ...loadDrafts().filter((d) => d.id !== draft.id)]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_STORED_DRAFTS);
    // On quota errors drop the oldest drafts and retry.
    while (drafts.length > 0) {
      try {
        localStorage.setItem(DRAFTS_KEY, JSON.stringify({ version: 1, drafts }));
        return;
      } catch {
        if (drafts.length === 1) return;
        drafts = drafts.slice(0, -1);
      }
    }
  } catch {
    // ignore storage errors
  }
}

function initialDraft(papers: RagPaper[], language: 'en' | 'ar'): StoredDraft {
  const key = paperSetKey(papers);
  const existing = loadDrafts()
    .filter((d) => d.paperKey === key)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (existing) return existing;
  const question = papers.find((p) => p.savedFrom?.question)?.savedFrom?.question ?? '';
  return {
    id: newUid('d'),
    paperKey: key,
    updatedAt: Date.now(),
    topic: '',
    researchQuestion: question,
    paperType: 'literature_review',
    docLanguage: language,
    title: '',
    brief: null,
    sections: [],
    checked: {},
    includeAppendix: false,
  };
}

function toEditorSections(brief: ResearchBrief): EditorSection[] {
  return brief.sections.map((s) => ({
    uid: newUid(),
    id: s.id,
    heading: s.heading,
    markdown: sectionToMarkdown(s),
    paragraphs: s.paragraphs,
  }));
}

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function excerpt(text: string, max = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/* ------------------------------------------------------------------ */
/* Body (mounted only while open, so state starts fresh each time)      */
/* ------------------------------------------------------------------ */

type DraftNotice = 'offline' | 'template' | 'mock' | null;

const PaperBuilderBody: React.FC<Omit<PaperBuilderProps, 'open'>> = ({
  onClose,
  language,
  isDarkMode,
  papers,
  backendUrl,
  useMockMode,
  expertiseLevel,
  model,
  apiKey,
}) => {
  const isArabic = language === 'ar';
  const dir = isArabic ? 'rtl' : 'ltr';
  const t = (en: string, ar: string) => (isArabic ? ar : en);

  const [initial] = useState(() => initialDraft(papers, language));
  const [draftId, setDraftId] = useState(initial.id);
  const [topic, setTopic] = useState(initial.topic);
  const [researchQuestion, setResearchQuestion] = useState(initial.researchQuestion);
  const [paperType, setPaperType] = useState<PaperType>(initial.paperType);
  const [docLanguage, setDocLanguage] = useState<'en' | 'ar'>(initial.docLanguage);
  const [title, setTitle] = useState(initial.title);
  const [brief, setBrief] = useState<ResearchBrief | null>(initial.brief);
  const [sections, setSections] = useState<EditorSection[]>(initial.sections);
  const [checked, setChecked] = useState<Record<string, boolean>>(initial.checked);
  const [includeAppendix, setIncludeAppendix] = useState(initial.includeAppendix);
  const [loading, setLoading] = useState(false);
  const [regenerating, setRegenerating] = useState<string | null>(null);
  const [notice, setNotice] = useState<DraftNotice>(null);
  const [restored, setRestored] = useState(() => initial.sections.length > 0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const paperKey = initial.paperKey;
  const references = useMemo(() => brief?.references ?? [], [brief]);
  const outputLanguage: 'en' | 'ar' = brief?.language ?? docLanguage;

  // Persist the draft (debounced) whenever it changes.
  useEffect(() => {
    if (!brief && sections.length === 0) return;
    const timer = window.setTimeout(() => {
      persistDraft({
        id: draftId,
        paperKey,
        updatedAt: Date.now(),
        topic,
        researchQuestion,
        paperType,
        docLanguage,
        title,
        brief,
        sections,
        checked,
        includeAppendix,
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [draftId, paperKey, topic, researchQuestion, paperType, docLanguage, title, brief, sections, checked, includeAppendix]);

  const paperDoc: PaperDocument = useMemo(
    () => ({
      title,
      language: outputLanguage,
      paperType,
      sections: sections.map((s) => ({ id: s.id, heading: s.heading, markdown: s.markdown })),
      references,
    }),
    [title, outputLanguage, paperType, sections, references]
  );

  const keyById = useMemo(() => new Map(references.map((r) => [r.paperId, r.key])), [references]);
  const paperById = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers]);

  const checklist = useMemo(
    () =>
      sections.flatMap((s) =>
        s.paragraphs
          .map((p, i) => ({ rowKey: `${s.uid}:${i}`, section: s, paragraph: p }))
          .filter((row) => row.paragraph.paperIds.length > 0)
      ),
    [sections]
  );
  const uncheckedCount = checklist.filter((row) => !checked[row.rowKey]).length;

  const verificationItems: VerificationItem[] = checklist.map((row) => ({
    label: row.paragraph.label,
    keys: row.paragraph.paperIds.map((id) => keyById.get(id)).filter((k): k is string => Boolean(k)),
    excerpt: excerpt(row.paragraph.text, 220),
    checked: Boolean(checked[row.rowKey]),
  }));

  const exportOptions: MarkdownOptions = {
    papers,
    verification: verificationItems,
    includeVerification: includeAppendix,
  };

  const previewSource = useMemo(() => documentToMarkdown(paperDoc, { papers }), [paperDoc, papers]);
  const previewMarkdown = useDebounced(previewSource, 300);

  const buildRequest = (langOverride?: 'en' | 'ar'): BriefRequest => ({
    topic: topic.trim(),
    researchQuestion: researchQuestion.trim() || undefined,
    papers,
    language: langOverride ?? docLanguage,
    expertiseLevel,
    paperType,
    model,
    apiKey,
  });

  const handleGenerate = async () => {
    if (papers.length === 0) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setNotice(null);
    setRestored(false);
    const req = buildRequest();
    let result: ResearchBrief;
    let nextNotice: DraftNotice = null;
    if (useMockMode) {
      result = buildLocalTemplateBrief(req);
      nextNotice = 'mock';
    } else {
      try {
        result = await generateBrief(backendUrl, req, ctrl.signal);
        if (result.generatedBy === 'template') nextNotice = 'template';
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        result = buildLocalTemplateBrief(req);
        nextNotice = 'offline';
      }
    }
    if (ctrl.signal.aborted) return;
    setBrief(result);
    setTitle(result.title);
    setSections(toEditorSections(result));
    setChecked({});
    setNotice(nextNotice);
    setLoading(false);
  };

  const handleRegenerate = async (section: EditorSection) => {
    if (!brief) return;
    setRegenerating(section.uid);
    try {
      const { section: fresh, offline } = await regenerateSection(backendUrl, buildRequest(brief.language), section.id, {
        useMockMode,
      });
      if (!fresh) {
        message.warning(t('This section cannot be regenerated.', 'لا يمكن إعادة توليد هذا القسم.'));
        return;
      }
      setSections((prev) =>
        prev.map((s) =>
          s.uid === section.uid
            ? { uid: newUid(), id: fresh.id, heading: fresh.heading, markdown: sectionToMarkdown(fresh), paragraphs: fresh.paragraphs }
            : s
        )
      );
      if (offline) setNotice('offline');
      message.success(t('Section regenerated', 'تمت إعادة توليد القسم'));
    } catch {
      message.error(t('Could not regenerate this section.', 'تعذرت إعادة توليد هذا القسم.'));
    } finally {
      setRegenerating(null);
    }
  };

  const updateSection = (uid: string, patch: Partial<EditorSection>) =>
    setSections((prev) => prev.map((s) => (s.uid === uid ? { ...s, ...patch } : s)));

  const moveSection = (index: number, delta: number) =>
    setSections((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  const deleteSection = (uid: string) => setSections((prev) => prev.filter((s) => s.uid !== uid));

  const addSection = () =>
    setSections((prev) => [
      ...prev,
      { uid: newUid(), id: `custom_${prev.length + 1}`, heading: t('New section', 'قسم جديد'), markdown: '', paragraphs: [] },
    ]);

  const startNewDraft = () => {
    abortRef.current?.abort();
    setLoading(false);
    setDraftId(newUid('d'));
    setBrief(null);
    setTitle('');
    setSections([]);
    setChecked({});
    setNotice(null);
    setRestored(false);
  };

  const regenerableIds = useMemo(() => new Set(brief?.sections.map((s) => s.id) ?? []), [brief]);
  const hasDraft = sections.length > 0;

  const handleExportPdf = () => {
    void exportPdf(paperDoc, exportOptions).then((ok) => {
      if (!ok) message.warning(t('Allow pop-ups for this site to export the PDF.', 'اسمح بالنوافذ المنبثقة لهذا الموقع لتصدير PDF.'));
    });
  };
  const handleExportWord = () => {
    void exportWord(paperDoc, exportOptions).catch(() =>
      message.error(t('Word export failed.', 'فشل التصدير إلى Word.'))
    );
  };

  const panelBg = isDarkMode ? '#1B2A21' : '#FFFFFF';
  const panelBorder = isDarkMode ? 'rgba(168, 196, 177, 0.25)' : 'var(--sage-200)';
  const subtleBg = isDarkMode ? 'rgba(168, 196, 177, 0.08)' : 'var(--sage-50)';

  const noticeText: Record<Exclude<DraftNotice, null>, { type: 'warning' | 'info'; en: string; ar: string; dEn: string; dAr: string }> = {
    offline: {
      type: 'warning',
      en: 'Offline draft built from paper metadata',
      ar: 'مسودة بدون اتصال مبنية من بيانات الأوراق',
      dEn: 'The server could not be reached, so this draft was built in your browser from titles and abstracts only.',
      dAr: 'تعذر الوصول إلى الخادم، لذلك بُنيت هذه المسودة في المتصفح من العناوين والمستخلصات فقط.',
    },
    template: {
      type: 'info',
      en: 'Template draft built from paper metadata',
      ar: 'مسودة من قالب مبنية من بيانات الأوراق',
      dEn: 'The AI model was not available, so the server used a fixed template with the abstracts.',
      dAr: 'لم يكن نموذج الذكاء الاصطناعي متاحًا، لذلك استخدم الخادم قالبًا ثابتًا مع المستخلصات.',
    },
    mock: {
      type: 'info',
      en: 'Demo mode: draft built from paper metadata',
      ar: 'وضع العرض: مسودة مبنية من بيانات الأوراق',
      dEn: 'Mock mode is on, so the draft was built in your browser without calling the AI model.',
      dAr: 'وضع المحاكاة مفعّل، لذلك بُنيت المسودة في المتصفح دون استدعاء نموذج الذكاء الاصطناعي.',
    },
  };

  return (
    <div id="paper-builder" dir={dir} lang={language} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top bar */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 8,
          alignItems: 'end',
          padding: 12,
          borderRadius: 14,
          background: subtleBg,
          border: `1px solid ${panelBorder}`,
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, gridColumn: 'span 2', minWidth: 0 }}>
          <Text strong style={{ fontSize: 12 }}>{t('Topic', 'الموضوع')}</Text>
          <Input
            id="paper-topic-input"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder={t('e.g. Deep learning for crop disease detection', 'مثال: التعلم العميق لاكتشاف أمراض المحاصيل')}
            maxLength={300}
            dir="auto"
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, gridColumn: 'span 2', minWidth: 0 }}>
          <Text strong style={{ fontSize: 12 }}>{t('Research question', 'السؤال البحثي')}</Text>
          <Input
            id="paper-question-input"
            value={researchQuestion}
            onChange={(e) => setResearchQuestion(e.target.value)}
            placeholder={t('Optional', 'اختياري')}
            maxLength={400}
            dir="auto"
          />
        </label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Text strong style={{ fontSize: 12 }} id="paper-type-label">{t('Paper type', 'نوع الورقة')}</Text>
          <Select<PaperType>
            value={paperType}
            onChange={setPaperType}
            aria-labelledby="paper-type-label"
            options={[
              { value: 'research_brief', label: t('Research brief', 'ملخص بحثي') },
              { value: 'literature_review', label: t('Literature review', 'مراجعة أدبيات') },
              { value: 'proposal', label: t('Proposal', 'مقترح بحثي') },
            ]}
          />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Text strong style={{ fontSize: 12 }} id="paper-lang-label">{t('Paper language', 'لغة الورقة')}</Text>
          <Select<'en' | 'ar'>
            value={docLanguage}
            onChange={setDocLanguage}
            aria-labelledby="paper-lang-label"
            options={[
              { value: 'en', label: 'English' },
              { value: 'ar', label: 'العربية' },
            ]}
          />
        </div>
        <Popconfirm
          title={t('Replace the current draft?', 'استبدال المسودة الحالية؟')}
          description={t('Your edits to the sections will be lost.', 'ستضيع تعديلاتك على الأقسام.')}
          okText={t('Replace', 'استبدال')}
          cancelText={t('Cancel', 'إلغاء')}
          disabled={!hasDraft}
          onConfirm={() => void handleGenerate()}
        >
          <Button
            id="generate-draft-btn"
            type="primary"
            icon={<ThunderboltOutlined aria-hidden="true" />}
            loading={loading}
            disabled={papers.length === 0}
            onClick={hasDraft ? undefined : () => void handleGenerate()}
          >
            {t('Generate draft', 'أنشئ مسودة')}
          </Button>
        </Popconfirm>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <Tooltip title={papers.map((p, i) => `P${i + 1}: ${p.title}`).join('\n')} styles={{ root: { whiteSpace: 'pre-line' } }}>
          <Text type="secondary" style={{ fontSize: 12.5 }} tabIndex={0}>
            {t(`Using ${papers.length} selected papers (P1–P${papers.length})`, `يستخدم ${papers.length} ورقة محددة (P1–P${papers.length})`)}
          </Text>
        </Tooltip>
        {restored && (
          <Tag color="green" style={{ margin: 0 }}>
            {t('Saved draft restored', 'تمت استعادة المسودة المحفوظة')}
          </Tag>
        )}
        <span style={{ flex: 1 }} />
        {hasDraft && (
          <Popconfirm
            title={t('Start a new empty draft?', 'بدء مسودة جديدة فارغة؟')}
            description={t('The current draft stays saved on this device.', 'تبقى المسودة الحالية محفوظة على هذا الجهاز.')}
            okText={t('Start new', 'ابدأ')}
            cancelText={t('Cancel', 'إلغاء')}
            onConfirm={startNewDraft}
          >
            <Button size="small" icon={<FileAddOutlined aria-hidden="true" />}>
              {t('New draft', 'مسودة جديدة')}
            </Button>
          </Popconfirm>
        )}
      </div>

      {notice && (
        <Alert
          type={noticeText[notice].type}
          showIcon
          closable
          onClose={() => setNotice(null)}
          title={isArabic ? noticeText[notice].ar : noticeText[notice].en}
          description={isArabic ? noticeText[notice].dAr : noticeText[notice].dEn}
        />
      )}

      {!hasDraft ? (
        <div style={{ padding: '32px 0' }}>
          <Empty
            description={t(
              'Write a topic, choose the paper type, then press "Generate draft". You can edit every section afterwards.',
              'اكتب الموضوع، واختر نوع الورقة، ثم اضغط "أنشئ مسودة". يمكنك تعديل كل قسم بعد ذلك.'
            )}
          />
        </div>
      ) : (
        <>
          {/* Title */}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <Text strong style={{ fontSize: 12 }}>{t('Title', 'العنوان')}</Text>
            <Input
              id="paper-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              dir="auto"
              style={{ fontWeight: 600 }}
            />
          </label>

          {/* Editor + preview */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))',
              gap: 14,
              alignItems: 'start',
            }}
          >
            {/* Editor */}
            <section aria-label={t('Section editor', 'محرر الأقسام')} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {sections.map((s, index) => {
                const headingId = `paper-sec-${s.uid}`;
                const labels = s.paragraphs.slice(0, 6);
                return (
                  <div
                    key={s.uid}
                    role="group"
                    aria-labelledby={headingId}
                    style={{
                      background: panelBg,
                      border: `1px solid ${panelBorder}`,
                      borderRadius: 14,
                      padding: 12,
                      boxShadow: isDarkMode ? 'none' : 'var(--shadow-elevation-1)',
                    }}
                  >
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <Text type="secondary" id={headingId} style={{ fontSize: 12, minWidth: 18 }}>
                        {index + 1}.
                      </Text>
                      <Input
                        value={s.heading}
                        onChange={(e) => updateSection(s.uid, { heading: e.target.value })}
                        aria-label={t(`Heading of section ${index + 1}`, `عنوان القسم ${index + 1}`)}
                        dir="auto"
                        style={{ flex: '1 1 160px', fontWeight: 600 }}
                      />
                      <Tooltip title={t('Move up', 'تحريك لأعلى')}>
                        <Button
                          size="small"
                          icon={<ArrowUpOutlined aria-hidden="true" />}
                          disabled={index === 0}
                          onClick={() => moveSection(index, -1)}
                          aria-label={t(`Move section ${index + 1} up`, `تحريك القسم ${index + 1} لأعلى`)}
                        />
                      </Tooltip>
                      <Tooltip title={t('Move down', 'تحريك لأسفل')}>
                        <Button
                          size="small"
                          icon={<ArrowDownOutlined aria-hidden="true" />}
                          disabled={index === sections.length - 1}
                          onClick={() => moveSection(index, 1)}
                          aria-label={t(`Move section ${index + 1} down`, `تحريك القسم ${index + 1} لأسفل`)}
                        />
                      </Tooltip>
                      <Tooltip title={t('Regenerate this section', 'أعد توليد هذا القسم')}>
                        <Button
                          size="small"
                          icon={<ReloadOutlined aria-hidden="true" />}
                          loading={regenerating === s.uid}
                          disabled={!regenerableIds.has(s.id) || (regenerating !== null && regenerating !== s.uid)}
                          onClick={() => void handleRegenerate(s)}
                          aria-label={t(`Regenerate section ${index + 1}`, `إعادة توليد القسم ${index + 1}`)}
                        />
                      </Tooltip>
                      <Popconfirm
                        title={t('Delete this section?', 'حذف هذا القسم؟')}
                        okText={t('Delete', 'حذف')}
                        cancelText={t('Cancel', 'إلغاء')}
                        okButtonProps={{ danger: true }}
                        onConfirm={() => deleteSection(s.uid)}
                      >
                        <Button
                          size="small"
                          danger
                          icon={<DeleteOutlined aria-hidden="true" />}
                          aria-label={t(`Delete section ${index + 1}`, `حذف القسم ${index + 1}`)}
                        />
                      </Popconfirm>
                    </div>

                    {labels.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, margin: '8px 0 4px' }}>
                        {labels.map((p, i) => (
                          <Tooltip key={i} title={p.text}>
                            <Tag color={LABEL_META[p.label]?.color} style={{ margin: 0, maxWidth: '100%', whiteSpace: 'normal', fontSize: 11 }}>
                              <strong>{labelText(p.label, language)}</strong>
                              {': '}
                              <span dir="auto">{excerpt(p.text, 48)}</span>
                            </Tag>
                          </Tooltip>
                        ))}
                        {s.paragraphs.length > labels.length && (
                          <Tag style={{ margin: 0, fontSize: 11 }}>+{s.paragraphs.length - labels.length}</Tag>
                        )}
                      </div>
                    )}

                    <Input.TextArea
                      value={s.markdown}
                      onChange={(e) => updateSection(s.uid, { markdown: e.target.value })}
                      aria-label={t(`Markdown of section ${index + 1}`, `نص القسم ${index + 1} بصيغة Markdown`)}
                      autoSize={{ minRows: 3, maxRows: 18 }}
                      dir="auto"
                      style={{ marginTop: 6, fontFamily: "'JetBrains Mono', Consolas, monospace", fontSize: 12.5 }}
                    />
                  </div>
                );
              })}
              <Button icon={<PlusOutlined aria-hidden="true" />} onClick={addSection} block type="dashed">
                {t('Add section', 'أضف قسمًا')}
              </Button>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t(
                  'Cite papers with their keys, e.g. [P1] or [P1, P2]. They become (Author, Year) in the preview and \\cite{P1} in LaTeX.',
                  'استشهد بالأوراق بمفاتيحها، مثل [P1] أو [P1, P2]. تتحول إلى (المؤلف، السنة) في المعاينة و \\cite{P1} في LaTeX.'
                )}
              </Text>
            </section>

            {/* Live preview */}
            <section
              aria-label={t('Live preview', 'معاينة مباشرة')}
              style={{ position: 'sticky', top: 0, display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                <Text strong style={{ fontSize: 12 }}>{t('Labels:', 'التصنيفات:')}</Text>
                {LEGEND_LABELS.map((l) => (
                  <Tooltip key={l} title={isArabic ? LABEL_META[l].descAr : LABEL_META[l].descEn}>
                    <Tag color={LABEL_META[l].color} style={{ margin: 0, fontSize: 11 }} tabIndex={0}>
                      {labelText(l, language)}
                    </Tag>
                  </Tooltip>
                ))}
              </div>
              <div
                id="paper-preview"
                className="markdown-content"
                dir="auto"
                lang={outputLanguage}
                aria-live="off"
                style={{
                  background: '#FFFFFF',
                  color: '#1A2820',
                  border: `1px solid ${panelBorder}`,
                  borderRadius: 14,
                  padding: '20px 24px',
                  maxHeight: 'calc(100vh - 260px)',
                  minHeight: 240,
                  overflowY: 'auto',
                  fontSize: 14.5,
                  boxShadow: 'var(--shadow-elevation-2)',
                  fontFamily: outputLanguage === 'ar' ? "'IBM Plex Sans Arabic', 'Inter', sans-serif" : undefined,
                }}
                tabIndex={0}
              >
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
                  }}
                >
                  {previewMarkdown}
                </ReactMarkdown>
              </div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t(
                  'References are generated from paper metadata (never by the AI) and are rebuilt on export.',
                  'تُبنى المراجع من بيانات الأوراق (وليس من الذكاء الاصطناعي) ويُعاد بناؤها عند التصدير.'
                )}
              </Text>
            </section>
          </div>

          {/* Verification checklist */}
          <section
            id="paper-verification"
            aria-labelledby="paper-verification-title"
            style={{
              background: panelBg,
              border: `1px solid ${panelBorder}`,
              borderRadius: 14,
              padding: 14,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
              <SafetyCertificateOutlined aria-hidden="true" style={{ color: 'var(--sage-600)' }} />
              <Title level={5} id="paper-verification-title" style={{ margin: 0, fontSize: 14 }}>
                {t('Verification checklist', 'قائمة التحقق')}
              </Title>
              <span style={{ flex: 1 }} />
              <Checkbox checked={includeAppendix} onChange={(e) => setIncludeAppendix(e.target.checked)}>
                {t('Add checklist as an appendix when exporting', 'أضف القائمة كملحق عند التصدير')}
              </Checkbox>
            </div>
            {checklist.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12.5 }}>
                {t('No paragraph cites a paper yet.', 'لا توجد فقرة تستشهد بورقة بعد.')}
              </Text>
            ) : (
              <>
                <Alert
                  type={uncheckedCount === 0 ? 'success' : 'info'}
                  showIcon
                  role="status"
                  style={{ marginBottom: 10 }}
                  title={
                    isArabic
                      ? `${uncheckedCount} من ${checklist.length} ادعاءات لم يتم التحقق منها بعد`
                      : `${uncheckedCount} of ${checklist.length} claims still unchecked`
                  }
                  description={t(
                    'Open each source and confirm it says what the paragraph claims. Export is never blocked; you decide.',
                    'افتح كل مصدر وتأكد أنه يقول ما تدّعيه الفقرة. التصدير غير ممنوع أبدًا؛ القرار لك.'
                  )}
                />
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {checklist.map((row) => {
                    const cited = row.paragraph.paperIds.map((id) => ({
                      id,
                      key: keyById.get(id),
                      title: paperById.get(id)?.title,
                      link: paperById.get(id)?.paperLink,
                    }));
                    return (
                      <li
                        key={row.rowKey}
                        style={{
                          display: 'flex',
                          gap: 10,
                          alignItems: 'flex-start',
                          padding: '8px 10px',
                          borderRadius: 10,
                          background: subtleBg,
                        }}
                      >
                        <Checkbox
                          checked={Boolean(checked[row.rowKey])}
                          onChange={(e) => setChecked((prev) => ({ ...prev, [row.rowKey]: e.target.checked }))}
                          aria-label={t(
                            `I checked this source: ${excerpt(row.paragraph.text, 60)}`,
                            `تحققت من هذا المصدر: ${excerpt(row.paragraph.text, 60)}`
                          )}
                        >
                          <span style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{t('I checked this source', 'تحققت من هذا المصدر')}</span>
                        </Checkbox>
                        <div style={{ flex: 1, minWidth: 0, fontSize: 12.5 }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                            <Tag color={LABEL_META[row.paragraph.label]?.color} style={{ margin: 0, fontSize: 11 }}>
                              {labelText(row.paragraph.label, language)}
                            </Tag>
                            <Text type="secondary" style={{ fontSize: 11.5 }}>
                              {row.section.heading}
                            </Text>
                          </div>
                          <div dir="auto" style={{ marginTop: 2 }}>{excerpt(row.paragraph.text, 160)}</div>
                          <div style={{ marginTop: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
                            {cited.map((c) => (
                              <span key={c.id} dir="auto" style={{ fontSize: 12 }}>
                                <strong>[{c.key ?? '?'}]</strong>{' '}
                                {c.link && /^https?:\/\//i.test(c.link) ? (
                                  <a href={c.link} target="_blank" rel="noopener noreferrer">
                                    {c.title ?? c.id}
                                  </a>
                                ) : (
                                  c.title ?? c.id
                                )}
                              </span>
                            ))}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </section>
        </>
      )}

      {/* Footer: exports */}
      <div
        style={{
          position: 'sticky',
          bottom: 0,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          alignItems: 'center',
          padding: '10px 0 2px',
          background: isDarkMode ? '#142019' : '#FFFFFF',
          borderTop: `1px solid ${panelBorder}`,
        }}
      >
        <Text type="secondary" style={{ fontSize: 12 }}>
          {hasDraft ? t('Draft saved on this device', 'المسودة محفوظة على هذا الجهاز') : ''}
        </Text>
        <span style={{ flex: 1 }} />
        <Button
          icon={<FileMarkdownOutlined aria-hidden="true" />}
          disabled={!hasDraft}
          onClick={() => exportMarkdown(paperDoc, exportOptions)}
        >
          Markdown
        </Button>
        <Button icon={<FilePdfOutlined aria-hidden="true" />} disabled={!hasDraft} onClick={handleExportPdf}>
          PDF
        </Button>
        <Button icon={<FileWordOutlined aria-hidden="true" />} disabled={!hasDraft} onClick={handleExportWord}>
          Word
        </Button>
        <Button
          icon={<CodeOutlined aria-hidden="true" />}
          disabled={!hasDraft}
          onClick={() => exportLatex(paperDoc, exportOptions)}
        >
          {t('LaTeX + BibTeX (Overleaf)', 'LaTeX + BibTeX (Overleaf)')}
        </Button>
        <Button onClick={onClose}>{t('Close', 'إغلاق')}</Button>
      </div>
    </div>
  );
};

const PaperBuilder: React.FC<PaperBuilderProps> = ({ open, ...rest }) => {
  const isArabic = rest.language === 'ar';
  return (
    <Modal
      open={open}
      onCancel={rest.onClose}
      footer={null}
      width="95vw"
      style={{ top: 16, maxWidth: 1680 }}
      destroyOnHidden
      title={
        <span id="paper-builder-title" dir={isArabic ? 'rtl' : 'ltr'}>
          {isArabic ? 'بناء الورقة البحثية' : 'Paper builder'}
        </span>
      }
      aria-labelledby="paper-builder-title"
      styles={{ body: { maxHeight: 'calc(100vh - 110px)', overflowY: 'auto', paddingBottom: 0 } }}
    >
      {open && <PaperBuilderBody {...rest} />}
    </Modal>
  );
};

export default PaperBuilder;
