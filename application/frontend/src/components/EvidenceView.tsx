import React, { useState, useRef } from 'react';
import { Tag, Typography, Tooltip } from 'antd';
import {
  StarOutlined,
  StarFilled,
  FlagOutlined,
  FlagFilled,
  BookOutlined,
  LinkOutlined,
  InfoCircleOutlined,
  ExportOutlined,
  DownOutlined,
  FileSearchOutlined,
  FilePdfOutlined,
} from '@ant-design/icons';
import type {
  ClaimEvidenceState,
  ClaimLabel,
  ClaimResponse,
  EvidenceResponse,
  ExpertiseLevel,
} from '../types';
import { LABEL_META, LEGEND_LABELS } from '../utils/paperExport';

const { Text } = Typography;

export interface EvidenceViewProps {
  claims: ClaimResponse[];
  language?: 'auto' | 'en' | 'ar';
  /** Unique per message so element ids never repeat across messages. */
  messageId?: string;
  expertiseLevel?: ExpertiseLevel;
  /** Paper ids (as sent by the server) that are on the reading list. */
  isPaperSaved?: (ev: EvidenceResponse) => boolean;
  onSavePaper?: (ev: EvidenceResponse, claim: ClaimResponse) => void;
  flaggedPaperIds?: string[];
  /** Preferred over flaggedPaperIds when ids are normalized by the caller. */
  isPaperFlagged?: (ev: EvidenceResponse) => boolean;
  onFlagPaper?: (ev: EvidenceResponse, claim: ClaimResponse) => void;
  /** Adds stable ids used by the onboarding tour (only on the newest answer). */
  tourAnchors?: boolean;
}

const LABEL_STYLE: Record<ClaimLabel, { bg: string; fg: string; border: string; icon: string }> = {
  // Text colors chosen for >= 4.5:1 contrast on their backgrounds.
  source_supported: { bg: '#E8F5E9', fg: '#1B5E20', border: '#A5D6A7', icon: '✓' },
  ai_interpretation: { bg: '#FFF8E1', fg: '#7A4F01', border: '#FFE082', icon: '≈' },
  ai_recommendation: { bg: '#E3F2FD', fg: '#0D47A1', border: '#90CAF9', icon: '→' },
  unverified_hypothesis: { bg: '#FDECEA', fg: '#8E1C12', border: '#F5B7B1', icon: '?' },
  related_paper: { bg: '#F2F4F5', fg: '#37474F', border: '#CFD8DC', icon: '○' },
};

const STATE_META: Record<ClaimEvidenceState, { en: string; ar: string; fg: string; bg: string; border: string }> = {
  available: { en: 'Available', ar: 'متاح', fg: '#1B5E20', bg: '#F1F8F2', border: '#C8E6C9' },
  incomplete: { en: 'Incomplete', ar: 'ناقص', fg: '#7A4F01', bg: '#FFFBEA', border: '#FFE082' },
  conflicting: { en: 'Conflicting', ar: 'متعارض', fg: '#8E1C12', bg: '#FFF4F2', border: '#F5B7B1' },
  unavailable: { en: 'Unavailable', ar: 'غير متاح', fg: '#37474F', bg: '#F5F5F5', border: '#CFD8DC' },
};

export function getClaimLabel(claim: ClaimResponse): ClaimLabel {
  if (claim.label && claim.label in LABEL_META) return claim.label;
  // Older saved conversations have no label: treat them as source-supported only if they have evidence.
  return claim.evidence && claim.evidence.length > 0 ? 'source_supported' : 'unverified_hypothesis';
}

function getClaimState(claim: ClaimResponse): ClaimEvidenceState {
  if (claim.evidenceState && claim.evidenceState in STATE_META) return claim.evidenceState;
  const ev = claim.evidence || [];
  if (ev.length === 0) return 'unavailable';
  const stances = new Set(ev.map((e) => e.stance || 'supports'));
  if (stances.has('supports') && stances.has('contradicts')) return 'conflicting';
  if (ev.every((e) => e.hasAbstract === false)) return 'incomplete';
  return 'available';
}

function strengthLabel(score: number, isArabic: boolean): string {
  if (score >= 0.6) return isArabic ? 'قوية' : 'Strong';
  if (score >= 0.4) return isArabic ? 'متوسطة' : 'Moderate';
  return isArabic ? 'ضعيفة' : 'Weak';
}

