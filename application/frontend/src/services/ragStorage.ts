import type { Conversation, EvidenceResponse, RagPaper, UserPreferences } from '../types';

const GUEST_SESSION_KEY = 'researchhub_guest_session_id';
const PREFERENCES_KEY = 'researchhub_preferences';
const RAG_DB_NAME = 'researchhub_rag_db';
const RAG_DB_VERSION = 1;
const RAG_STORE_NAME = 'papers';
const RAG_FALLBACK_KEY = 'researchhub_rag_papers_fallback';

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  favoriteTopics: [],
  preferredKeywords: [],
  excludedKeywords: [],
  minPublicationYear: undefined,
  researchGoal: '',
  autoSaveToRag: true,
  enableRagMemory: true,
  expertiseLevel: 'intermediate',
  simplifiedReading: false,
};

const VALID_EXPERTISE = new Set(['beginner', 'intermediate', 'advanced']);
const VALID_READING_STATUS = new Set(['to_read', 'read', 'use_in_paper']);

let memoryPapersCache: RagPaper[] | null = null;

function generateUuidFallback(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto) {
    if (typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    if (typeof globalThis.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getOrCreateGuestSessionId(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = localStorage.getItem(GUEST_SESSION_KEY);
      if (existing && existing.trim().length > 0) {
        return existing.trim();
      }
      const created = generateUuidFallback();
      localStorage.setItem(GUEST_SESSION_KEY, created);
      return created;
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
  return generateUuidFallback();
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }
  return result;
}

function normalizeUserPreferences(raw: unknown): UserPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_USER_PREFERENCES };
  }
  const obj = raw as Record<string, unknown>;
  const rawYear = obj.minPublicationYear;
  const parsedYear =
    typeof rawYear === 'number' && Number.isFinite(rawYear) && rawYear > 0
      ? Math.floor(rawYear)
      : undefined;

  return {
    favoriteTopics: normalizeStringList(obj.favoriteTopics),
    preferredKeywords: normalizeStringList(obj.preferredKeywords),
    excludedKeywords: normalizeStringList(obj.excludedKeywords),
    minPublicationYear: parsedYear,
    researchGoal: typeof obj.researchGoal === 'string' ? obj.researchGoal : '',
    autoSaveToRag: typeof obj.autoSaveToRag === 'boolean' ? obj.autoSaveToRag : true,
    enableRagMemory: typeof obj.enableRagMemory === 'boolean' ? obj.enableRagMemory : true,
    expertiseLevel:
      typeof obj.expertiseLevel === 'string' && VALID_EXPERTISE.has(obj.expertiseLevel)
        ? (obj.expertiseLevel as UserPreferences['expertiseLevel'])
        : 'intermediate',
    simplifiedReading: obj.simplifiedReading === true,
  };
}

export function loadUserPreferences(): UserPreferences {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_USER_PREFERENCES };
    }
    const raw = localStorage.getItem(PREFERENCES_KEY);
    if (!raw) {
      return { ...DEFAULT_USER_PREFERENCES };
    }
    return normalizeUserPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_USER_PREFERENCES };
  }
}

export function saveUserPreferences(prefs: UserPreferences): void {
  const normalized = normalizeUserPreferences(prefs);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify(normalized));
    }
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

