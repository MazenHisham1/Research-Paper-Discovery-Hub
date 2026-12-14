#!/usr/bin/env node
// Relevance calibration helper (feature 9).
//
// Runs each question through the real retrieval (searchOpenAlex) and the real scoring
// (scorePapers), and writes one CSV row per (question, paper) for the top N papers.
// Two people then fill the empty `label_relevant` column with 1 (relevant) or 0 (not
// relevant), and the labelled file is used to choose T_KEEP and T_STRONG
// (see application/README.md, "Relevance scoring & calibration").
//
// Usage (from application/server):
//   node scripts/calibrate.mjs                          # built-in questions, CSV to stdout
//   node scripts/calibrate.mjs --file questions.txt     # one question per line (# = comment)
//   node scripts/calibrate.mjs --out calibration.csv --top 10 --api-key AIza...
//
// Without a Gemini key (--api-key or GEMINI_API_KEY / Gemini__ApiKey in .env) the scores
// are keyword-only, exactly like the server without a key. Needs network access to OpenAlex.

import fs from 'node:fs';
import path from 'node:path';

// The server logs progress with console.log; send it to stderr so stdout stays pure CSV.
console.log = (...args) => console.error(...args);
const { searchOpenAlex, scorePapers, SCORING_CONFIG } = await import('../server.mjs');

const DEFAULT_QUESTIONS = [
  'CNN models for plant disease detection from leaf images',
  'Does social media use increase depression in teens?',
  'history of medieval pottery glazes',
  'artificial bee colony algorithm for decision making',
  'federated learning for privacy-preserving healthcare data',
  'detecting hallucinations in large language models',
  'vision transformers versus CNNs for image classification',
  'reinforcement learning for robot manipulation',
  'IoT sensors for smart irrigation in agriculture',
  'blockchain for supply chain traceability',
  'deep learning for diabetic retinopathy screening',
  'machine learning for credit card fraud detection',
  'effect of sleep deprivation on student academic performance',
  'transfer learning with small medical imaging datasets',
  'explainable AI methods for clinical decision support',
  'What should I study next about CNNs in plant disease?',
  'ما هي أحدث الأبحاث عن التعلم العميق في كشف أمراض النباتات',
  'خوارزمية مستعمرة النحل الاصطناعي في اتخاذ القرار',
  'تطبيقات انترنت الاشياء في المدن الذكية',
  'best football team in the world',
];

function parseArgs(argv) {
  const args = { file: null, out: null, top: 10, apiKey: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--file') args.file = next();
    else if (a === '--out') args.out = next();
    else if (a === '--top') args.top = Math.max(1, parseInt(next(), 10) || 10);
    else if (a === '--api-key') args.apiKey = next();
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

function loadQuestions(file) {
  if (!file) return DEFAULT_QUESTIONS;
  return fs
    .readFileSync(path.resolve(file), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function fmt(n) {
  return typeof n === 'number' && Number.isFinite(n) ? n.toFixed(3) : '';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write('Usage: node scripts/calibrate.mjs [--file questions.txt] [--out results.csv] [--top 10] [--api-key KEY]\n');
    return;
  }
  const apiKey =
    args.apiKey ||
    process.env.VITE_GEMINI_API_KEY ||
    process.env.Gemini__ApiKey ||
    process.env.GEMINI_API_KEY ||
    '';
  const questions = loadQuestions(args.file);

  const header = [
    'question',
    'rank',
    'paperId',
    'title',
    'relevance',
    'semantic',
    'termCoverage',
    'titleMatch',
    'openAlexRelevance',
    'label_relevant',
  ];
  const lines = [header.join(',')];

  for (const question of questions) {
    let papers = [];
    try {
      papers = await searchOpenAlex(question, undefined, null);
      const scored = await scorePapers(question, papers, apiKey);
      scored.sort((a, b) => b.relevance - a.relevance);
      scored.slice(0, args.top).forEach((p, idx) => {
        const b = p.relevanceBreakdown || {};
        lines.push(
          [
            question,
            idx + 1,
            p.id,
            p.title,
            fmt(p.relevance),
            fmt(b.semantic),
            fmt(b.termCoverage),
            fmt(b.titleMatch),
            p.openAlexRelevance ?? '',
            '',
          ]
            .map(csvCell)
            .join(',')
        );
      });
      console.error(
        `[calibrate] ${scored.length} papers for "${question}" (method: ${scored[0]?.relevanceBreakdown?.scoreMethod || 'n/a'})`
      );
    } catch (err) {
      console.error(`[calibrate] failed for "${question}": ${err?.message || err}`);
    }
  }

  const csv = `${lines.join('\n')}\n`;
  if (args.out) {
    fs.writeFileSync(path.resolve(args.out), csv, 'utf8');
    console.error(
      `[calibrate] wrote ${lines.length - 1} rows to ${args.out} (T_KEEP=${SCORING_CONFIG.T_KEEP}, T_STRONG=${SCORING_CONFIG.T_STRONG})`
    );
  } else {
    process.stdout.write(csv);
  }
}

await main();