const RelevanceDetails: React.FC<{ ev: EvidenceResponse; isArabic: boolean; anchorId?: string }> = ({
  ev,
  isArabic,
  anchorId,
}) => {
  const relevance = typeof ev.relevance === 'number' ? ev.relevance : undefined;
  if (relevance === undefined) return null;
  const b = ev.relevanceBreakdown;
  const keywordOnly = b?.scoreMethod === 'keyword';
  return (
    <div
      id={anchorId}
      className="evidence-relevance-box"
      style={{
        marginBottom: 10,
        padding: '8px 12px',
        borderRadius: 8,
        border: '1px solid #C8DACF',
        background: '#F7FAF8',
        fontSize: 12,
        lineHeight: 1.6,
        color: '#1f2937',
      }}
    >
      <div style={{ fontWeight: 700 }}>
        {isArabic ? 'درجة الصلة بالسؤال: ' : 'Relevance to your question: '}
        {relevance.toFixed(2)} ({strengthLabel(relevance, isArabic)})
        {keywordOnly && (
          <span style={{ fontWeight: 500, color: '#526D5C' }}>
            {isArabic ? ' · مطابقة كلمات فقط' : ' · Keyword match only'}
          </span>
        )}
      </div>
      {b && (
        <ul style={{ margin: '2px 0 0', paddingInlineStart: 18 }}>
          {typeof b.semantic === 'number' && (
            <li>
              {isArabic ? 'تطابق المعنى: ' : 'Meaning match: '}
              {b.semantic.toFixed(2)}
            </li>
          )}
          <li>
            {isArabic
              ? `كلماتك المهمة الموجودة: ${b.termsFound.length} من ${b.termsTotal}`
              : `Your key terms found: ${b.termsFound.length} of ${b.termsTotal}`}
            {b.termsFound.length > 0 && <span style={{ color: '#4B5563' }}> ({b.termsFound.slice(0, 6).join(', ')})</span>}
          </li>
          <li>
            {isArabic ? 'تطابق العنوان: ' : 'Title match: '}
            {b.titleMatch >= 0.5
              ? isArabic
                ? 'نعم'
                : 'yes'
              : b.titleMatch > 0
                ? isArabic
                  ? 'جزئي'
                  : 'partly'
                : isArabic
                  ? 'لا'
                  : 'no'}
          </li>
        </ul>
      )}
      {typeof ev.supportScore === 'number' && (
        <div style={{ marginTop: 2 }}>
          {isArabic ? 'دعم الاقتباس لهذا الادعاء: ' : 'Support for this claim: '}
          {ev.supportScore.toFixed(2)} ({strengthLabel(ev.supportScore + 0.05, isArabic)})
        </div>
      )}
    </div>
  );
};

/**
 * Format citation string following academic conventions:
 * Authors (Publication Year), Paper Title
 * e.g. "Liu & Wang (2021), Plant diseases and pests detection based on deep learning: a review"
 */
function formatPaperCitation(ev: EvidenceResponse): string {
  const parts: string[] = [];

  let authorsStr = '';
  if (Array.isArray(ev.authors)) {
    authorsStr = (ev.authors as unknown as string[]).filter(Boolean).join(', ');
  } else if (typeof ev.authors === 'string') {
    authorsStr = ev.authors.trim();
  }

  const hasAuthors = Boolean(authorsStr);
  const hasYear = typeof ev.publicationYear === 'number' && ev.publicationYear > 0;

  if (hasAuthors && hasYear) {
    parts.push(`${authorsStr} (${ev.publicationYear})`);
  } else if (hasAuthors) {
    parts.push(authorsStr);
  } else if (hasYear) {
    parts.push(`(${ev.publicationYear})`);
  }

  if (ev.paperTitle && typeof ev.paperTitle === 'string' && ev.paperTitle.trim()) {
    parts.push(ev.paperTitle.trim());
  }

  if (parts.length > 0) {
    return parts.join(', ');
  }

  if (ev.paperLink) {
    return ev.paperLink;
  }

  return 'Academic Publication';
}

