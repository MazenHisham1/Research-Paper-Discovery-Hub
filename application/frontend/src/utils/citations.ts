/**
 * Citation helpers (features 2 and 7).
 *
 * Every reference is built from the paper's stored metadata only (title, authors,
 * year, journal, DOI, link). Nothing is ever invented: a missing field is left out
 * (or shown as "n.d." for a missing year, as APA requires).
 * Mirrors formatApaReference / formatBibtexEntry in application/server/server.mjs.
 */
import type { RagPaper } from '../types';

export interface AuthorName {
  last: string;
  given: string[];
}

function clean(value: unknown, maxLen = 500): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, maxLen) : '';
}

/** "Ada Lovelace" -> {last: 'Lovelace', given: ['Ada']}; "Lovelace, Ada" works too. */
export function splitAuthorName(name: string): AuthorName {
  const c = clean(name, 120);
  if (!c) return { last: '', given: [] };
  if (c.includes(',')) {
    const idx = c.indexOf(',');
    const last = c.slice(0, idx).trim();
    const rest = c.slice(idx + 1).trim();
    return { last, given: rest.split(/\s+/).filter(Boolean) };
  }
  const parts = c.split(/\s+/);
  if (parts.length === 1) return { last: parts[0], given: [] };
  return { last: parts[parts.length - 1], given: parts.slice(0, -1) };
}

function apaAuthor(name: string): string {
  const { last, given } = splitAuthorName(name);
  if (!last) return '';
  const initials = given
    .map((g) => g.replace(/[.\s]+$/, ''))
    .filter(Boolean)
    .map((g) => `${g.charAt(0).toUpperCase()}.`)
    .join(' ');
  return initials ? `${last}, ${initials}` : last;
}

/** Normalized bare DOI ("10.x/y") or '' when the value is not a DOI. */
export function normalizeDoi(doi?: string): string {
  const value = String(doi || '')
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  return /^10\.\d{4,9}\/\S+$/.test(value) ? value : '';
}

export function doiUrl(doi?: string): string {
  const d = normalizeDoi(doi);
  return d ? `https://doi.org/${d}` : '';
}

function httpLink(link?: string): string {
  const l = clean(link, 500);
  return /^https?:\/\//i.test(l) ? l : '';
}

/** Best link for a paper: DOI URL first, then its paper link. */
export function paperUrl(paper: Pick<RagPaper, 'doi' | 'paperLink'>): string {
  return doiUrl(paper.doi) || httpLink(paper.paperLink);
}

function paperAuthors(paper: RagPaper): string[] {
  return (Array.isArray(paper.authors) ? paper.authors : [])
    .map((a) => clean(String(a ?? ''), 120))
    .filter(Boolean);
}

function paperYear(paper: RagPaper): number | null {
  const y = Number(paper.publicationYear);
  return Number.isFinite(y) && y >= 1000 && y <= 2100 ? Math.trunc(y) : null;
}

/** APA 7 reference string from metadata. */
export function formatApa(paper: RagPaper): string {
  const names = paperAuthors(paper).map(apaAuthor).filter(Boolean);
  let authorPart = '';
  if (names.length === 1) authorPart = names[0];
  else if (names.length === 2) authorPart = `${names[0]}, & ${names[1]}`;
  else if (names.length > 2 && names.length <= 20) {
    authorPart = `${names.slice(0, -1).join(', ')}, & ${names[names.length - 1]}`;
  } else if (names.length > 20) {
    authorPart = `${names.slice(0, 19).join(', ')}, ... ${names[names.length - 1]}`;
  }
  const year = paperYear(paper);
  const yearPart = year ? `(${year})` : '(n.d.)';
  const title = (clean(paper.title, 400) || 'Untitled paper').replace(/[.\s]+$/, '');
  const link = paperUrl(paper);
  const head = authorPart ? `${authorPart} ${yearPart}. ${title}.` : `${title}. ${yearPart}.`;
  const journal = clean(paper.journal, 200).replace(/[.\s]+$/, '');
  return [head, journal ? `${journal}.` : '', link].filter(Boolean).join(' ');
}

/** In-text author part: "Smith", "Smith & Lee", "Smith et al." (Arabic variants for 'ar'). */
export function shortAuthorText(paper: RagPaper, lang: 'en' | 'ar' = 'en'): string {
  const names = paperAuthors(paper)
    .map((a) => splitAuthorName(a).last)
    .filter(Boolean);
  return shortAuthorTextFromSurnames(names, lang);
}

export function shortAuthorTextFromSurnames(names: string[], lang: 'en' | 'ar' = 'en'): string {
  if (names.length === 0) return lang === 'ar' ? 'مؤلفون غير مذكورين' : 'Unknown authors';
  if (names.length === 1) return names[0];
  if (names.length === 2) return lang === 'ar' ? `${names[0]} و${names[1]}` : `${names[0]} & ${names[1]}`;
  return lang === 'ar' ? `${names[0]} وآخرون` : `${names[0]} et al.`;
}

