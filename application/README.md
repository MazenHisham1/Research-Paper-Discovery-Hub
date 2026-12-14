# ResearchHub Application Codebase 🚀

This directory contains the entire runnable software application for the **Research Paper Discovery Hub**.

## Structure

```text
application/
├── frontend/             # React 19 + TypeScript + Vite + Ant Design X client
├── server/               # Node.js streaming & multi-provider AI backend (server.mjs)
├── ResearchHub/          # ASP.NET Core 10 Web API backend (.NET C#)
├── .env.example          # Environment variables template
└── ResearchHub.slnx      # Solution file for Visual Studio
```

## Running the Application

### 1. Backend Server (Node.js)
```bash
cd server
npm start
# or: node server.mjs
```
Runs at: `http://localhost:5023`

### 2. Frontend Client
```bash
cd frontend
pnpm install
pnpm dev
```
Runs at: `http://localhost:3000`

### 3. Alternative .NET Backend
```bash
cd ResearchHub
dotnet run
```
Runs at: `http://localhost:5023` (Swagger at `/swagger`)

For the full project overview, API key instructions, and academic milestones, see the root [README.md](../../README.md).

## Relevance scoring & calibration

Every paper the server retrieves (OpenAlex and saved RAG papers alike) gets an **absolute** relevance score from 0 to 1, computed in `server/server.mjs` (`scorePapers`). All thresholds and weights live in one object, `SCORING_CONFIG`, at the top of that file.

**Formula**

```
relevance = 0.55 × semantic + 0.30 × termCoverage + 0.15 × titleMatch     (with a Gemini key)
relevance = 0.70 × termCoverage + 0.30 × titleMatch                       (keyword only, no key)
```

- **semantic**: cosine similarity between the embedding of the question and of the paper (title + abstract), mapped to 0..1 with `clamp((cos − 0.45) / (0.85 − 0.45))`.
- **termCoverage**: share of the question's important terms (request words and stopwords removed; Arabic concepts mapped to English through the academic dictionary) found in the title, abstract, topic or saved-paper tags.
- **titleMatch**: share of those terms found in the title alone.
- Citations and year are **not** part of the score. Citations only break ties after filtering, so a famous but unrelated paper cannot pass the threshold.
- OpenAlex's own `relevance_score` is only logged (and written by the calibration script). It is relative to each result set, so it is never used in the score.

**Thresholds**

| Name | Default | Meaning |
|---|---|---|
| `T_KEEP` | 0.40 | Papers below this are dropped before the model sees them. If papers were found but none reaches it, the assistant answers "I am not sure" and lists up to 3 closest titles as "Possibly related, not verified". |
| `T_STRONG` | 0.60 | Strong evidence. "High" confidence needs at least 2 strong papers and a top-3 mean ≥ 0.60. |
| `T_SUPPORT` | 0.35 | A claim keeps the `source_supported` label only if its best abstract sentence reaches this support score; otherwise it becomes `ai_interpretation`. |

**Calibrating the thresholds**

1. Collect 20–30 questions (the W6-7 test set plus the demo questions) in a text file, one per line.
2. From `application/server`, run:
   ```bash
   node scripts/calibrate.mjs --file questions.txt --out calibration.csv --top 10 --api-key <GEMINI_KEY>
   ```
   Without `--file` it uses ~20 built-in questions; without a key the scores are keyword-only, like the server without a key.
3. Two team members fill the empty `label_relevant` column with `1` (relevant) or `0` (not relevant). Resolve disagreements together.
4. **T_KEEP**: for each candidate threshold t (0.20, 0.25, …, 0.80), treat `relevance ≥ t` as "kept" and compute precision, recall and F1 against the labels. Pick the t with the **best F1**.
5. **T_STRONG**: pick the **lowest** t whose precision (share of papers with `relevance ≥ t` labelled relevant) is **≥ 0.85**.
6. If many `semantic` values sit at exactly 0 or 1 (clamped), widen `COSINE_NORMALIZATION.lo/hi`; if they all sit in a narrow middle band, narrow it. Re-run step 2 before choosing the thresholds.
7. Update `SCORING_CONFIG`, then record the final table (threshold, precision, recall, F1) and the chosen values here, so the numbers can be defended in the project review.
