export interface EvidenceResponse {
  paperId?: string;
  paperTitle?: string;
  authors?: string;
  publicationYear?: number;
  sourcePassage: string;
  paperLink: string;
  retrievalScore?: number;
  evidenceStatus?: string;
  searchRank?: number;
  quote?: string;
  quoteLocation?: string;
  journal?: string;
  citedBy?: number;
  oaUrl?: string;
  topic?: string;
  sourceOrigin?: 'openalex' | 'rag_memory';
  /** Absolute paper-to-question relevance, 0..1 (feature 9). */
  relevance?: number;
  relevanceBreakdown?: RelevanceBreakdown;
  /** How well the quoted sentence supports this claim, 0..1. */
  supportScore?: number;
  stance?: 'supports' | 'contradicts';
  hasAbstract?: boolean;
  citationCheckStatus?: string;
}

export interface RelevanceBreakdown {
  semantic?: number | null;
  termCoverage: number;
  titleMatch: number;
  termsFound: string[];
  termsTotal: number;
  scoreMethod: 'hybrid' | 'keyword';
}

export type ClaimLabel =
  | 'source_supported'
  | 'ai_interpretation'
  | 'ai_recommendation'
  | 'unverified_hypothesis'
  | 'related_paper';

export type ClaimEvidenceState = 'available' | 'incomplete' | 'conflicting' | 'unavailable';

export type ConfidenceLevel = 'none' | 'low' | 'medium' | 'high';

export type ConfidenceReason =
  | 'no_papers'
  | 'all_below_threshold'
  | 'few_relevant_papers'
  | 'no_strong_papers'
  | 'mostly_unverified'
  | 'conflicting_evidence'
  | 'titles_only'
  | 'number_not_reported'
  | 'year_range_empty';

export interface AnswerConfidence {
  level: ConfidenceLevel;
  reasons: ConfidenceReason[];
  topScores?: number[];
  scoreMethod?: 'hybrid' | 'keyword';
  /** Present when level === 'none' and some weak papers were found. */
  possiblyRelated?: Array<{ title: string; paperLink: string; relevance: number }>;
}

export type ExpertiseLevel = 'beginner' | 'intermediate' | 'advanced';

export type FeedbackReason = 'not_relevant' | 'wrong_citation' | 'too_complex' | 'too_simple' | 'other';

export interface MessageFeedback {
  rating?: 'up' | 'down';
  reason?: FeedbackReason;
  flaggedPaperIds?: string[];
  at: number;
}

export type RagMode = 'search' | 'planning';

export interface UserPreferences {
  favoriteTopics: string[];
  preferredKeywords: string[];
  excludedKeywords: string[];
  minPublicationYear?: number;
  researchGoal?: string;
  autoSaveToRag: boolean;
  enableRagMemory: boolean;
  /** Persona-based profile: beginner=Guided (Nour), intermediate=Standard (Oliver), advanced=Expert (Hana). */
  expertiseLevel?: ExpertiseLevel;
  simplifiedReading?: boolean;
}

export type ReadingStatus = 'to_read' | 'read' | 'use_in_paper';

export interface RagPaper {
  id: string;
  title: string;
  authors: string[];
  publicationYear?: number | null;
  abstract: string;
  doi?: string;
  paperLink: string;
  journal?: string;
  oaUrl?: string;
  citedBy?: number;
  topic?: string;
  tags: string[];
  userNote?: string;
  sourceQuery?: string;
  savedAt: number;
  embedding?: number[];
  /** true = user put it on the reading list; false/undefined = memory only (auto-saved). */
  saved?: boolean;
  savedFrom?: { conversationId?: string; claimText?: string; question?: string };
  status?: ReadingStatus;
  relevance?: number;
  flagged?: boolean;
}

export interface ClaimResponse {
  text: string;
  type: string;
  label?: ClaimLabel;
  evidenceState?: ClaimEvidenceState;
  citationCheckStatus?: string;
  evidence: EvidenceResponse[];
}

export interface TokenUsageDetails {
  systemPromptTokens: number;
  papersTokens: number;
  historyTokens: number;
  summaryTokens: number;
  userTokens: number;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  thinkingTokens?: number;
  totalTokens: number;
  details?: TokenUsageDetails;
}

export interface ChatResponse {
  answer: string;
  thought?: string;
  thinkingDuration?: number;
  claims: ClaimResponse[];
  usage?: TokenUsage;
  updatedSummary?: string;
  answerConfidence?: AnswerConfidence;
}

export interface MessageAttachment {
  id: string;
  name: string;
  type: string;
  url: string;
  size?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thought?: string;
  thinkingDuration?: number;
  usage?: TokenUsage;
  claims?: ClaimResponse[];
  timestamp: number;
  loading?: boolean;
  isStreaming?: boolean;
  error?: string;
  isRateLimited?: boolean;
  attachments?: MessageAttachment[];
  answerConfidence?: AnswerConfidence;
  feedback?: MessageFeedback;
  /** The question this answer responds to (used for reading-list provenance). */
  question?: string;
}

/** Research paper builder (feature 2). */
export type PaperType = 'research_brief' | 'literature_review' | 'proposal';

export interface BriefParagraph {
  text: string;
  label: ClaimLabel;
  paperIds: string[];
}

export interface BriefSection {
  id: string;
  heading: string;
  paragraphs: BriefParagraph[];
  table?: { columns: string[]; rows: string[][] };
}

export interface BriefReference {
  paperId: string;
  key: string; // e.g. P1
  apa: string;
  bibtex: string;
}

export interface ResearchBrief {
  title: string;
  paperType: PaperType;
  language: 'en' | 'ar';
  sections: BriefSection[];
  references: BriefReference[];
  generatedBy?: 'model' | 'template';
}

export interface BriefRequest {
  topic: string;
  researchQuestion?: string;
  papers: RagPaper[];
  language: 'en' | 'ar';
  expertiseLevel?: ExpertiseLevel;
  paperType: PaperType;
  model?: string;
  apiKey?: string;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  summary?: string;
  updatedAt: number;
  isStarred?: boolean;
}

export type ThinkingControlType = 'none' | 'levels';

export interface AIModelInfo {
  id: string;
  name: string;
  provider: 'openrouter' | 'gemini';
  isFree?: boolean;
  contextLength?: number;
  description?: string;
  supportsThinking?: boolean;
  thinkingControl?: ThinkingControlType;
  supportedThinkingLevels?: ThinkingLevel[];
  thinkingNote?: string;
}

export interface ModelsResponse {
  status: string;
  currentModel: string;
  defaultModel: string;
  openRouterConnected: boolean;
  openRouterModels: AIModelInfo[];
  geminiModels: AIModelInfo[];
}

export type ThinkingLevel = 'auto' | 'off' | 'low' | 'medium' | 'high';

export interface AppSettings {
  backendUrl: string;
  language: 'auto' | 'en' | 'ar';
  isDarkMode: boolean;
  useMockMode: boolean;
  provider?: 'openrouter' | 'gemini';
  selectedModel?: string;
  geminiModel?: string;
  openRouterModel?: string;
  customApiKey?: string;
  openRouterApiKey?: string;
  highContrastMode?: boolean;
  fontSize?: 'normal' | 'large' | 'x-large';
  thinkingLevel?: ThinkingLevel;
}