function extractDoi(input?: string): string | undefined {
  if (!input) return undefined;
  const trimmed = input.trim();
  const urlMatch = trimmed.match(/(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)(10\.\d{4,9}\/[^\s?#]+)/i);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1].replace(/[.,;)\]]+$/, '').replace(/\/+$/, '').toLowerCase();
  }
  const bareMatch = trimmed.match(/^(10\.\d{4,9}\/[^\s?#]+)$/i);
  if (bareMatch && bareMatch[1]) {
    return bareMatch[1].replace(/[.,;)\]]+$/, '').replace(/\/+$/, '').toLowerCase();
  }
  return undefined;
}

function extractOpenAlexId(input?: string): string | undefined {
  if (!input) return undefined;
  const match = input.trim().match(/(?:https?:\/\/openalex\.org\/)?(W\d{4,})/i);
  return match && match[1] ? match[1].toUpperCase() : undefined;
}

function normalizeCanonicalPaperId(
  paperId?: string,
  paperLink?: string,
  title?: string,
  publicationYear?: number | null
): { id: string; doi?: string } {
  const doi = extractDoi(paperId) || extractDoi(paperLink);
  if (doi) {
    return { id: `doi:${doi}`, doi };
  }

  const oaId = extractOpenAlexId(paperId) || extractOpenAlexId(paperLink);
  if (oaId) {
    return { id: `openalex:${oaId}` };
  }

  if (paperId && paperId.trim()) {
    return { id: paperId.trim().toLowerCase().replace(/\/+$/, '') };
  }

  if (paperLink && paperLink.trim()) {
    return { id: paperLink.trim().toLowerCase().replace(/\/+$/, '') };
  }

  const slug = (title || 'untitled')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  const yearSuffix = publicationYear ? `:${publicationYear}` : '';
  return { id: `title:${slug || 'paper'}${yearSuffix}` };
}

function parseAuthorsString(authors?: string | string[]): string[] {
  if (Array.isArray(authors)) {
    return normalizeStringList(authors);
  }
  if (!authors || typeof authors !== 'string') {
    return [];
  }
  const parts = authors
    .split(/\s*(?:,|;|\band\b|&)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
  return normalizeStringList(parts);
}

export function evidenceToRagPaper(ev: EvidenceResponse, sourceQuery?: string): RagPaper {
  const { id, doi } = normalizeCanonicalPaperId(
    ev.paperId,
    ev.paperLink,
    ev.paperTitle,
    ev.publicationYear
  );
  const cleanTitle = (ev.paperTitle || 'Untitled Paper').trim();
  const cleanAbstract = (ev.sourcePassage || ev.quote || '').trim();
  const cleanLink = (
    ev.paperLink ||
    (doi ? `https://doi.org/${doi}` : '') ||
    ev.oaUrl ||
    ''
  ).trim();
  const topic = ev.topic?.trim() || undefined;

  return {
    id,
    title: cleanTitle,
    authors: parseAuthorsString(ev.authors),
    publicationYear: typeof ev.publicationYear === 'number' ? ev.publicationYear : null,
    abstract: cleanAbstract,
    doi,
    paperLink: cleanLink,
    journal: ev.journal?.trim() || undefined,
    oaUrl: ev.oaUrl?.trim() || undefined,
    citedBy: typeof ev.citedBy === 'number' ? ev.citedBy : undefined,
    topic,
    tags: topic ? [topic] : [],
    sourceQuery: sourceQuery?.trim() || undefined,
    savedAt: Date.now(),
  };
}

function normalizeRagPaper(raw: Partial<RagPaper>): RagPaper {
  const { id: derivedId, doi: derivedDoi } = normalizeCanonicalPaperId(
    raw.id || raw.doi,
    raw.paperLink,
    raw.title,
    raw.publicationYear
  );
  const id = raw.id && raw.id.trim() ? raw.id.trim() : derivedId;
  const doi = raw.doi?.trim().toLowerCase() || derivedDoi;

  return {
    id,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Untitled Paper',
    authors: parseAuthorsString(raw.authors),
    publicationYear:
      typeof raw.publicationYear === 'number' && Number.isFinite(raw.publicationYear)
        ? raw.publicationYear
        : null,
    abstract: typeof raw.abstract === 'string' ? raw.abstract : '',
    doi,
    paperLink:
      typeof raw.paperLink === 'string' && raw.paperLink.trim()
        ? raw.paperLink.trim()
        : doi
          ? `https://doi.org/${doi}`
          : '',
    journal: typeof raw.journal === 'string' && raw.journal.trim() ? raw.journal.trim() : undefined,
    oaUrl: typeof raw.oaUrl === 'string' && raw.oaUrl.trim() ? raw.oaUrl.trim() : undefined,
    citedBy: typeof raw.citedBy === 'number' && Number.isFinite(raw.citedBy) ? raw.citedBy : undefined,
    topic: typeof raw.topic === 'string' && raw.topic.trim() ? raw.topic.trim() : undefined,
    tags: normalizeStringList(raw.tags),
    userNote: typeof raw.userNote === 'string' ? raw.userNote : undefined,
    sourceQuery:
      typeof raw.sourceQuery === 'string' && raw.sourceQuery.trim()
        ? raw.sourceQuery.trim()
        : undefined,
    savedAt:
      typeof raw.savedAt === 'number' && Number.isFinite(raw.savedAt) ? raw.savedAt : Date.now(),
    embedding: Array.isArray(raw.embedding)
      ? raw.embedding.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      : undefined,
    saved: raw.saved === true ? true : undefined,
    savedFrom:
      raw.savedFrom && typeof raw.savedFrom === 'object'
        ? {
            conversationId:
              typeof raw.savedFrom.conversationId === 'string' ? raw.savedFrom.conversationId : undefined,
            claimText: typeof raw.savedFrom.claimText === 'string' ? raw.savedFrom.claimText : undefined,
            question: typeof raw.savedFrom.question === 'string' ? raw.savedFrom.question : undefined,
          }
        : undefined,
    status:
      typeof raw.status === 'string' && VALID_READING_STATUS.has(raw.status)
        ? raw.status
        : raw.saved === true
          ? 'to_read'
          : undefined,
    relevance:
      typeof raw.relevance === 'number' && Number.isFinite(raw.relevance) ? raw.relevance : undefined,
    flagged: raw.flagged === true ? true : undefined,
  };
}

function sortPapersNewestFirst(papers: RagPaper[]): RagPaper[] {
  return [...papers].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

function readFallbackPapers(): RagPaper[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(RAG_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sortPapersNewestFirst(parsed.map((item) => normalizeRagPaper(item)));
  } catch {
    return [];
  }
}

function writeFallbackPapers(papers: RagPaper[]): RagPaper[] {
  const sorted = sortPapersNewestFirst(papers);
  memoryPapersCache = sorted;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(RAG_FALLBACK_KEY, JSON.stringify(sorted));
    }
  } catch {
    // Ignore storage quota errors
  }
  return sorted;
}

function openRagDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(RAG_DB_NAME, RAG_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(RAG_STORE_NAME)) {
          db.createObjectStore(RAG_STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function runIdbGetAll(db: IDBDatabase): Promise<RagPaper[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RAG_STORE_NAME, 'readonly');
    const store = tx.objectStore(RAG_STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      const items = Array.isArray(req.result) ? req.result : [];
      resolve(sortPapersNewestFirst(items.map((item) => normalizeRagPaper(item))));
    };
    req.onerror = () => reject(req.error || new Error('Failed to read papers from IndexedDB'));
  });
}

function mergePaperPreservingUserMetadata(incoming: RagPaper, existing?: RagPaper): RagPaper {
  if (!existing) return incoming;
  return {
    ...existing,
    ...incoming,
    tags: normalizeStringList([...(existing.tags || []), ...(incoming.tags || [])]),
    userNote: incoming.userNote !== undefined ? incoming.userNote : existing.userNote,
    embedding: incoming.embedding !== undefined ? incoming.embedding : existing.embedding,
    // An automatic (memory-only) save must never remove a paper from the reading list.
    saved: incoming.saved || existing.saved,
    savedFrom: incoming.savedFrom || existing.savedFrom,
    status: incoming.saved ? incoming.status || existing.status : existing.status || incoming.status,
    savedAt: existing.saved && !incoming.saved ? existing.savedAt : incoming.savedAt,
    relevance: incoming.relevance ?? existing.relevance,
    flagged: incoming.flagged ?? existing.flagged,
  };
}

export async function getAllRagPapers(): Promise<RagPaper[]> {
  const db = await openRagDb();
  if (!db) {
    const fallback = readFallbackPapers();
    memoryPapersCache = fallback;
    return fallback;
  }

  try {
    const papers = await runIdbGetAll(db);
    memoryPapersCache = papers;
    return papers;
  } catch {
    const fallback = readFallbackPapers();
    memoryPapersCache = fallback;
    return fallback;
  } finally {
    db.close();
  }
}

export async function saveRagPaper(paper: RagPaper): Promise<RagPaper[]> {
  return saveRagPapersBulk([paper]);
}

export async function saveRagPapersBulk(papers: RagPaper[]): Promise<RagPaper[]> {
  if (papers.length === 0) {
    return getAllRagPapers();
  }

  const normalizedIncoming = papers.map((p) => normalizeRagPaper(p));
  const db = await openRagDb();

  if (!db) {
    const current = readFallbackPapers();
    const map = new Map<string, RagPaper>(current.map((p) => [p.id, p]));
    for (const item of normalizedIncoming) {
      map.set(item.id, mergePaperPreservingUserMetadata(item, map.get(item.id)));
    }
    return writeFallbackPapers(Array.from(map.values()));
  }

  try {
    const existingList = await runIdbGetAll(db);
    const existingMap = new Map<string, RagPaper>(existingList.map((p) => [p.id, p]));

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RAG_STORE_NAME, 'readwrite');
      const store = tx.objectStore(RAG_STORE_NAME);
      for (const item of normalizedIncoming) {
        const merged = mergePaperPreservingUserMetadata(item, existingMap.get(item.id));
        existingMap.set(merged.id, merged);
        store.put(merged);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to save papers to IndexedDB'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });

    const sorted = sortPapersNewestFirst(Array.from(existingMap.values()));
    memoryPapersCache = sorted;
    return sorted;
  } catch {
    const current = readFallbackPapers();
    const map = new Map<string, RagPaper>(current.map((p) => [p.id, p]));
    for (const item of normalizedIncoming) {
      map.set(item.id, mergePaperPreservingUserMetadata(item, map.get(item.id)));
    }
    return writeFallbackPapers(Array.from(map.values()));
  } finally {
    db.close();
  }
}

export async function updateRagPaper(
  id: string,
  patch: Partial<Pick<RagPaper, 'userNote' | 'tags' | 'embedding' | 'saved' | 'status' | 'flagged' | 'savedFrom'>>
): Promise<RagPaper[]> {
  const db = await openRagDb();

  if (!db) {
    const current = readFallbackPapers();
    const updated = current.map((p) =>
      p.id === id
        ? normalizeRagPaper({
            ...p,
            ...patch,
            tags: patch.tags !== undefined ? normalizeStringList(patch.tags) : p.tags,
          })
        : p
    );
    return writeFallbackPapers(updated);
  }

  try {
    const current = await runIdbGetAll(db);
    const target = current.find((p) => p.id === id);
    if (!target) {
      memoryPapersCache = current;
      return current;
    }

    const updatedPaper = normalizeRagPaper({
      ...target,
      ...patch,
      tags: patch.tags !== undefined ? normalizeStringList(patch.tags) : target.tags,
    });

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RAG_STORE_NAME, 'readwrite');
      tx.objectStore(RAG_STORE_NAME).put(updatedPaper);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to update paper in IndexedDB'));
    });

    const sorted = sortPapersNewestFirst(
      current.map((p) => (p.id === id ? updatedPaper : p))
    );
    memoryPapersCache = sorted;
    return sorted;
  } catch {
    const current = readFallbackPapers();
    const updated = current.map((p) =>
      p.id === id
        ? normalizeRagPaper({
            ...p,
            ...patch,
            tags: patch.tags !== undefined ? normalizeStringList(patch.tags) : p.tags,
          })
        : p
    );
    return writeFallbackPapers(updated);
  } finally {
    db.close();
  }
}

