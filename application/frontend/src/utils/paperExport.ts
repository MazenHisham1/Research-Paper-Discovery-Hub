/**
 * Paper builder exports (feature 2): Markdown, PDF (print), Word (.doc HTML) and
 * LaTeX + BibTeX for Overleaf.
 *
 * The editor keeps every section as Markdown with [P1]-style citation keys.
 * References are never written by the model: they always come from
 * brief.references (built from paper metadata) and are appended on export.
 */
import { createElement } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { BriefReference, BriefSection, ClaimLabel, PaperType, RagPaper, ResearchBrief } from '../types';
import { escapeLatex, inTextCitation, shortAuthorTextFromSurnames } from './citations';

/* ------------------------------------------------------------------ */
/* Types                                                                */
/* ------------------------------------------------------------------ */

export interface PaperDocSection {
  id: string;
  heading: string;
  /** Section body as Markdown, with [P1] citation keys. */
  markdown: string;
}

export interface PaperDocument {
  title: string;
  language: 'en' | 'ar';
  paperType?: PaperType;
  sections: PaperDocSection[];
  references: BriefReference[];
}

export interface VerificationItem {
  label: ClaimLabel;
  keys: string[];
  excerpt: string;
  checked: boolean;
}

export interface MarkdownOptions {
  /** Papers used to render [Pn] as (Author, Year). Falls back to parsing the APA string. */
  papers?: RagPaper[];
  /** 'author_year' (default) turns [P1] into (Smith et al., 2021); 'keys' leaves [P1]. */
  citationStyle?: 'author_year' | 'keys';
  /** Append the References list (default true). */
  includeReferences?: boolean;
  /** Verification checklist rows; appended as an appendix when includeVerification is true. */
  verification?: VerificationItem[];
  includeVerification?: boolean;
}

/* ------------------------------------------------------------------ */
/* Labels                                                               */
/* ------------------------------------------------------------------ */

export const LABEL_META: Record<
  ClaimLabel,
  { en: string; ar: string; color: string; descEn: string; descAr: string }
> = {
  source_supported: {
    en: 'Source-supported',
    ar: 'مدعوم بالمصدر',
    color: 'green',
    descEn: 'Stated in the cited abstract',
    descAr: 'مذكور في مستخلص المصدر',
  },
  ai_interpretation: {
    en: 'AI interpretation',
    ar: 'تفسير الذكاء الاصطناعي',
    color: 'gold',
    descEn: 'AI summary or reading of the sources',
    descAr: 'تلخيص أو قراءة من الذكاء الاصطناعي للمصادر',
  },
  ai_recommendation: {
    en: 'AI recommendation',
    ar: 'توصية الذكاء الاصطناعي',
    color: 'blue',
    descEn: 'Suggestion, not a finding',
    descAr: 'اقتراح وليس نتيجة',
  },
  unverified_hypothesis: {
    en: 'Unverified hypothesis',
    ar: 'فرضية غير مؤكدة',
    color: 'red',
    descEn: 'Not established by the papers',
    descAr: 'غير مثبتة في الأوراق',
  },
  related_paper: {
    en: 'Related paper',
    ar: 'ورقة ذات صلة',
    color: 'default',
    descEn: 'Related, not direct evidence',
    descAr: 'ذات صلة وليست دليلًا مباشرًا',
  },
};

export const LEGEND_LABELS: ClaimLabel[] = [
  'source_supported',
  'ai_interpretation',
  'ai_recommendation',
  'unverified_hypothesis',
];

export function labelText(label: ClaimLabel, lang: 'en' | 'ar'): string {
  const meta = LABEL_META[label] ?? LABEL_META.ai_interpretation;
  return lang === 'ar' ? meta.ar : meta.en;
}

/* ------------------------------------------------------------------ */
/* Brief -> Markdown                                                    */
/* ------------------------------------------------------------------ */

