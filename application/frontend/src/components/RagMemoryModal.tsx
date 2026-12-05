import React, { useMemo, useRef, useState } from 'react';
import {
  Modal,
  Button,
  Space,
  Input,
  Tag,
  Typography,
  Popconfirm,
  Empty,
  Alert,
  Card,
  Tooltip,
} from 'antd';
import {
  DatabaseOutlined,
  SearchOutlined,
  DownloadOutlined,
  UploadOutlined,
  DeleteOutlined,
  RocketOutlined,
  ExperimentOutlined,
  LinkOutlined,
  SaveOutlined,
  LockOutlined,
  FilePdfOutlined,
  BookOutlined,
} from '@ant-design/icons';
import type { RagPaper } from '../types';

const { Text, Title } = Typography;

export interface RagMemoryModalProps {
  open: boolean;
  onClose: () => void;
  papers: RagPaper[];
  language?: 'auto' | 'en' | 'ar';
  onUpdatePaper: (id: string, patch: Partial<Pick<RagPaper, 'userNote' | 'tags'>>) => void;
  onDeletePaper: (id: string) => void;
  onClearAll: () => void;
  onExport: () => void;
  onImport: (file: File) => void;
  onRunPlanning: (kind: 'plan' | 'gaps') => void;
}

function toSafeHttpUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : undefined;
}

interface RagPaperCardProps {
  paper: RagPaper;
  isArabic: boolean;
  onUpdatePaper: (id: string, patch: Partial<Pick<RagPaper, 'userNote' | 'tags'>>) => void;
  onDeletePaper: (id: string) => void;
}

const RagPaperCard: React.FC<RagPaperCardProps> = ({
  paper,
  isArabic,
  onUpdatePaper,
  onDeletePaper,
}) => {
  const [noteDraft, setNoteDraft] = useState<string>(paper.userNote ?? '');
  const hasUnsavedNote = noteDraft !== (paper.userNote ?? '');
  const safeDoiUrl = paper.doi ? toSafeHttpUrl(`https://doi.org/${paper.doi}`) : undefined;
  const resolvedLink = toSafeHttpUrl(paper.paperLink) ?? safeDoiUrl;
  const safeOaUrl = toSafeHttpUrl(paper.oaUrl);

  return (
    <Card
      size="small"
      style={{
        borderRadius: 12,
        border: '1px solid #C8DACF',
        background: '#FAFDFB',
      }}
      styles={{ body: { padding: '12px 14px' } }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 10,
          marginBottom: 6,
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <BookOutlined style={{ color: '#3C5245', fontSize: 13 }} />
            {resolvedLink ? (
              <a
                href={resolvedLink}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  fontWeight: 700,
                  fontSize: 13.5,
                  color: '#1F3227',
                  textDecoration: 'underline',
                  wordBreak: 'break-word',
                }}
              >
                {paper.title}
              </a>
            ) : (
              <Text strong style={{ fontSize: 13.5, color: '#1F3227' }}>
                {paper.title}
              </Text>
            )}
          </div>

          <div
            style={{
              fontSize: 12,
              color: '#4B5563',
              marginTop: 4,
              display: 'flex',
              flexWrap: 'wrap',
              gap: '4px 12px',
            }}
          >
            {paper.authors.length > 0 && (
              <span>
                <strong>{isArabic ? 'المؤلفون:' : 'Authors:'}</strong>{' '}
                {paper.authors.slice(0, 5).join(', ')}
                {paper.authors.length > 5 ? ' et al.' : ''}
              </span>
            )}
            {paper.publicationYear && (
              <span>
                <strong>{isArabic ? 'السنة:' : 'Year:'}</strong> {paper.publicationYear}
              </span>
            )}
            {paper.journal && (
              <span>
                <strong>{isArabic ? 'المجلة:' : 'Journal:'}</strong> {paper.journal}
              </span>
            )}
          </div>
        </div>

        <Popconfirm
          title={isArabic ? 'حذف هذه الورقة من الذاكرة؟' : 'Remove this paper from RAG Memory?'}
          onConfirm={() => onDeletePaper(paper.id)}
          okText={isArabic ? 'حذف' : 'Delete'}
          cancelText={isArabic ? 'إلغاء' : 'Cancel'}
          okButtonProps={{ danger: true }}
        >
          <Tooltip title={isArabic ? 'حذف الورقة' : 'Delete paper'}>
            <Button
              type="text"
              danger
              size="small"
              icon={<DeleteOutlined />}
              aria-label={isArabic ? `حذف ${paper.title}` : `Delete ${paper.title}`}
            />
          </Tooltip>
        </Popconfirm>
      </div>

      {/* Topic, Tags, Embedding & Links */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8, alignItems: 'center' }}>
        {paper.topic && (
          <Tag
            style={{
              margin: 0,
              fontSize: 11,
              background: '#ECFDF5',
              color: '#047857',
              border: '1px solid #A7F3D0',
              borderRadius: 9999,
            }}
          >
            {paper.topic}
          </Tag>
        )}
        {paper.tags
          .filter((t) => t && t !== paper.topic)
          .map((tag) => (
            <Tag
              key={tag}
              style={{
                margin: 0,
                fontSize: 11,
                background: '#F2F6F3',
                color: '#3C5245',
                border: '1px solid #C8DACF',
                borderRadius: 9999,
              }}
            >
              #{tag}
            </Tag>
          ))}
        {paper.embedding && paper.embedding.length > 0 && (
          <Tag
            style={{
              margin: 0,
              fontSize: 10.5,
              background: '#EEF2FF',
              color: '#3730A3',
              border: '1px solid #C7D2FE',
              borderRadius: 9999,
            }}
          >
            {isArabic ? 'مفهرسة دلالياً' : 'Vector Indexed'}
          </Tag>
        )}
        {paper.doi && safeDoiUrl && (
          <a
            href={safeDoiUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              color: '#1D4ED8',
              fontWeight: 600,
            }}
          >
            <LinkOutlined />
            <span>DOI: {paper.doi}</span>
          </a>
        )}
        {!paper.doi && resolvedLink && (
          <a
            href={resolvedLink}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              color: '#1D4ED8',
              fontWeight: 600,
            }}
          >
            <LinkOutlined />
            <span>{isArabic ? 'رابط الورقة' : 'Paper Link'}</span>
          </a>
        )}
        {safeOaUrl && (
          <a
            href={safeOaUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              color: '#DC2626',
              fontWeight: 600,
            }}
          >
            <FilePdfOutlined />
            <span>PDF</span>
          </a>
        )}
      </div>

      {/* Abstract Preview */}
      {paper.abstract && (
        <div
          style={{
            fontSize: 12,
            lineHeight: 1.5,
            color: '#374151',
            background: '#FFFFFF',
            border: '1px solid #E5EDE8',
            borderRadius: 8,
            padding: '6px 10px',
            marginBottom: 8,
            maxHeight: 88,
            overflowY: 'auto',
          }}
        >
          {paper.abstract}
        </div>
      )}

      {/* Editable User Note */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <Text style={{ fontSize: 11.5, fontWeight: 600, color: '#3C5245' }}>
          {isArabic ? 'ملاحظات الباحث الخاصة:' : 'Personal Research Note:'}
        </Text>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <Input.TextArea
            rows={2}
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            placeholder={
              isArabic
                ? 'أضف ملاحظاتك أو نقاط الضعف أو الأفكار المستقبلية حول هذه الورقة...'
                : 'Add your notes, methodology critiques, or follow-up ideas for this paper...'
            }
            style={{ fontSize: 12, flex: 1 }}
          />
          <Button
            size="small"
            type={hasUnsavedNote ? 'primary' : 'default'}
            icon={<SaveOutlined />}
            disabled={!hasUnsavedNote}
            onClick={() => onUpdatePaper(paper.id, { userNote: noteDraft.trim() })}
            style={
              hasUnsavedNote
                ? { background: '#3C5245', borderColor: '#3C5245' }
                : undefined
            }
          >
            {isArabic ? 'حفظ' : 'Save note'}
          </Button>
        </div>
      </div>
    </Card>
  );
};

