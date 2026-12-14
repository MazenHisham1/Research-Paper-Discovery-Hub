import React, { useMemo, useState } from 'react';
import { Drawer, Input, Select, Checkbox, Button, Tag, Typography, Empty, Tooltip, Alert, Space, message } from 'antd';
import {
  BookOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  FileTextOutlined,
  LinkOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import type { RagPaper, ReadingStatus } from '../types';
import { formatApa, normalizeDoi, doiUrl, papersToBibtex, papersToCsv } from '../utils/citations';
import { downloadText } from '../utils/paperExport';
import { MAX_BRIEF_PAPERS } from '../services/briefApi';

const { Text } = Typography;

type ReadingListPatch = Partial<Pick<RagPaper, 'saved' | 'status' | 'flagged' | 'userNote' | 'tags'>>;

export interface ReadingListDrawerProps {
  open: boolean;
  onClose: () => void;
  language: 'en' | 'ar';
  isDarkMode: boolean;
  /** All papers loaded by the parent; only `saved === true` ones are shown. */
  papers: RagPaper[];
  onUpdate: (id: string, patch: ReadingListPatch) => void | Promise<unknown>;
  /** Remove from the reading list (parent sets saved: false). */
  onRemove: (id: string) => void | Promise<unknown>;
  onBuildPaper: (selected: RagPaper[]) => void;
}

type StatusFilter = 'all' | ReadingStatus;

const STATUS_LABELS: Record<ReadingStatus, { en: string; ar: string; color: string }> = {
  to_read: { en: 'To read', ar: 'للقراءة', color: 'default' },
  read: { en: 'Read', ar: 'تمت القراءة', color: 'blue' },
  use_in_paper: { en: 'Use in paper', ar: 'للاستخدام في الورقة', color: 'green' },
};

const STATUS_ORDER: ReadingStatus[] = ['to_read', 'read', 'use_in_paper'];

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function authorsLine(authors: string[], isArabic: boolean): string {
  const list = (authors || []).filter(Boolean);
  if (list.length === 0) return isArabic ? 'مؤلفون غير مذكورين' : 'Unknown authors';
  if (list.length <= 3) return list.join(', ');
  return `${list.slice(0, 3).join(', ')}${isArabic ? ' وآخرون' : ', et al.'}`;
}

const ReadingListDrawer: React.FC<ReadingListDrawerProps> = ({
  open,
  onClose,
  language,
  isDarkMode,
  papers,
  onUpdate,
  onRemove,
  onBuildPaper,
}) => {
  const isArabic = language === 'ar';
  const dir = isArabic ? 'rtl' : 'ltr';
  const t = (en: string, ar: string) => (isArabic ? ar : en);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const savedPapers = useMemo(
    () => papers.filter((p) => p.saved === true).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0)),
    [papers]
  );

  const visiblePapers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return savedPapers.filter((p) => {
      const status = p.status ?? 'to_read';
      if (statusFilter !== 'all' && status !== statusFilter) return false;
      if (q && !(p.title || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [savedPapers, search, statusFilter]);

  // Only count selections that still exist on the reading list.
  const selectedPapers = useMemo(
    () => savedPapers.filter((p) => selectedIds.has(p.id)),
    [savedPapers, selectedIds]
  );
  const selectedCount = selectedPapers.length;
  const visibleSelected = visiblePapers.filter((p) => selectedIds.has(p.id)).length;
  const allVisibleSelected = visiblePapers.length > 0 && visibleSelected === visiblePapers.length;
  const tooMany = selectedCount > MAX_BRIEF_PAPERS;

  const toggleOne = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleAllVisible = (checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const p of visiblePapers) {
        if (checked) next.add(p.id);
        else next.delete(p.id);
      }
      return next;
    });
  };

  const exportTarget = selectedCount > 0 ? selectedPapers : visiblePapers;

  const handleExportBibtex = () => {
    if (!exportTarget.length) return;
    downloadText('reading-list.bib', papersToBibtex(exportTarget), 'application/x-bibtex');
    message.success(t(`Exported ${exportTarget.length} BibTeX entries`, `تم تصدير ${exportTarget.length} مرجع BibTeX`));
  };

  const handleExportCsv = () => {
    if (!exportTarget.length) return;
    downloadText('reading-list.csv', papersToCsv(exportTarget), 'text/csv');
    message.success(t(`Exported ${exportTarget.length} papers to CSV`, `تم تصدير ${exportTarget.length} ورقة إلى CSV`));
  };

  const handleCopyCitation = async (paper: RagPaper) => {
    const ok = await copyToClipboard(formatApa(paper));
    if (ok) message.success(t('APA citation copied', 'تم نسخ المرجع بصيغة APA'));
    else message.error(t('Could not copy to the clipboard', 'تعذر النسخ إلى الحافظة'));
  };

  const handleRemove = (paper: RagPaper) => {
    setSelectedIds((prev) => {
      if (!prev.has(paper.id)) return prev;
      const next = new Set(prev);
      next.delete(paper.id);
      return next;
    });
    void onRemove(paper.id);
  };

  const handleBuild = () => {
    if (selectedCount === 0 || tooMany) return;
    onBuildPaper(selectedPapers);
  };

  const cardBg = isDarkMode ? '#1B2A21' : '#FFFFFF';
  const cardBorder = isDarkMode ? 'rgba(168, 196, 177, 0.25)' : 'var(--sage-200)';
  const subtleBg = isDarkMode ? 'rgba(168, 196, 177, 0.08)' : 'var(--sage-50)';

  const statusOptions = STATUS_ORDER.map((s) => ({ value: s, label: isArabic ? STATUS_LABELS[s].ar : STATUS_LABELS[s].en }));

  return (
    <Drawer
      open={open}
      onClose={onClose}
      placement={isArabic ? 'left' : 'right'}
      size="min(600px, 100vw)"
      destroyOnHidden={false}
      title={
        <span dir={dir} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <BookOutlined aria-hidden="true" />
          <span id="reading-list-title">
            {t('Reading list', 'قائمة القراءة')} ({savedPapers.length})
          </span>
        </span>
      }
      closable={{ 'aria-label': t('Close reading list', 'إغلاق قائمة القراءة') }}
      aria-labelledby="reading-list-title"
      styles={{ body: { padding: 16 } }}
    >
      <div id="reading-list-drawer" dir={dir} lang={language} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Text type="secondary" style={{ fontSize: 12.5 }}>
          {t(
            'Papers you chose to keep. Copy citations, add notes, and build a paper from the ones you select.',
            'الأوراق التي اخترت الاحتفاظ بها. انسخ المراجع، وأضف ملاحظاتك، وابنِ ورقة بحثية من الأوراق التي تحددها.'
          )}
        </Text>

        {/* Filters */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="search">
          <Input
            allowClear
            prefix={<SearchOutlined aria-hidden="true" />}
            placeholder={t('Search by title', 'ابحث بالعنوان')}
            aria-label={t('Search reading list by title', 'ابحث في قائمة القراءة بالعنوان')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ flex: '1 1 220px', minWidth: 0 }}
          />
          <Select<StatusFilter>
            value={statusFilter}
            onChange={setStatusFilter}
            aria-label={t('Filter by status', 'تصفية حسب الحالة')}
            style={{ flex: '0 0 180px' }}
            options={[{ value: 'all', label: t('All statuses', 'كل الحالات') }, ...statusOptions]}
          />
        </div>

        {/* Bulk actions */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            padding: '8px 10px',
            borderRadius: 10,
            background: subtleBg,
            border: `1px solid ${cardBorder}`,
          }}
        >
          <Checkbox
            checked={allVisibleSelected}
            indeterminate={visibleSelected > 0 && !allVisibleSelected}
            disabled={visiblePapers.length === 0}
            onChange={(e) => toggleAllVisible(e.target.checked)}
            aria-label={t('Select all shown papers', 'تحديد كل الأوراق المعروضة')}
          >
            {t('Select all', 'تحديد الكل')}
          </Checkbox>
          <span style={{ flex: 1 }} />
          <Tooltip
            title={
              selectedCount > 0
                ? t('Exports the selected papers', 'يصدّر الأوراق المحددة')
                : t('Exports the papers shown', 'يصدّر الأوراق المعروضة')
            }
          >
            <Button
              size="small"
              icon={<DownloadOutlined aria-hidden="true" />}
              onClick={handleExportBibtex}
              disabled={exportTarget.length === 0}
            >
              {t('Export BibTeX', 'تصدير BibTeX')}
            </Button>
          </Tooltip>
          <Tooltip
            title={
              selectedCount > 0
                ? t('Exports the selected papers', 'يصدّر الأوراق المحددة')
                : t('Exports the papers shown', 'يصدّر الأوراق المعروضة')
            }
          >
            <Button
              size="small"
              icon={<DownloadOutlined aria-hidden="true" />}
              onClick={handleExportCsv}
              disabled={exportTarget.length === 0}
            >
              {t('Export CSV', 'تصدير CSV')}
            </Button>
          </Tooltip>
          <Button
            id="build-paper-btn"
            type="primary"
            size="small"
            icon={<FileTextOutlined aria-hidden="true" />}
            onClick={handleBuild}
            disabled={selectedCount === 0 || tooMany}
          >
            {t(`Build paper from selected (${selectedCount})`, `ابنِ ورقة من المحدد (${selectedCount})`)}
          </Button>
        </div>

        {selectedCount === 0 && savedPapers.length > 0 && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t(
              'Tick the papers you want to use, or press "Select all", then build a paper.',
              'حدد الأوراق التي تريد استخدامها، أو اضغط "تحديد الكل"، ثم ابنِ الورقة.'
            )}
          </Text>
        )}

        {tooMany && (
          <Alert
            type="warning"
            showIcon
            title={t(
              `A paper can use at most ${MAX_BRIEF_PAPERS} papers. Unselect ${selectedCount - MAX_BRIEF_PAPERS} to continue.`,
              `يمكن استخدام ${MAX_BRIEF_PAPERS} ورقة كحد أقصى. ألغِ تحديد ${selectedCount - MAX_BRIEF_PAPERS} للمتابعة.`
            )}
          />
        )}

        {/* List */}
        {savedPapers.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span style={{ fontSize: 13 }}>
                {t(
                  'Your reading list is empty. Press the bookmark "Save" button on any evidence card to add a paper here.',
                  'قائمة القراءة فارغة. اضغط زر "حفظ" (علامة الكتاب) على أي بطاقة دليل لإضافة الورقة هنا.'
                )}
              </span>
            }
          />
        ) : visiblePapers.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t('No papers match these filters.', 'لا توجد أوراق تطابق هذه الفلاتر.')}
          />
        ) : (
          <ul
            aria-label={t('Saved papers', 'الأوراق المحفوظة')}
            style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            {visiblePapers.map((paper) => {
              const status: ReadingStatus = paper.status ?? 'to_read';
              const doi = normalizeDoi(paper.doi);
              const link = /^https?:\/\//i.test(paper.paperLink || '') ? paper.paperLink : doiUrl(paper.doi);
              const provenance = paper.savedFrom?.claimText || paper.savedFrom?.question;
              const checked = selectedIds.has(paper.id);
              const titleId = `rl-title-${paper.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
              return (
                <li
                  key={paper.id}
                  aria-labelledby={titleId}
                  style={{
                    background: cardBg,
                    border: `1px solid ${checked ? 'var(--sage-500)' : cardBorder}`,
                    borderRadius: 14,
                    padding: 12,
                    boxShadow: isDarkMode ? 'none' : 'var(--shadow-elevation-1)',
                  }}
                >
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                    <Checkbox
                      checked={checked}
                      onChange={(e) => toggleOne(paper.id, e.target.checked)}
                      aria-label={t(`Select "${paper.title}"`, `تحديد "${paper.title}"`)}
                      style={{ marginTop: 3 }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div id={titleId} style={{ fontWeight: 600, fontSize: 14, lineHeight: 1.4 }} dir="auto">
                        {link ? (
                          <a href={link} target="_blank" rel="noopener noreferrer">
                            {paper.title || t('Untitled paper', 'ورقة بلا عنوان')}
                          </a>
                        ) : (
                          paper.title || t('Untitled paper', 'ورقة بلا عنوان')
                        )}
                      </div>
                      <Text type="secondary" style={{ fontSize: 12.5, display: 'block' }} dir="auto">
                        {authorsLine(paper.authors, isArabic)}
                        {' · '}
                        {paper.publicationYear || t('n.d.', 'بدون تاريخ')}
                        {paper.journal ? ` · ${paper.journal}` : ''}
                      </Text>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                        {doi && (
                          <Tag color="blue" style={{ margin: 0 }}>
                            <a
                              href={doiUrl(doi)}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={t(`Open DOI ${doi} in a new tab`, `فتح DOI ${doi} في تبويب جديد`)}
                            >
                              <LinkOutlined aria-hidden="true" /> DOI: {doi}
                            </a>
                          </Tag>
                        )}
                        {typeof paper.relevance === 'number' && (
                          <Tag style={{ margin: 0 }}>
                            {t('Relevance', 'الصلة')} {paper.relevance.toFixed(2)}
                          </Tag>
                        )}
                        <Tag color={STATUS_LABELS[status].color} style={{ margin: 0 }}>
                          {isArabic ? STATUS_LABELS[status].ar : STATUS_LABELS[status].en}
                        </Tag>
                      </div>

                      {provenance && (
                        <div
                          style={{
                            marginTop: 8,
                            fontSize: 12.5,
                            padding: '6px 10px',
                            borderRadius: 8,
                            background: subtleBg,
                            borderInlineStart: '3px solid var(--sage-500)',
                          }}
                        >
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {paper.savedFrom?.claimText ? t('Saved from claim: ', 'محفوظة من الادعاء: ') : t('Saved from question: ', 'محفوظة من السؤال: ')}
                          </Text>
                          <span dir="auto">{provenance}</span>
                        </div>
                      )}

                      <Input.TextArea
                        key={`${paper.id}:${paper.userNote ?? ''}`}
                        defaultValue={paper.userNote ?? ''}
                        placeholder={t('Your note (saved when you leave the box)', 'ملاحظتك (تُحفظ عند الخروج من الحقل)')}
                        aria-label={t(`Note for "${paper.title}"`, `ملاحظة على "${paper.title}"`)}
                        autoSize={{ minRows: 1, maxRows: 6 }}
                        maxLength={2000}
                        dir="auto"
                        style={{ marginTop: 8, fontSize: 13 }}
                        onBlur={(e) => {
                          const value = e.target.value;
                          if (value !== (paper.userNote ?? '')) {
                            void onUpdate(paper.id, { userNote: value });
                          }
                        }}
                      />

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                        <Select<ReadingStatus>
                          size="small"
                          value={status}
                          onChange={(value) => void onUpdate(paper.id, { status: value })}
                          options={statusOptions}
                          aria-label={t(`Status of "${paper.title}"`, `حالة "${paper.title}"`)}
                          style={{ minWidth: 150 }}
                        />
                        <span style={{ flex: 1 }} />
                        <Space size={4}>
                          <Button
                            size="small"
                            icon={<CopyOutlined aria-hidden="true" />}
                            onClick={() => void handleCopyCitation(paper)}
                            aria-label={t(`Copy APA citation for "${paper.title}"`, `نسخ مرجع APA لـ "${paper.title}"`)}
                          >
                            {t('Copy citation', 'نسخ المرجع')}
                          </Button>
                          <Tooltip title={t('Remove from reading list', 'إزالة من قائمة القراءة')}>
                            <Button
                              size="small"
                              danger
                              icon={<DeleteOutlined aria-hidden="true" />}
                              onClick={() => handleRemove(paper)}
                              aria-label={t(`Remove "${paper.title}" from reading list`, `إزالة "${paper.title}" من قائمة القراءة`)}
                            />
                          </Tooltip>
                        </Space>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Drawer>
  );
};

export default ReadingListDrawer;
