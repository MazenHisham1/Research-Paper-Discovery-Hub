import React from 'react';
import { Alert, Button, Space } from 'antd';
import { QuestionCircleOutlined, SearchOutlined, FileSearchOutlined } from '@ant-design/icons';
import type { AnswerConfidence, ConfidenceReason } from '../types';

interface ConfidenceBannerProps {
  confidence: AnswerConfidence;
  language: 'en' | 'ar';
  /** Used as the tour anchor on the latest answer only. */
  anchorId?: string;
  onShowEvidence?: () => void;
  onNarrowQuestion?: () => void;
}

const REASON_TEXT: Record<ConfidenceReason, { en: string; ar: string }> = {
  no_papers: {
    en: 'I could not find any papers for this question.',
    ar: 'لم أجد أي أوراق بحثية لهذا السؤال.',
  },
  all_below_threshold: {
    en: 'The papers I found are only loosely related to your question.',
    ar: 'الأوراق التي وجدتها مرتبطة بسؤالك بشكل ضعيف فقط.',
  },
  few_relevant_papers: {
    en: 'Only one paper is a close match, so this answer rests on a single source.',
    ar: 'ورقة واحدة فقط قريبة من سؤالك، لذلك تعتمد الإجابة على مصدر واحد.',
  },
  no_strong_papers: {
    en: 'None of the papers is a strong match for your question.',
    ar: 'لا توجد ورقة تطابق سؤالك بشكل قوي.',
  },
  mostly_unverified: {
    en: 'Most statements could not be checked against a paper.',
    ar: 'معظم العبارات لم أستطع التحقق منها من خلال ورقة بحثية.',
  },
  conflicting_evidence: {
    en: 'Some papers disagree with each other on this point.',
    ar: 'بعض الأوراق تختلف مع بعضها في هذه النقطة.',
  },
  titles_only: {
    en: 'Most papers had no abstract, so I could only read their titles.',
    ar: 'معظم الأوراق ليس لها ملخص، فقرأت عناوينها فقط.',
  },
  number_not_reported: {
    en: 'The exact number you asked about is not reported in the abstracts I read.',
    ar: 'الرقم الذي سألت عنه غير مذكور في الملخصات التي قرأتها.',
  },
  year_range_empty: {
    en: 'I found no papers in the years you asked about.',
    ar: 'لم أجد أوراقًا في السنوات التي حددتها.',
  },
};

export const ConfidenceBanner: React.FC<ConfidenceBannerProps> = ({
  confidence,
  language,
  anchorId,
  onShowEvidence,
  onNarrowQuestion,
}) => {
  const isAr = language === 'ar';
  const { level, reasons = [], possiblyRelated = [] } = confidence;

  // High confidence needs no banner; a medium answer only gets one when there is a
  // concrete reason (for example conflicting papers).
  if (level === 'high') return null;
  if (level === 'medium' && reasons.length === 0) return null;

  const title =
    level === 'none'
      ? isAr
        ? 'لست متأكدًا: لم أجد أوراقًا تجيب عن هذا السؤال مباشرة'
        : 'I am not sure: I found no papers that answer this directly'
      : level === 'low'
      ? isAr
        ? 'لست متأكدًا من كل هذا'
        : 'I am not sure about all of this'
      : isAr
      ? 'انتبه لهذه النقطة'
      : 'Worth a closer look';

  const reasonLines = reasons.map((r) => REASON_TEXT[r]?.[isAr ? 'ar' : 'en']).filter(Boolean);

  return (
    <div id={anchorId} style={{ marginBottom: 10 }} dir={isAr ? 'rtl' : 'ltr'}>
      <Alert
        type={level === 'none' || level === 'low' ? 'warning' : 'info'}
        showIcon
        icon={<QuestionCircleOutlined />}
        role="status"
        title={<span style={{ fontWeight: 600 }}>{title}</span>}
        description={
          <div>
            {reasonLines.length > 0 && (
              <ul style={{ margin: '4px 0 8px', paddingInlineStart: 18 }}>
                {reasonLines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            {possiblyRelated.length > 0 && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 12.5, opacity: 0.85, marginBottom: 4 }}>
                  {isAr ? 'أوراق قد تكون ذات صلة:' : 'Possibly related papers:'}
                </div>
                <ul style={{ margin: 0, paddingInlineStart: 18, fontSize: 12.5 }}>
                  {possiblyRelated.slice(0, 3).map((p) => (
                    <li key={p.paperLink || p.title}>
                      {p.paperLink ? (
                        <a href={p.paperLink} target="_blank" rel="noopener noreferrer">
                          {p.title}
                        </a>
                      ) : (
                        p.title
                      )}{' '}
                      <span style={{ opacity: 0.7 }}>
                        ({isAr ? 'الصلة' : 'relevance'} {p.relevance.toFixed(2)})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <Space size={8} wrap>
              {onShowEvidence && level !== 'none' && (
                <Button size="small" icon={<FileSearchOutlined />} onClick={onShowEvidence}>
                  {isAr ? 'اعرض الأدلة' : 'Show evidence'}
                </Button>
              )}
              {onNarrowQuestion && (
                <Button size="small" icon={<SearchOutlined />} onClick={onNarrowQuestion}>
                  {isAr ? 'حدد سؤالك أكثر' : 'Narrow my question'}
                </Button>
              )}
            </Space>
          </div>
        }
      />
    </div>
  );
};

export default ConfidenceBanner;