const CITE_RE = /\[(P\d+(?:\s*[,;]\s*P\d+)*)\](?!\()/gi;

function escapeTableCell(value: string): string {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

export function tableToMarkdown(table: { columns: string[]; rows: string[][] }): string {
  const cols = table.columns.length ? table.columns : (table.rows[0] ?? []).map(() => ' ');
  if (!cols.length) return '';
  const header = `| ${cols.map(escapeTableCell).join(' | ')} |`;
  const sep = `| ${cols.map(() => '---').join(' | ')} |`;
  const rows = table.rows.map((r) => {
    const cells = cols.map((_, i) => escapeTableCell(r[i] ?? ''));
    return `| ${cells.join(' | ')} |`;
  });
  return [header, sep, ...rows].join('\n');
}

/** Markdown body of one brief section (paragraphs, then table). */
export function sectionToMarkdown(section: BriefSection): string {
  const parts = section.paragraphs.map((p) => p.text.trim()).filter(Boolean);
  if (section.table && (section.table.columns.length || section.table.rows.length)) {
    parts.push(tableToMarkdown(section.table));
  }
  return parts.join('\n\n');
}

export function briefToDocument(brief: ResearchBrief): PaperDocument {
  return {
    title: brief.title,
    language: brief.language,
    paperType: brief.paperType,
    sections: brief.sections.map((s) => ({ id: s.id, heading: s.heading, markdown: sectionToMarkdown(s) })),
    references: brief.references,
  };
}

function isBrief(value: PaperDocument | ResearchBrief): value is ResearchBrief {
  return value.sections.length > 0 && value.sections.every((s) => 'paragraphs' in s);
}

export function toDocument(value: PaperDocument | ResearchBrief): PaperDocument {
  return isBrief(value) ? briefToDocument(value) : (value as PaperDocument);
}

/** In-text citation for a reference, from the paper when known, else parsed from APA. */
function citationForReference(ref: BriefReference, papersById: Map<string, RagPaper>, lang: 'en' | 'ar'): string {
  const paper = papersById.get(ref.paperId);
  if (paper) return inTextCitation(paper, lang);
  const apa = ref.apa || '';
  const yearMatch = apa.match(/\((\d{4}[a-z]?|n\.d\.)\)/);
  const year = yearMatch ? yearMatch[1] : 'n.d.';
  const authorPart = yearMatch && yearMatch.index !== undefined ? apa.slice(0, yearMatch.index) : '';
  const surnames = authorPart
    .replace(/&/g, ',')
    .replace(/\.\.\./g, ',')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t && !/^(\p{Lu}\.\s*)+$/u.test(t));
  if (!surnames.length) {
    const title = apa.split('.')[0]?.trim() || ref.key;
    return `${title.length > 40 ? `${title.slice(0, 37)}...` : title}${lang === 'ar' ? '، ' : ', '}${year}`;
  }
  const displayYear = year === 'n.d.' && lang === 'ar' ? 'بدون تاريخ' : year;
  return `${shortAuthorTextFromSurnames(surnames, lang)}${lang === 'ar' ? '، ' : ', '}${displayYear}`;
}

/** Replace [P1] / [P1, P2] markers with (Author, Year; Author, Year). Unknown keys are kept. */
export function convertCitations(
  text: string,
  references: BriefReference[],
  lang: 'en' | 'ar',
  papers?: RagPaper[]
): string {
  const byKey = new Map(references.map((r) => [r.key.toUpperCase(), r]));
  const papersById = new Map((papers ?? []).map((p) => [p.id, p]));
  return text.replace(CITE_RE, (match, inner: string) => {
    const keys = inner.split(/\s*[,;]\s*/).map((k) => k.toUpperCase());
    const cites = keys
      .map((k) => byKey.get(k))
      .filter((r): r is BriefReference => Boolean(r))
      .map((r) => citationForReference(r, papersById, lang));
    if (!cites.length) return match;
    return `(${cites.join(lang === 'ar' ? '؛ ' : '; ')})`;
  });
}

export function referencesHeading(lang: 'en' | 'ar'): string {
  return lang === 'ar' ? 'المراجع' : 'References';
}

export function verificationHeading(lang: 'en' | 'ar'): string {
  return lang === 'ar' ? 'ملحق: قائمة التحقق من المصادر' : 'Appendix: Source verification checklist';
}

function verificationMarkdown(items: VerificationItem[], lang: 'en' | 'ar'): string {
  const unchecked = items.filter((i) => !i.checked).length;
  const summary =
    lang === 'ar'
      ? `${unchecked} من ${items.length} ادعاءات لم يتم التحقق منها بعد.`
      : `${unchecked} of ${items.length} claims still unchecked.`;
  const lines = items.map((i) => {
    const mark = i.checked ? '☑' : '☐';
    const keys = i.keys.length ? ` [${i.keys.join(', ')}]` : '';
    const excerpt = i.excerpt.replace(/\s+/g, ' ').trim();
    return `- ${mark} **${labelText(i.label, lang)}**${keys}: ${excerpt}`;
  });
  return [`## ${verificationHeading(lang)}`, summary, lines.join('\n')].join('\n\n');
}

/** Full document as Markdown (title, sections, references, optional appendix). */
export function documentToMarkdown(doc: PaperDocument, opts: MarkdownOptions = {}): string {
  const lang = doc.language === 'ar' ? 'ar' : 'en';
  const style = opts.citationStyle ?? 'author_year';
  const conv = (s: string) => (style === 'keys' ? s : convertCitations(s, doc.references, lang, opts.papers));
  const parts: string[] = [];
  if (doc.title.trim()) parts.push(`# ${doc.title.trim()}`);
  for (const section of doc.sections) {
    const heading = section.heading.trim();
    const body = section.markdown.trim();
    if (!heading && !body) continue;
    if (heading) parts.push(`## ${heading}`);
    if (body) parts.push(conv(body));
  }
  if (opts.includeReferences !== false && doc.references.length) {
    parts.push(`## ${referencesHeading(lang)}`);
    parts.push(doc.references.map((r) => `- ${r.apa}`).join('\n'));
  }
  if (opts.includeVerification && opts.verification && opts.verification.length) {
    parts.push(verificationMarkdown(opts.verification, lang));
  }
  return parts.join('\n\n') + '\n';
}

export function briefToMarkdown(brief: ResearchBrief, opts: MarkdownOptions = {}): string {
  return documentToMarkdown(briefToDocument(brief), opts);
}

/* ------------------------------------------------------------------ */
/* Downloads                                                            */
/* ------------------------------------------------------------------ */

export function safeFilename(name: string, fallback = 'paper'): string {
  const base = String(name || '')
    .split('')
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return base || fallback;
}

/** Trigger a browser download of a text file. CSV gets a UTF-8 BOM so Excel reads Arabic. */
export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const needsBom = /^(text\/csv|application\/msword)/i.test(mime);
  const blob = new Blob([needsBom ? `﻿${text}` : text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function exportMarkdown(value: PaperDocument | ResearchBrief, opts: MarkdownOptions = {}): string {
  const doc = toDocument(value);
  const md = documentToMarkdown(doc, opts);
  downloadText(`${safeFilename(doc.title)}.md`, md, 'text/markdown');
  return md;
}

/* ------------------------------------------------------------------ */
/* Markdown -> HTML (PDF / Word)                                        */
/* ------------------------------------------------------------------ */

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Render Markdown (GFM) to static HTML using the same renderer as the preview. */
export async function markdownToHtml(md: string): Promise<string> {
  // Loaded on demand so react-dom/server stays out of the main bundle.
  const { renderToStaticMarkup } = await import('react-dom/server');
  return renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, md));
}

const FONT_STACK = "'IBM Plex Sans Arabic', 'Inter', sans-serif";

function documentCss(rtl: boolean): string {
  const align = rtl ? 'right' : 'left';
  return `
  @page { size: A4; margin: 2cm; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: ${FONT_STACK};
    font-size: 11.5pt;
    line-height: ${rtl ? 1.85 : 1.6};
    color: #1A2820;
    direction: ${rtl ? 'rtl' : 'ltr'};
    text-align: ${align};
    background: #FFFFFF;
  }
  .doc { max-width: 18cm; margin: 0 auto; padding: 1cm 0; }
  h1 { font-size: 20pt; margin: 0 0 12pt; color: #22342A; }
  h2 { font-size: 14pt; margin: 18pt 0 6pt; color: #3C5245; page-break-after: avoid; }
  h3, h4 { font-size: 12pt; margin: 12pt 0 4pt; color: #3C5245; page-break-after: avoid; }
  p { margin: 0 0 8pt; text-align: justify; }
  ul, ol { margin: 0 0 8pt; ${rtl ? 'padding-right: 18pt; padding-left: 0;' : 'padding-left: 18pt;'} }
  li { margin-bottom: 3pt; }
  table { border-collapse: collapse; width: 100%; margin: 8pt 0 12pt; font-size: 9.5pt; page-break-inside: auto; }
  tr { page-break-inside: avoid; }
  th, td { border: 1px solid #A8C4B1; padding: 4pt 6pt; vertical-align: top; text-align: ${align}; }
  th { background: #E4EDE6; font-weight: 600; }
  a { color: #1D4ED8; text-decoration: none; word-break: break-all; }
  code { font-family: Consolas, 'Courier New', monospace; font-size: 9.5pt; }
  blockquote { margin: 8pt 0; padding: 4pt 10pt; ${rtl ? 'border-right' : 'border-left'}: 3px solid #7E9F8B; color: #526D5C; }
  @media print { .doc { padding: 0; } a { color: #1A2820; } }
  `;
}

function rtlFor(doc: PaperDocument): boolean {
  return doc.language === 'ar';
}

/**
 * Open a print window with the paper and call print(). The window is opened
 * synchronously (call this directly from a click handler) to avoid popup blockers.
 * Resolves false when the popup was blocked.
 */
export async function exportPdf(value: PaperDocument | ResearchBrief, opts: MarkdownOptions = {}): Promise<boolean> {
  const win = window.open('', '_blank');
  if (!win) return false;
  const doc = toDocument(value);
  const rtl = rtlFor(doc);
  const body = await markdownToHtml(documentToMarkdown(doc, opts));
  const html = `<!DOCTYPE html>
<html lang="${doc.language}" dir="${rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(doc.title || 'Paper')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&family=Inter:wght@400;600;700&display=swap" rel="stylesheet">
<style>${documentCss(rtl)}</style>
</head>
<body dir="${rtl ? 'rtl' : 'ltr'}"><main class="doc">${body}</main></body>
</html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
  let printed = false;
  const doPrint = () => {
    if (printed || win.closed) return;
    printed = true;
    win.focus();
    win.print();
  };
  try {
    const fonts = win.document.fonts;
    if (fonts && fonts.ready) {
      void fonts.ready.then(() => window.setTimeout(doPrint, 150));
    }
  } catch {
    // ignore
  }
  // Fallback when fonts never load (offline).
  window.setTimeout(doPrint, 1500);
  return true;
}

/** Word-compatible HTML saved as .doc (opens in Word, LibreOffice, Google Docs). */
export async function exportWord(value: PaperDocument | ResearchBrief, opts: MarkdownOptions = {}): Promise<string> {
  const doc = toDocument(value);
  const rtl = rtlFor(doc);
  const body = await markdownToHtml(documentToMarkdown(doc, opts));
  const dir = rtl ? 'rtl' : 'ltr';
  const wordRtl = rtl
    ? `p, h1, h2, h3, h4, li, td, th { direction: rtl; unicode-bidi: embed; text-align: right; }`
    : '';
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40" lang="${doc.language}" dir="${dir}">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<meta name="ProgId" content="Word.Document">
<title>${escapeHtml(doc.title || 'Paper')}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom><w:DoNotOptimizeForBrowser/></w:WordDocument></xml><![endif]-->
<style>
@page WordSection1 { size: 21cm 29.7cm; margin: 2cm; }
div.WordSection1 { page: WordSection1; }
${documentCss(rtl)}
${wordRtl}
</style>
</head>
<body dir="${dir}" lang="${doc.language}"><div class="WordSection1" dir="${dir}">${body}</div></body>
</html>`;
  downloadText(`${safeFilename(doc.title)}.doc`, html, 'application/msword');
  return html;
}

/* ------------------------------------------------------------------ */
/* LaTeX + BibTeX                                                       */
/* ------------------------------------------------------------------ */

function latexUrl(url: string): string {
  return url.replace(/[{}\\\s]/g, '').replace(/([%#])/g, '\\$1');
}

/** Inline Markdown -> LaTeX: [P1] -> \cite{P1}, **bold**, *italic*, `code`, links. */
function inlineToLatex(text: string, validKeys: Set<string>): string {
  const re =
    /\[(P\d+(?:\s*[,;]\s*P\d+)*)\](?!\()|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+?)\*\*|__([^_]+?)__|\*([^*\s][^*]*?)\*|`([^`]+)`|(https?:\/\/[^\s)<>]+)/gi;
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    out += escapeLatex(text.slice(last, idx));
    last = idx + m[0].length;
    if (m[1]) {
      const keys = m[1]
        .split(/\s*[,;]\s*/)
        .map((k) => k.toUpperCase())
        .filter((k) => validKeys.has(k));
      out += keys.length ? `\\cite{${keys.join(',')}}` : escapeLatex(m[0]);
    } else if (m[2] && m[3]) {
      out += `\\href{${latexUrl(m[3])}}{${inlineToLatex(m[2], validKeys)}}`;
    } else if (m[4] || m[5]) {
      out += `\\textbf{${inlineToLatex(m[4] || m[5], validKeys)}}`;
    } else if (m[6]) {
      out += `\\emph{${inlineToLatex(m[6], validKeys)}}`;
    } else if (m[7]) {
      out += `\\texttt{${escapeLatex(m[7])}}`;
    } else if (m[8]) {
      out += `\\url{${latexUrl(m[8])}}`;
    }
  }
  out += escapeLatex(text.slice(last));
  return out;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, '|').trim());
}

const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** Block-level Markdown -> LaTeX (paragraphs, headings, lists, tables, quotes, code). */
export function markdownToLatex(md: string, validKeys: Set<string>): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) {
      out.push(inlineToLatex(para.join(' '), validKeys));
      out.push('');
      para = [];
    }
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      i += 1;
      continue;
    }
    if (trimmed.startsWith('```')) {
      flush();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push('\\begin{verbatim}', ...code.map((c) => c.replace(/\\end\{verbatim\}/g, '')), '\\end{verbatim}', '');
      continue;
    }
    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flush();
      const cmd = heading[1].length <= 3 ? 'subsection' : 'subsubsection';
      out.push(`\\${cmd}{${inlineToLatex(heading[2].replace(/\s+#+\s*$/, ''), validKeys)}}`, '');
      i += 1;
      continue;
    }
    if (trimmed.startsWith('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      flush();
      const header = splitTableRow(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const n = Math.max(1, header.length);
      const cell = (c: string) => inlineToLatex(c, validKeys);
      out.push(
        '\\begin{table}[htbp]',
        '\\centering',
        '\\small',
        `\\begin{tabularx}{\\linewidth}{|${Array(n).fill('X').join('|')}|}`,
        '\\hline',
        `${header.map((h) => `\\textbf{${cell(h)}}`).join(' & ')} \\\\`,
        '\\hline',
        ...rows.map((r) => `${Array.from({ length: n }, (_, k) => cell(r[k] ?? '')).join(' & ')} \\\\ \\hline`),
        '\\end{tabularx}',
        '\\end{table}',
        ''
      );
      continue;
    }
    const bullet = /^\s*[-*+]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      flush();
      const isNum = numbered.test(line);
      const env = isNum ? 'enumerate' : 'itemize';
      const itemRe = isNum ? numbered : bullet;
      out.push(`\\begin{${env}}`);
      while (i < lines.length && itemRe.test(lines[i])) {
        let item = lines[i].replace(itemRe, '');
        i += 1;
        // continuation lines (indented, not a new item)
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !bullet.test(lines[i]) && !numbered.test(lines[i])) {
          item += ` ${lines[i].trim()}`;
          i += 1;
        }
        const task = item.match(/^\[([ xX])\]\s+(.*)$/);
        out.push(
          task
            ? `  \\item[${task[1].trim() ? '$\\boxtimes$' : '$\\square$'}] ${inlineToLatex(task[2], validKeys)}`
            : `  \\item ${inlineToLatex(item, validKeys)}`
        );
      }
      out.push(`\\end{${env}}`, '');
      continue;
    }
    if (trimmed.startsWith('>')) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quote.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      out.push('\\begin{quote}', inlineToLatex(quote.join(' '), validKeys), '\\end{quote}', '');
      continue;
    }
    para.push(trimmed);
    i += 1;
  }
  flush();
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Build a .tex (with \cite{Pn}) and .bib (from references) for Overleaf. */
export function documentToLatex(
  value: PaperDocument | ResearchBrief,
  opts: Pick<MarkdownOptions, 'verification' | 'includeVerification'> = {}
): { tex: string; bib: string } {
  const doc = toDocument(value);
  const rtl = rtlFor(doc);
  const validKeys = new Set(doc.references.map((r) => r.key.toUpperCase()));
  const preamble = rtl
    ? [
        '% Arabic document: compile with XeLaTeX (Overleaf: Menu > Compiler > XeLaTeX) and BibTeX.',
        '\\documentclass[11pt,a4paper]{article}',
        '\\usepackage{fontspec}',
        '\\usepackage{polyglossia}',
        '\\setmainlanguage{arabic}',
        '\\setotherlanguage{english}',
        '\\newfontfamily\\arabicfont[Script=Arabic]{Amiri}',
        '\\usepackage{tabularx}',
        '\\usepackage{amssymb}',
        '\\usepackage[hidelinks]{hyperref}',
      ]
    : [
        '% Compile with pdfLaTeX (Overleaf default) and BibTeX.',
        '\\documentclass[11pt,a4paper]{article}',
        '\\usepackage[utf8]{inputenc}',
        '\\usepackage[T1]{fontenc}',
        '\\usepackage[margin=2.5cm]{geometry}',
        '\\usepackage{tabularx}',
        '\\usepackage{amssymb}',
        '\\usepackage[hidelinks]{hyperref}',
      ];
  const body: string[] = [];
  for (const section of doc.sections) {
    const heading = section.heading.trim();
    const md = section.markdown.trim();
    if (!heading && !md) continue;
    if (heading) body.push(`\\section{${inlineToLatex(heading, validKeys)}}`, '');
    if (md) body.push(markdownToLatex(md, validKeys), '');
  }
  if (opts.includeVerification && opts.verification && opts.verification.length) {
    const lang = doc.language;
    body.push(`\\section*{${escapeLatex(verificationHeading(lang))}}`, '\\begin{itemize}');
    for (const item of opts.verification) {
      const keys = item.keys.filter((k) => validKeys.has(k.toUpperCase()));
      body.push(
        `  \\item[${item.checked ? '$\\boxtimes$' : '$\\square$'}] \\textbf{${escapeLatex(labelText(item.label, lang))}}${
          keys.length ? ` \\cite{${keys.join(',')}}` : ''
        }: ${escapeLatex(item.excerpt.replace(/\s+/g, ' ').trim())}`
      );
    }
    body.push('\\end{itemize}', '');
  }
  const tex = [
    ...preamble,
    '',
    `\\title{${escapeLatex(doc.title || 'Paper')}}`,
    '\\author{}',
    '\\date{\\today}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
    ...body,
    '% References are generated from paper metadata (references.bib).',
    '\\nocite{*}',
    '\\bibliographystyle{apalike}',
    '\\bibliography{references}',
    '',
    '\\end{document}',
    '',
  ].join('\n');
  const bib = doc.references.map((r) => r.bibtex.trim()).filter(Boolean).join('\n\n') + '\n';
  return { tex, bib };
}

/** Download main.tex and references.bib (upload both to Overleaf). */
export function exportLatex(
  value: PaperDocument | ResearchBrief,
  opts: Pick<MarkdownOptions, 'verification' | 'includeVerification'> = {}
): { tex: string; bib: string } {
  const result = documentToLatex(value, opts);
  downloadText('main.tex', result.tex, 'application/x-tex');
  window.setTimeout(() => downloadText('references.bib', result.bib, 'application/x-bibtex'), 400);
  return result;
}