export async function deleteRagPaper(id: string): Promise<RagPaper[]> {
  const db = await openRagDb();

  if (!db) {
    const current = readFallbackPapers().filter((p) => p.id !== id);
    return writeFallbackPapers(current);
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RAG_STORE_NAME, 'readwrite');
      tx.objectStore(RAG_STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to delete paper from IndexedDB'));
    });

    const remaining = await runIdbGetAll(db);
    memoryPapersCache = remaining;
    return remaining;
  } catch {
    const current = readFallbackPapers().filter((p) => p.id !== id);
    return writeFallbackPapers(current);
  } finally {
    db.close();
  }
}

export async function clearRagPapers(): Promise<void> {
  memoryPapersCache = [];
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(RAG_FALLBACK_KEY);
    }
  } catch {
    // Ignore storage errors
  }

  const db = await openRagDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RAG_STORE_NAME, 'readwrite');
      tx.objectStore(RAG_STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear IndexedDB papers'));
    });
  } catch {
    // Ignore IDB clear failure
  } finally {
    db.close();
  }
}

export function exportRagWorkspace(conversations?: Conversation[]): string {
  const papers = memoryPapersCache ?? readFallbackPapers();
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    guestSessionId: getOrCreateGuestSessionId(),
    preferences: loadUserPreferences(),
    papers,
    ...(Array.isArray(conversations) ? { conversations } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseRagWorkspaceImport(jsonText: string): {
  papers: RagPaper[];
  preferences?: UserPreferences;
} {
  const parsed: unknown = JSON.parse(jsonText);

  if (Array.isArray(parsed)) {
    const papers = parsed
      .filter((item): item is Partial<RagPaper> => Boolean(item && typeof item === 'object'))
      .map((item) => normalizeRagPaper(item));
    return { papers };
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid RAG workspace backup format.');
  }

  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.papers)) {
    throw new Error('Backup file must contain a "papers" array.');
  }

  const papers = obj.papers
    .filter((item): item is Partial<RagPaper> => Boolean(item && typeof item === 'object'))
    .map((item) => normalizeRagPaper(item));

  const preferences =
    obj.preferences && typeof obj.preferences === 'object'
      ? normalizeUserPreferences(obj.preferences)
      : undefined;

  return { papers, preferences };
}