export const RagMemoryModal: React.FC<RagMemoryModalProps> = ({
  open,
  onClose,
  papers,
  language = 'en',
  onUpdatePaper,
  onDeletePaper,
  onClearAll,
  onExport,
  onImport,
  onRunPlanning,
}) => {
  const isArabic = language === 'ar';
  const [searchTerm, setSearchTerm] = useState('');
  const importInputRef = useRef<HTMLInputElement>(null);

  const filteredPapers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return papers;
    return papers.filter((p) => {
      const haystack = [
        p.title,
        p.topic || '',
        p.tags.join(' '),
        p.authors.join(' '),
        p.abstract || '',
        p.userNote || '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [papers, searchTerm]);

  const handleImportChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImport(file);
      e.target.value = '';
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={
        <Button onClick={onClose}>
          {isArabic ? 'إغلاق' : 'Close'}
        </Button>
      }
      width={760}
      style={{ maxWidth: '95vw', top: 20 }}
      destroyOnHidden
      className="compact-modal"
      title={
        <div
          dir={isArabic ? 'rtl' : 'ltr'}
          style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
        >
          <DatabaseOutlined style={{ color: '#3C5245', fontSize: 18 }} />
          <Title level={5} style={{ margin: 0, fontSize: 15 }}>
            {isArabic ? 'ذاكرة البحث الشخصية (RAG Memory)' : 'Personal RAG Research Library'}
          </Title>
          <Tag
            style={{
              margin: 0,
              borderRadius: 9999,
              background: '#E8F5E9',
              color: '#1B5E20',
              border: '1px solid #A5D6A7',
              fontWeight: 700,
            }}
          >
            {isArabic ? `${papers.length} ورقة محفوظة` : `${papers.length} saved`}
          </Tag>
        </div>
      }
    >
      <div dir={isArabic ? 'rtl' : 'ltr'} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Privacy Note */}
        <Alert
          type="success"
          showIcon
          icon={<LockOutlined style={{ color: '#3C5245' }} />}
          style={{
            background: '#F2F6F3',
            borderColor: '#C8DACF',
            padding: '7px 12px',
          }}
          message={
            <Text style={{ fontSize: 12, color: '#2D4536', fontWeight: 500 }}>
              {isArabic
                ? 'محفوظة بشكل خاص في متصفحك فقط — معزولة لكل جلسة ولا يتم مشاركتها بين المستخدمين.'
                : 'Saved privately in this browser — isolated per session and never shared across users.'}
            </Text>
          }
        />

        {/* Future Planning Action Buttons */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            padding: '10px 12px',
            borderRadius: 12,
            background: 'linear-gradient(135deg, #F2F7F4 0%, #E7F0EA 100%)',
            border: '1px solid #C8DACF',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <Text strong style={{ fontSize: 12.5, color: '#2D4536' }}>
            {isArabic
              ? 'التخطيط البحثي المستقبلي بناءً على مكتبتك:'
              : 'Future Planning from Saved Library:'}
          </Text>
          <Space wrap size={8}>
            <Button
              type="primary"
              size="small"
              icon={<RocketOutlined />}
              disabled={papers.length === 0}
              onClick={() => onRunPlanning('plan')}
              style={{
                background: papers.length > 0 ? '#3C5245' : undefined,
                borderColor: papers.length > 0 ? '#3C5245' : undefined,
                fontWeight: 600,
              }}
            >
              {isArabic ? 'إنشاء خطة بحث مستقبلية' : 'Generate Future Research Plan'}
            </Button>
            <Button
              size="small"
              icon={<ExperimentOutlined />}
              disabled={papers.length === 0}
              onClick={() => onRunPlanning('gaps')}
              style={{
                borderColor: '#526D5C',
                color: papers.length > 0 ? '#3C5245' : undefined,
                fontWeight: 600,
              }}
            >
              {isArabic ? 'مقارنة الأوراق والفجوات البحثية' : 'Compare Papers & Find Gaps'}
            </Button>
          </Space>
        </div>

        {/* Search + Export / Import / Clear All Toolbar */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#7A8D80' }} />}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={
              isArabic
                ? 'ابحث بالعنوان، الموضوع، الوسوم، المؤلفين، الملخص، أو الملاحظات...'
                : 'Search by title, topic, tags, authors, abstract, or notes...'
            }
            style={{ flex: '1 1 260px' }}
          />

          <Space wrap size={6}>
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={handleImportChange}
            />
            <Button
              size="small"
              icon={<DownloadOutlined />}
              disabled={papers.length === 0}
              onClick={onExport}
            >
              {isArabic ? 'تصدير JSON' : 'Export JSON'}
            </Button>
            <Button
              size="small"
              icon={<UploadOutlined />}
              onClick={() => importInputRef.current?.click()}
            >
              {isArabic ? 'استيراد JSON' : 'Import JSON'}
            </Button>
            <Popconfirm
              title={
                isArabic
                  ? 'مسح جميع الأوراق المحفوظة في ذاكرة البحث؟'
                  : 'Clear all saved papers from RAG Memory?'
              }
              onConfirm={onClearAll}
              okText={isArabic ? 'مسح الكل' : 'Clear All'}
              cancelText={isArabic ? 'إلغاء' : 'Cancel'}
              okButtonProps={{ danger: true }}
              disabled={papers.length === 0}
            >
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                disabled={papers.length === 0}
              >
                {isArabic ? 'مسح الكل' : 'Clear All'}
              </Button>
            </Popconfirm>
          </Space>
        </div>

        {/* Papers List */}
        <div
          style={{
            maxHeight: '52vh',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            paddingInlineEnd: 2,
          }}
        >
          {papers.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <div style={{ maxWidth: 420, margin: '0 auto', fontSize: 12.5 }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>
                    {isArabic
                      ? 'لا توجد أوراق بحثية محفوظة بعد'
                      : 'No papers saved in your RAG Memory yet'}
                  </div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {isArabic
                      ? 'اضغط على زر "حفظ في الذاكرة" أسفل أي ورقة في بطاقات الأدلة، أو فعّل الحفظ التلقائي من الإعدادات.'
                      : 'Click "Save to RAG" on any evidence card, or enable Auto-Save in Settings.'}
                  </Text>
                </div>
              }
            />
          ) : filteredPapers.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                isArabic
                  ? 'لم يتم العثور على أوراق مطابقة لبحثك'
                  : 'No saved papers match your search filter'
              }
            />
          ) : (
            filteredPapers.map((paper) => (
              <RagPaperCard
                key={`${paper.id}-${paper.userNote ?? ''}`}
                paper={paper}
                isArabic={isArabic}
                onUpdatePaper={onUpdatePaper}
                onDeletePaper={onDeletePaper}
              />
            ))
          )}
        </div>
      </div>
    </Modal>
  );
};