/** "Smith et al., 2021" (no parentheses). */
export function inTextCitation(paper: RagPaper, lang: 'en' | 'ar' = 'en'): string {
  const year = paperYear(paper);
  const sep = lang === 'ar' ? '، ' : ', ';
  return `${shortAuthorText(paper, lang)}${sep}${year ?? (lang === 'ar' ? 'بدون تاريخ' : 'n.d.')}`;
}

/** Escape a string for use inside a LaTeX document body or a BibTeX field. */
export function escapeLatex(value: string): string {
  const map: Record<string, string> = {
    '\\': '\\textbackslash{}',
    '{': '\\{',
    '}': '\\}',
    '&': '\\&',
    '%': '\\%',
    $: '\\$',
    '#': '\\#',
    _: '\\_',
    '~': '\\textasciitilde{}',
    '^': '\\textasciicircum{}',
  };
  return String(value ?? '').replace(/[\\{}&%$#_~^]/g, (ch) => map[ch] ?? ch);
}

/** BibTeX entry for one paper. `key` is the citation key (e.g. "P1"). */
export function formatBibtex(paper: RagPaper, key: string): string {
  const doi = normalizeDoi(paper.doi);
  const url = paperUrl(paper);
  const authors = paperAuthors(paper)
    .map((a) => {
      const { last, given } = splitAuthorName(a);
      return given.length ? `${last}, ${given.join(' ')}` : last;
    })
    .filter(Boolean)
    .map(escapeLatex)
    .join(' and ');
  const year = paperYear(paper);
  const journal = clean(paper.journal, 200);
  const fields: Array<[string, string]> = [['title', `{${escapeLatex(clean(paper.title, 400) || 'Untitled paper')}}`]];
  if (authors) fields.push(['author', authors]);
  if (year) fields.push(['year', String(year)]);
  if (journal) fields.push(['journal', escapeLatex(journal)]);
  if (doi) fields.push(['doi', escapeLatex(doi)]);
  if (url) fields.push(['url', url.replace(/[{}\s]/g, '')]);
  const type = journal ? 'article' : 'misc';
  const safeKey = String(key || 'ref').replace(/[^A-Za-z0-9:_-]/g, '') || 'ref';
  return `@${type}{${safeKey},\n${fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n')}\n}`;
}

function asciiFold(value: string): string {
  return value.normalize('NFKD').replace(/[^A-Za-z0-9]/g, '');
}

/** Readable unique keys for a set of papers, e.g. "smith2021deep", "smith2021deepb". */
export function bibtexKeys(papers: RagPaper[]): string[] {
  const used = new Map<string, number>();
  return papers.map((p, i) => {
    const surname = asciiFold(splitAuthorName(paperAuthors(p)[0] || '').last).toLowerCase();
    const firstWord =
      (clean(p.title, 400).split(/\s+/).map(asciiFold).find((w) => w.length > 3) || '').toLowerCase();
    const year = paperYear(p) ?? '';
    let base = `${surname}${year}${firstWord}`;
    if (!base || !/^[a-z]/.test(base)) base = `paper${i + 1}${base}`;
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    return count === 0 ? base : `${base}${String.fromCharCode(97 + Math.min(count, 25))}`;
  });
}

/** A .bib file for the given papers (keys from bibtexKeys unless provided). */
export function papersToBibtex(papers: RagPaper[], keys?: string[]): string {
  const k = keys && keys.length === papers.length ? keys : bibtexKeys(papers);
  return papers.map((p, i) => formatBibtex(p, k[i])).join('\n\n') + (papers.length ? '\n' : '');
}

function csvCell(value: unknown): string {
  let s = value === undefined || value === null ? '' : String(value);
  // Neutralize spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const STATUS_TEXT: Record<string, string> = {
  to_read: 'To read',
  read: 'Read',
  use_in_paper: 'Use in paper',
};

/** CSV of reading-list papers (RFC 4180, CRLF line endings). */
export function papersToCsv(papers: RagPaper[]): string {
  const header = [
    'Title',
    'Authors',
    'Year',
    'Journal',
    'DOI',
    'Link',
    'Status',
    'Relevance',
    'Saved from (question)',
    'Saved from (claim)',
    'Note',
    'APA',
    'Saved at',
  ];
  const rows = papers.map((p) => [
    p.title,
    paperAuthors(p).join('; '),
    paperYear(p) ?? '',
    p.journal ?? '',
    normalizeDoi(p.doi),
    paperUrl(p),
    p.status ? STATUS_TEXT[p.status] ?? p.status : '',
    typeof p.relevance === 'number' ? p.relevance.toFixed(2) : '',
    p.savedFrom?.question ?? '',
    p.savedFrom?.claimText ?? '',
    p.userNote ?? '',
    formatApa(p),
    p.savedAt ? new Date(p.savedAt).toISOString() : '',
  ]);
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