export const EvidenceView: React.FC<EvidenceViewProps> = ({
  claims: rawClaims,
  language = 'en',
  messageId = 'm',
  expertiseLevel = 'intermediate',
  isPaperSaved,
  onSavePaper,
  flaggedPaperIds = [],
  isPaperFlagged,
  onFlagPaper,
  tourAnchors = false,
}) => {
  // Related papers (no specific claim extracted) are listed after the real claims.
  const claims = [...(rawClaims || [])].sort(
    (a, b) => Number(getClaimLabel(a) === 'related_paper') - Number(getClaimLabel(b) === 'related_paper')
  );
  const firstRelatedIdx = claims.findIndex((c) => getClaimLabel(c) === 'related_paper');
  const usedLabels = LEGEND_LABELS.filter((l) => claims.some((c) => getClaimLabel(c) === l));
  const hideScoresByDefault = expertiseLevel === 'beginner';
  let firstSaveAnchorUsed = false;
  let firstScoreAnchorUsed = false;
  // Track open/collapsed state per claim index. Default first claim open if claims exist.
  const [expandedMap, setExpandedMap] = useState<Record<number, boolean>>(() => {
    const initial: Record<number, boolean> = {};
    if (claims && claims.length > 0) {
      initial[0] = true;
    }
    return initial;
  });

  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  if (!claims || claims.length === 0) return null;

  const isArabic = language === 'ar';

  const allExpanded = claims.length > 0 && claims.every((_, i) => expandedMap[i]);
  const toggleAll = () => {
    if (allExpanded) {
      setExpandedMap({});
    } else {
      const next: Record<number, boolean> = {};
      claims.forEach((_, i) => {
        next[i] = true;
      });
      setExpandedMap(next);
    }
  };

  const toggleClaim = (index: number) => {
    setExpandedMap((prev) => ({
      ...prev,
      [index]: !prev[index],
    }));
  };

  const closeClaim = (index: number) => {
    setExpandedMap((prev) => ({
      ...prev,
      [index]: false,
    }));
  };

  // Keyboard navigation on button: Enter/Space toggles (native button), Escape closes
  const handleButtonKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (e.key === 'Escape' && expandedMap[index]) {
      e.preventDefault();
      e.stopPropagation();
      closeClaim(index);
    }
  };

  // Keyboard navigation inside expanded region: Escape closes and returns focus to trigger
  const handleRegionKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeClaim(index);
      buttonRefs.current[index]?.focus();
    }
  };

  return (
    <div
      className="evidence-view-container"
      dir={isArabic ? 'rtl' : 'ltr'}
      style={{ marginTop: 14, width: '100%' }}
    >
      {/* Embedded accessible styles for focus rings, high contrast, and reflow */}
      <style>{`
        .evidence-view-container {
          box-sizing: border-box;
        }
        .evidence-claim-card {
          border: 1px solid var(--sage-200, #C8DACF);
          border-radius: 14px;
          background: #ffffff;
          margin-bottom: 10px;
          overflow: hidden;
          transition: border-color 0.2s ease, box-shadow 0.2s ease;
          box-shadow: 0 2px 8px rgba(20, 35, 25, 0.04);
        }
        .dark-theme .evidence-claim-card {
          background: #1c2b22;
          border-color: rgba(142, 175, 160, 0.2);
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
        }
        .evidence-claim-card:hover {
          border-color: var(--sage-500, #7E9F8B);
          box-shadow: 0 4px 12px rgba(20, 35, 25, 0.08);
        }
        .evidence-trigger-btn {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 8px 12px;
          background: transparent;
          border: none;
          cursor: pointer;
          text-align: left;
          gap: 10px;
          flex-wrap: wrap;
          font-family: inherit;
          color: inherit;
        }
        [dir="rtl"] .evidence-trigger-btn {
          text-align: right;
        }
        .evidence-trigger-btn:focus-visible {
          outline: 3px solid #2E7D32 !important;
          outline-offset: -2px !important;
          box-shadow: 0 0 0 3px rgba(46, 125, 50, 0.3) !important;
        }
        .evidence-region {
          padding: 10px 12px 12px;
          border-top: 1px solid var(--sage-100, #E4EDE6);
          background: #F8FAF8;
          box-sizing: border-box;
        }
        .dark-theme .evidence-region {
          border-top-color: rgba(142, 175, 160, 0.15);
          background: #16241C;
        }
        .evidence-status-box {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 5px 10px;
          border-radius: 9999px;
          margin-bottom: 10px;
          background-color: var(--evidence-mint-fill, #E8F5E9);
          border: 1px solid var(--evidence-mint-border, #A5D6A7);
          color: var(--evidence-mint-text, #1B5E20);
          font-size: 11.5px;
          font-weight: 500;
          flex-wrap: wrap;
        }
        .dark-theme .evidence-status-box {
          background-color: #162F1E;
          border-color: #2E5C38;
          color: #A5D6A7;
        }
        .evidence-passage-card {
          padding: 8px 12px;
          border-radius: 10px;
          background-color: #ffffff;
          border: 1px solid var(--sage-200, #C8DACF);
          border-left: 3px solid var(--sage-500, #7E9F8B);
          margin-bottom: 8px;
          box-shadow: 0 1px 4px rgba(20, 35, 25, 0.03);
        }
        [dir="rtl"] .evidence-passage-card {
          border-left: 1px solid var(--sage-200, #C8DACF);
          border-right: 3px solid var(--sage-500, #7E9F8B);
        }
        .dark-theme .evidence-passage-card {
          background-color: #1b2920;
          border-color: #2d4233;
          border-left-color: var(--sage-400, #8EAFA0);
        }
        [dir="rtl"].dark-theme .evidence-passage-card {
          border-right-color: var(--sage-400, #8EAFA0);
        }
        .evidence-passage-quote {
          margin: 6px 0 8px 0;
          padding: 6px 10px;
          background-color: #F4F8F5;
          border-radius: 6px;
          font-style: italic;
          font-size: 11.5px;
          line-height: 1.5;
          color: var(--sage-900, #1f2937);
          border: 1px solid var(--sage-200, #C8DACF);
          word-break: break-word;
          overflow-wrap: anywhere;
        }
        .dark-theme .evidence-passage-quote {
          background-color: #142019;
          color: #f3f4f6;
          border-color: #2d3748;
        }
        .evidence-doi-link {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 11.5px;
          font-weight: 600;
          color: var(--evidence-doi-link, #1D4ED8);
          text-decoration: underline;
          padding: 2px 4px;
          border-radius: 4px;
          transition: background-color 0.2s;
          word-break: break-all;
          overflow-wrap: anywhere;
        }
        .dark-theme .evidence-doi-link {
          color: #93c5fd;
        }
        .evidence-doi-link:hover {
          color: #1e40af;
          background-color: rgba(29, 78, 216, 0.08);
        }
        .evidence-doi-link:focus-visible {
          outline: 2px solid #1D4ED8 !important;
          outline-offset: 2px !important;
        }
        .sr-only {
          position: absolute;
          width: 1px;
          height: 1px;
          padding: 0;
          margin: -1px;
          overflow: hidden;
          clip: rect(0, 0, 0, 0);
          white-space: nowrap;
          border: 0;
        }
      `}</style>

      {/* Academic Evidence Header with Count & Expand/Collapse All */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 10,
          padding: '0 4px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <BookOutlined style={{ color: '#2E7D32', fontSize: '14px' }} />
          <Text strong style={{ fontSize: '13px', color: '#1B5E20' }}>
            {isArabic
              ? `المصادر والأدلة البحثية الموثقة (${claims.length})`
              : `Academic Evidence & Sources (${claims.length})`}
          </Text>
        </div>
        {claims.length > 1 && (
          <button
            type="button"
            onClick={toggleAll}
            style={{
              background: 'none',
              border: 'none',
              color: '#1D4ED8',
              cursor: 'pointer',
              fontSize: '11.5px',
              fontWeight: 600,
              padding: '2px 6px',
              textDecoration: 'underline',
            }}
          >
            {allExpanded
              ? (isArabic ? 'طي الكل' : 'Collapse all')
              : (isArabic ? 'توسيع الكل' : 'Expand all')}
          </button>
        )}
      </div>

      <div
        id={tourAnchors ? 'label-legend' : undefined}
        className="evidence-label-legend"
        aria-label={isArabic ? 'معنى التصنيفات' : 'What the labels mean'}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10, fontSize: 11.5 }}
      >
        {(usedLabels.length > 0 ? usedLabels : LEGEND_LABELS).map((l) => {
          const st = LABEL_STYLE[l];
          return (
            <span
              key={l}
              style={{
                display: 'inline-flex',
                gap: 4,
                alignItems: 'center',
                padding: '2px 8px',
                borderRadius: 9999,
                background: st.bg,
                color: st.fg,
                border: `1px solid ${st.border}`,
              }}
            >
              <strong aria-hidden="true">{st.icon}</strong>
              <strong>{isArabic ? LABEL_META[l].ar : LABEL_META[l].en}:</strong>
              <span>{isArabic ? LABEL_META[l].descAr : LABEL_META[l].descEn}</span>
            </span>
          );
        })}
      </div>

      {claims.map((claim, idx) => {
        const isOpen = Boolean(expandedMap[idx]);
        const totalEvidence = claim.evidence?.length || 0;
        const triggerId = `evidence-trigger-${messageId}-${idx}`;
        const regionId = `evidence-region-${messageId}-${idx}`;
        const label = getClaimLabel(claim);
        const labelStyle = LABEL_STYLE[label];
        const state = getClaimState(claim);
        const stateMeta = STATE_META[state];
        const isConflicting = state === 'conflicting';
        const orderedEvidence = isConflicting
          ? [
              ...(claim.evidence || []).filter((e) => (e.stance || 'supports') === 'supports'),
              ...(claim.evidence || []).filter((e) => e.stance === 'contradicts'),
            ]
          : claim.evidence || [];

        const toggleLabel = isOpen
          ? (isArabic ? `طي تفاصيل الأدلة للادعاء ${idx + 1}` : `Collapse evidence details for Claim ${idx + 1}`)
          : (isArabic ? `توسيع تفاصيل الأدلة للادعاء ${idx + 1}` : `Expand evidence details for Claim ${idx + 1}`);

        const claimShortText = claim.text.length > 75 ? `${claim.text.substring(0, 75)}...` : claim.text;

        return (
          <React.Fragment key={`${messageId}-${idx}`}>
          {idx === firstRelatedIdx && (
            <div style={{ margin: '14px 0 6px', fontSize: 12.5, fontWeight: 700, color: '#37474F' }}>
              {isArabic
                ? 'أوراق ذات صلة (لم يُستخرج منها ادعاء محدد)'
                : 'Related papers (no specific claim extracted)'}
            </div>
          )}
          <div className="evidence-claim-card">
            {/* Accessible Trigger Button */}
            <button
              ref={(el) => {
                buttonRefs.current[idx] = el;
              }}
              type="button"
              id={tourAnchors && idx === 0 ? 'evidence-trigger-first' : triggerId}
              aria-controls={regionId}
              aria-expanded={isOpen}
              aria-label={`Claim ${idx + 1}: ${claimShortText}. ${toggleLabel}`}
              className="evidence-trigger-btn"
              onClick={() => toggleClaim(idx)}
              onKeyDown={(e) => handleButtonKeyDown(e, idx)}
            >
              {/* Left: Indicator, Claim #, and Preview */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  flex: '1 1 280px',
                  minWidth: 0,
                }}
              >
                <DownOutlined
                  aria-hidden="true"
                  style={{
                    fontSize: '12px',
                    marginTop: '4px',
                    transform: isOpen ? 'rotate(0deg)' : 'rotate(-90deg)',
                    transition: 'transform 0.2s ease',
                    color: '#526D5C',
                    flexShrink: 0,
                  }}
                />
                <div style={{ minWidth: 0 }}>
                  <Text
                    strong
                    style={{
                      fontSize: '12px',
                      display: 'block',
                      color: 'inherit',
                      lineHeight: 1.4,
                      wordBreak: 'break-word',
                    }}
                  >
                    <span style={{ color: '#3C5245', marginInlineEnd: 6 }}>
                      {label === 'related_paper'
                        ? isArabic
                          ? `ورقة ${idx + 1}:`
                          : `Paper ${idx + 1}:`
                        : isArabic
                          ? `الادعاء ${idx + 1}:`
                          : `Claim ${idx + 1}:`}
                    </span>
                    {claimShortText}
                  </Text>
                </div>
              </div>

              {/* Right: Badges for Source-supported & Count */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                  flexShrink: 0,
                }}
              >
                <Tag
                  style={{
                    fontWeight: 700,
                    fontSize: '11px',
                    padding: '2px 10px',
                    margin: 0,
                    borderRadius: 9999,
                    background: labelStyle.bg,
                    color: labelStyle.fg,
                    border: `1px solid ${labelStyle.border}`,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <span aria-hidden="true">{labelStyle.icon}</span>
                  {isArabic ? LABEL_META[label].ar : LABEL_META[label].en}
                  {totalEvidence > 0 &&
                    (isArabic
                      ? ` (${totalEvidence} ${totalEvidence === 1 ? 'مصدر' : 'مصادر'})`
                      : ` (${totalEvidence} ${totalEvidence === 1 ? 'source' : 'sources'})`)}
                </Tag>
                {label !== 'related_paper' && (
                  <Tag
                    style={{
                      fontWeight: 600,
                      fontSize: '11px',
                      padding: '2px 10px',
                      margin: 0,
                      borderRadius: 9999,
                      background: stateMeta.bg,
                      color: stateMeta.fg,
                      border: `1px solid ${stateMeta.border}`,
                    }}
                  >
                    {isArabic ? `الدليل: ${stateMeta.ar}` : `Evidence: ${stateMeta.en}`}
                  </Tag>
                )}
              </div>
            </button>

            {/* Collapsible Details Region */}
            {isOpen && (
              <div
                id={regionId}
                role="region"
                aria-labelledby={triggerId}
                className="evidence-region"
                onKeyDown={(e) => handleRegionKeyDown(e, idx)}
              >
                {/* Full Claim Statement */}
                <div style={{ marginBottom: 12 }}>
                  <Text strong style={{ fontSize: '13px', color: '#1f2937', display: 'block', marginBottom: 4 }}>
                    {isArabic ? 'نص الادعاء الكامل:' : 'Full Claim Statement:'}
                  </Text>
                  <div
                    style={{
                      padding: '8px 12px',
                      backgroundColor: 'rgba(0, 0, 0, 0.03)',
                      borderRadius: '6px',
                      fontSize: '13px',
                      lineHeight: 1.5,
                      color: '#111827',
                      wordBreak: 'break-word',
                    }}
                  >
                    "{claim.text}"
                  </div>
                </div>

                {/* Evidence state explanation in words */}
                {state === 'incomplete' && (
                  <div className="evidence-status-box" role="note" style={{ marginBottom: 10 }}>
                    <InfoCircleOutlined aria-hidden="true" />
                    <span>
                      {isArabic
                        ? 'متاح العنوان والبيانات الوصفية فقط؛ افتح الورقة للتأكد.'
                        : 'Only the title/metadata is available; open the paper to check.'}
                    </span>
                  </div>
                )}
                {isConflicting && (
                  <div className="evidence-status-box" role="note" style={{ marginBottom: 10 }}>
                    <InfoCircleOutlined aria-hidden="true" />
                    <span>
                      {isArabic
                        ? 'الدراسات مختلفة في هذه النقطة: الأوراق الداعمة أولًا ثم المعارضة.'
                        : 'Studies disagree on this point: supporting papers first, then contradicting ones.'}
                    </span>
                  </div>
                )}
                {label === 'unverified_hypothesis' && (
                  <div className="evidence-status-box" role="note" style={{ marginBottom: 10 }}>
                    <InfoCircleOutlined aria-hidden="true" />
                    <span>
                      {isArabic
                        ? 'هذه فرضية من الذكاء الاصطناعي ولا توجد ورقة تثبتها.'
                        : 'This is an AI hypothesis; none of the retrieved papers establishes it.'}
                    </span>
                  </div>
                )}

                {/* Evidence Passages */}
                {orderedEvidence.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {orderedEvidence.map((ev, evIdx) => {
                      const paperCitation = formatPaperCitation(ev);
                      const hasAbstract = ev.hasAbstract !== false;
                      const statusText =
                        ev.citationCheckStatus ||
                        (ev.evidenceStatus === 'incomplete' || !hasAbstract
                          ? isArabic
                            ? 'تم العثور على العنوان فقط في OpenAlex (لا يوجد مستخلص)'
                            : 'Only the title was found in OpenAlex (no abstract)'
                          : isArabic
                            ? 'تم العثور على الورقة والمستخلص في OpenAlex (لم تتم المراجعة مقابل النص الكامل)'
                            : 'Paper and abstract found in OpenAlex (not checked against full text)');
                      const saved = isPaperSaved ? isPaperSaved(ev) : false;
                      const flagged = isPaperFlagged
                        ? isPaperFlagged(ev)
                        : Boolean(ev.paperId && flaggedPaperIds.includes(ev.paperId));
                      const saveAnchor = tourAnchors && !firstSaveAnchorUsed;
                      if (saveAnchor) firstSaveAnchorUsed = true;
                      const scoreAnchor = tourAnchors && !firstScoreAnchorUsed && typeof ev.relevance === 'number';
                      if (scoreAnchor) firstScoreAnchorUsed = true;
                      const showStanceHeading =
                        isConflicting &&
                        (evIdx === 0 || (orderedEvidence[evIdx - 1].stance || 'supports') !== (ev.stance || 'supports'));

                      return (
                        <React.Fragment key={`${ev.paperId || evIdx}-${evIdx}`}>
                        {showStanceHeading && (
                          <div style={{ fontWeight: 700, fontSize: 12.5, color: ev.stance === 'contradicts' ? '#8E1C12' : '#1B5E20' }}>
                            {ev.stance === 'contradicts'
                              ? isArabic ? 'أوراق تعارض الادعاء' : 'Contradicts'
                              : isArabic ? 'أوراق تدعم الادعاء' : 'Supports'}
                          </div>
                        )}
                        <div className="evidence-passage-card">
                          {/* Card Header: Paper # + Location Tag + Rank + Retrieval Score */}
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              marginBottom: 8,
                              flexWrap: 'wrap',
                              gap: 6,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <BookOutlined style={{ color: '#2E7D32', fontSize: '15px' }} aria-hidden="true" />
                              <Text strong style={{ fontSize: '14px', color: 'var(--sage-900, #1b382b)' }}>
                                {isArabic ? `الورقة البحثية #${evIdx + 1}` : `Paper ${evIdx + 1}`}
                              </Text>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              {ev.quoteLocation && (
                                <Tag style={{ fontSize: '11px', margin: 0, fontWeight: 600, borderRadius: 9999, background: '#EFF6FF', color: '#1D4ED8', border: '1px solid #BFDBFE' }}>
                                  {isArabic
                                ? `الموضع: ${ev.quoteLocation === 'Abstract' ? 'المستخلص' : 'العنوان فقط (لا يوجد مستخلص)'}`
                                : `Location: ${ev.quoteLocation}`}
                                </Tag>
                              )}
                              {ev.stance === 'contradicts' && (
                                <Tag style={{ fontSize: '11px', margin: 0, fontWeight: 700, borderRadius: 9999, background: '#FDECEA', color: '#8E1C12', border: '1px solid #F5B7B1' }}>
                                  {isArabic ? 'تعارض الادعاء' : 'Contradicts this claim'}
                                </Tag>
                              )}
                              {typeof ev.relevance === 'number' && (
                                <Tag style={{ fontSize: '11px', margin: 0, fontWeight: 600, borderRadius: 9999, background: '#E8F5E9', color: '#1B5E20', border: '1px solid #A5D6A7' }}>
                                  {isArabic ? `الصلة: ${ev.relevance.toFixed(2)}` : `Relevance: ${ev.relevance.toFixed(2)}`}
                                </Tag>
                              )}
                            </div>
                          </div>

                          {/* Paper Metadata: Title, Journal, Topic, Citations, Authors, Year */}
                          <div
                            style={{
                              marginBottom: 10,
                              padding: '10px 14px',
                              backgroundColor: 'rgba(126, 159, 139, 0.08)',
                              borderRadius: '8px',
                              border: '1px solid rgba(126, 159, 139, 0.22)',
                            }}
                          >
                            <Text
                              style={{
                                fontSize: '13.5px',
                                fontWeight: 700,
                                color: '#111827',
                                display: 'block',
                                lineHeight: 1.45,
                                marginBottom: 6,
                              }}
                            >
                              {ev.paperTitle || paperCitation}
                            </Text>

                            {/* Badges for Journal, Topic, and Citation Count */}
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                              {ev.journal && (
                                <Tag style={{ fontSize: '11px', margin: 0, background: '#F5F3FF', color: '#6D28D9', border: '1px solid #DDD6FE', borderRadius: 4, fontWeight: 500 }}>
                                  🏛️ {ev.journal}
                                </Tag>
                              )}
                              {ev.topic && (
                                <Tag style={{ fontSize: '11px', margin: 0, background: '#ECFDF5', color: '#047857', border: '1px solid #A7F3D0', borderRadius: 4, fontWeight: 500 }}>
                                  🔬 {ev.topic}
                                </Tag>
                              )}
                              {typeof ev.citedBy === 'number' && ev.citedBy > 0 && (
                                <Tag style={{ fontSize: '11px', margin: 0, background: '#FFFBEB', color: '#B45309', border: '1px solid #FDE68A', borderRadius: 4, fontWeight: 600 }}>
                                  ⭐ {ev.citedBy} {isArabic ? 'استشهاد أكاديمي' : 'citations'}
                                </Tag>
                              )}
                            </div>

                            {(ev.authors || ev.publicationYear) && (
                              <div style={{ fontSize: '12px', color: '#4B5563', display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                                {ev.authors && (
                                  <span>
                                    <strong>{isArabic ? 'المؤلفون: ' : 'Authors: '}</strong>
                                    {Array.isArray(ev.authors) ? (ev.authors as unknown as string[]).filter(Boolean).join(', ') : ev.authors}
                                  </span>
                                )}
                                {ev.publicationYear && (
                                  <span>
                                    <strong>{isArabic ? 'سنة النشر: ' : 'Year: '}</strong>
                                    {ev.publicationYear}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {hideScoresByDefault ? (
                            <details style={{ marginBottom: 10, fontSize: 12 }}>
                              <summary style={{ cursor: 'pointer', color: '#1D4ED8', fontWeight: 600 }}>
                                {isArabic ? 'تفاصيل الدرجة' : 'Score details'}
                              </summary>
                              <RelevanceDetails ev={ev} isArabic={isArabic} anchorId={scoreAnchor ? 'relevance-score-first' : undefined} />
                            </details>
                          ) : (
                            <RelevanceDetails ev={ev} isArabic={isArabic} anchorId={scoreAnchor ? 'relevance-score-first' : undefined} />
                          )}

                          {/* 3. Direct Key Quote Box (بطاقة الاقتباس المباشر ومعاينة الفقرة) */}
                          <div
                            style={{
                              marginBottom: 10,
                              padding: '12px 14px',
                              backgroundColor: '#F0FDF4',
                              border: '1.5px solid #86EFAC',
                              borderRadius: '10px',
                              boxShadow: '0 2px 8px rgba(34, 197, 94, 0.08)',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 4 }}>
                              <Text strong style={{ fontSize: '12px', color: '#166534', display: 'flex', alignItems: 'center', gap: 5 }}>
                                <span style={{ fontSize: '16px', lineHeight: 1 }}>❝</span>
                                {hasAbstract
                                  ? isArabic
                                    ? 'الجملة الأقرب للادعاء من المستخلص:'
                                    : 'Closest sentence to this claim (from the abstract):'
                                  : isArabic
                                    ? 'عنوان الورقة (لا يوجد مستخلص):'
                                    : 'Paper title (no abstract available):'}
                              </Text>
                            </div>
                            <blockquote
                              style={{
                                margin: 0,
                                padding: '8px 12px',
                                backgroundColor: '#ffffff',
                                borderLeft: isArabic ? 'none' : '4px solid #16A34A',
                                borderRight: isArabic ? '4px solid #16A34A' : 'none',
                                borderRadius: '6px',
                                fontStyle: 'italic',
                                fontSize: '13px',
                                lineHeight: 1.55,
                                color: '#14532D',
                                fontWeight: 500,
                                wordBreak: 'break-word',
                              }}
                            >
                              “{ev.quote || ev.sourcePassage}”
                            </blockquote>
                          </div>

                          {/* 4. Complete Abstract / Source Passage Context Preview */}
                          {ev.sourcePassage && ev.quote && ev.sourcePassage !== ev.quote && (
                            <div style={{ marginBottom: 10 }}>
                              <Text strong style={{ fontSize: '12px', color: '#374151', display: 'block', marginBottom: 4 }}>
                                {isArabic ? 'سياق المستخلص العلمي الكامل:' : 'Full Abstract & Context Preview:'}
                              </Text>
                              <div
                                style={{
                                  padding: '8px 12px',
                                  backgroundColor: '#F8FAF8',
                                  borderRadius: '6px',
                                  fontSize: '12px',
                                  lineHeight: 1.5,
                                  color: '#4B5563',
                                  border: '1px solid #E5E7EB',
                                  maxHeight: '120px',
                                  overflowY: 'auto',
                                }}
                              >
                                {ev.sourcePassage}
                              </div>
                            </div>
                          )}

                          {/* Status in WORDS (never color alone) */}
                          <div className="evidence-status-box" role="status" style={{ marginBottom: 10 }}>
                            <InfoCircleOutlined aria-hidden="true" style={{ fontSize: '14px', flexShrink: 0 }} />
                            <span>
                              <strong>{isArabic ? 'حالة التوثيق: ' : 'Status: '}</strong>
                              {statusText}
                            </span>
                          </div>

                          {/* Action Buttons: DOI Link + Open Access PDF Preview */}
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                            {ev.paperLink && (
                              <a
                                href={ev.paperLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="evidence-doi-link"
                                aria-label={`Open DOI paper link for ${ev.paperTitle || paperCitation} in a new tab`}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  padding: '6px 14px',
                                  borderRadius: '6px',
                                  backgroundColor: '#EEF2FF',
                                  color: '#1D4ED8',
                                  border: '1px solid #C7D2FE',
                                  fontSize: '12px',
                                  fontWeight: 600,
                                  textDecoration: 'none',
                                  transition: 'background-color 0.2s',
                                }}
                              >
                                <LinkOutlined aria-hidden="true" />
                                <span>{isArabic ? 'عرض الورقة البحثية / المعرف الرقمي (DOI)' : 'View Research Paper / DOI'}</span>
                                <ExportOutlined aria-hidden="true" style={{ fontSize: '11px' }} />
                                <span className="sr-only"> (opens in a new tab)</span>
                              </a>
                            )}

                            {ev.oaUrl && (
                              <a
                                href={ev.oaUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`Open Access PDF Preview for ${ev.paperTitle || paperCitation} in a new tab`}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  padding: '6px 14px',
                                  borderRadius: '6px',
                                  backgroundColor: '#FEF2F2',
                                  color: '#DC2626',
                                  border: '1px solid #FECACA',
                                  fontSize: '12px',
                                  fontWeight: 600,
                                  textDecoration: 'none',
                                  transition: 'background-color 0.2s',
                                }}
                              >
                                <FilePdfOutlined aria-hidden="true" style={{ fontSize: '13px' }} />
                                <span>{isArabic ? 'معاينة ملف PDF مفتوح المصدر (Open Access)' : 'Open Access PDF Preview'}</span>
                                <ExportOutlined aria-hidden="true" style={{ fontSize: '11px' }} />
                                <span className="sr-only"> (opens in a new tab)</span>
                              </a>
                            )}
                            {onSavePaper && (
                              <button
                                type="button"
                                id={saveAnchor ? 'save-paper-first' : undefined}
                                className="evidence-action-btn"
                                aria-pressed={saved}
                                onClick={() => onSavePaper(ev, claim)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  padding: '6px 14px',
                                  borderRadius: '6px',
                                  backgroundColor: saved ? '#FFF8E1' : '#FFFFFF',
                                  color: saved ? '#7A4F01' : '#3C5245',
                                  border: `1px solid ${saved ? '#FFE082' : '#C8DACF'}`,
                                  fontSize: '12px',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                {saved ? <StarFilled aria-hidden="true" /> : <StarOutlined aria-hidden="true" />}
                                {saved
                                  ? isArabic ? 'محفوظة في قائمة القراءة' : 'Saved to reading list'
                                  : isArabic ? 'احفظ في قائمة القراءة' : 'Save to reading list'}
                              </button>
                            )}
                            {onFlagPaper && label !== 'related_paper' && (
                              <Tooltip
                                title={
                                  isArabic
                                    ? 'لن تُستخدم هذه الورقة في إجاباتك القادمة'
                                    : 'This paper will be left out of your next answers'
                                }
                              >
                                <button
                                  type="button"
                                  className="evidence-action-btn"
                                  aria-pressed={flagged}
                                  onClick={() => onFlagPaper(ev, claim)}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    padding: '6px 14px',
                                    borderRadius: '6px',
                                    backgroundColor: flagged ? '#FDECEA' : '#FFFFFF',
                                    color: flagged ? '#8E1C12' : '#4B5563',
                                    border: `1px solid ${flagged ? '#F5B7B1' : '#E5E7EB'}`,
                                    fontSize: '12px',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                  }}
                                >
                                  {flagged ? <FlagFilled aria-hidden="true" /> : <FlagOutlined aria-hidden="true" />}
                                  {flagged
                                    ? isArabic ? 'تم الإبلاغ: لا تدعم الادعاء' : "Flagged: doesn't support the claim"
                                    : isArabic ? 'هذه الورقة لا تدعم الادعاء' : "This paper doesn't support the claim"}
                                </button>
                              </Tooltip>
                            )}
                          </div>
                        </div>
                        </React.Fragment>
                      );
                    })}
                  </div>
                ) : (
                  <div
                    style={{
                      padding: '12px',
                      borderRadius: '6px',
                      backgroundColor: 'rgba(0, 0, 0, 0.02)',
                      border: '1px dashed #d9d9d9',
                      textAlign: 'center',
                    }}
                  >
                    <FileSearchOutlined style={{ fontSize: '20px', color: '#8c8c8c', marginBottom: 6 }} aria-hidden="true" />
                    <Text type="secondary" style={{ display: 'block', fontSize: '13px' }}>
                      {isArabic
                        ? 'لم يتم إرفاق مقتطفات نصية مباشرة لهذا الادعاء.'
                        : 'No direct source passages attached for this claim.'}
                    </Text>
                    {claim.citationCheckStatus && (
                      <div className="evidence-status-box" style={{ marginTop: 8 }} role="status">
                        <InfoCircleOutlined aria-hidden="true" />
                        <span>
                          <strong>Status: </strong>
                          {claim.citationCheckStatus}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          </React.Fragment>
        );
      })}
    </div>
  );
};
