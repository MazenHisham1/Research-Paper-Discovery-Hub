import React, { useState } from 'react';
import { Button, Popover, Radio, Space, Tooltip, Typography } from 'antd';
import { LikeOutlined, LikeFilled, DislikeOutlined, DislikeFilled } from '@ant-design/icons';
import type { ExpertiseLevel, FeedbackReason, MessageFeedback } from '../types';

interface FeedbackButtonsProps {
  language: 'en' | 'ar';
  feedback?: MessageFeedback;
  expertiseLevel?: ExpertiseLevel;
  onChange: (feedback: MessageFeedback) => void;
  /** Called when the user accepts the suggestion to switch reading profile. */
  onSwitchProfile?: (level: ExpertiseLevel) => void;
}

const REASONS: Array<{ value: FeedbackReason; en: string; ar: string }> = [
  { value: 'not_relevant', en: 'Not relevant to my question', ar: 'غير مرتبط بسؤالي' },
  { value: 'wrong_citation', en: 'A citation does not support the claim', ar: 'مصدر لا يدعم العبارة' },
  { value: 'too_complex', en: 'Too complex', ar: 'معقد جدًا' },
  { value: 'too_simple', en: 'Too simple', ar: 'بسيط جدًا' },
  { value: 'other', en: 'Something else', ar: 'سبب آخر' },
];

export const FeedbackButtons: React.FC<FeedbackButtonsProps> = ({
  language,
  feedback,
  expertiseLevel = 'intermediate',
  onChange,
  onSwitchProfile,
}) => {
  const isAr = language === 'ar';
  const [reasonOpen, setReasonOpen] = useState(false);
  const [thanksShown, setThanksShown] = useState(false);
  const rating = feedback?.rating;

  const commit = (next: MessageFeedback) => {
    onChange(next);
    setThanksShown(true);
  };

  const suggestion: { level: ExpertiseLevel; en: string; ar: string } | null =
    rating === 'down' && feedback?.reason === 'too_complex' && expertiseLevel !== 'beginner'
      ? {
          level: expertiseLevel === 'advanced' ? 'intermediate' : 'beginner',
          en: 'Switch to a simpler reading profile?',
          ar: 'هل تريد التحويل إلى ملف قراءة أبسط؟',
        }
      : rating === 'down' && feedback?.reason === 'too_simple' && expertiseLevel !== 'advanced'
      ? {
          level: expertiseLevel === 'beginner' ? 'intermediate' : 'advanced',
          en: 'Switch to a more detailed reading profile?',
          ar: 'هل تريد التحويل إلى ملف قراءة أكثر تفصيلًا؟',
        }
      : null;

  const reasonContent = (
    <div style={{ maxWidth: 260 }} dir={isAr ? 'rtl' : 'ltr'}>
      <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
        {isAr ? 'ما الذي لم يعجبك؟' : 'What went wrong?'}
      </Typography.Text>
      <Radio.Group
        value={feedback?.reason}
        onChange={(e) => {
          commit({ ...feedback, rating: 'down', reason: e.target.value, at: Date.now() });
          setReasonOpen(false);
        }}
      >
        <Space direction="vertical" size={4}>
          {REASONS.map((r) => (
            <Radio key={r.value} value={r.value}>
              {isAr ? r.ar : r.en}
            </Radio>
          ))}
        </Space>
      </Radio.Group>
    </div>
  );

  return (
    <Space size={4} align="center" wrap>
      <Tooltip title={isAr ? 'إجابة مفيدة' : 'Helpful'}>
        <Button
          type="text"
          size="small"
          shape="circle"
          aria-pressed={rating === 'up'}
          aria-label={isAr ? 'إجابة مفيدة' : 'Mark answer as helpful'}
          icon={
            rating === 'up' ? (
              <LikeFilled style={{ color: 'var(--sage-700)' }} />
            ) : (
              <LikeOutlined style={{ color: 'var(--sage-700)' }} />
            )
          }
          onClick={() => {
            if (rating === 'up') {
              onChange({ ...feedback, rating: undefined, reason: undefined, at: Date.now() });
              setThanksShown(false);
            } else {
              commit({ ...feedback, rating: 'up', reason: undefined, at: Date.now() });
            }
          }}
        />
      </Tooltip>
      <Popover
        trigger="click"
        open={reasonOpen}
        onOpenChange={setReasonOpen}
        content={reasonContent}
        placement="top"
      >
        <Tooltip title={isAr ? 'إجابة غير مفيدة' : 'Not helpful'}>
          <Button
            type="text"
            size="small"
            shape="circle"
            aria-pressed={rating === 'down'}
            aria-haspopup="dialog"
            aria-label={isAr ? 'إجابة غير مفيدة' : 'Mark answer as not helpful'}
            icon={
              rating === 'down' ? (
                <DislikeFilled style={{ color: 'var(--sage-700)' }} />
              ) : (
                <DislikeOutlined style={{ color: 'var(--sage-700)' }} />
              )
            }
            onClick={() => {
              if (rating !== 'down') {
                commit({ ...feedback, rating: 'down', at: Date.now() });
              }
            }}
          />
        </Tooltip>
      </Popover>
      <span aria-live="polite" style={{ fontSize: 12, opacity: 0.8 }}>
        {thanksShown && rating
          ? isAr
            ? 'شكرًا، هذا يساعد في تحسين إجاباتك القادمة.'
            : 'Thanks, this helps improve your next answers.'
          : ''}
      </span>
      {suggestion && onSwitchProfile && (
        <Button size="small" type="link" onClick={() => onSwitchProfile(suggestion.level)}>
          {isAr ? suggestion.ar : suggestion.en}
        </Button>
      )}
    </Space>
  );
};

export default FeedbackButtons;
