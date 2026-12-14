import React, { useEffect, useMemo, useState } from 'react';
import { Button, Radio, Segmented, Space, Tour } from 'antd';
import type { TourStepProps } from 'antd';
import type { ExpertiseLevel } from '../types';

const STORAGE_KEY = 'pp_onboarding_done_v1';

export function isOnboardingDone(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return true;
  }
}

function markOnboardingDone() {
  try {
    localStorage.setItem(STORAGE_KEY, '1');
  } catch {
    // ignore: the tour simply shows again next time
  }
}

interface OnboardingTourProps {
  open: boolean;
  onClose: () => void;
  language: 'en' | 'ar';
  expertiseLevel: ExpertiseLevel;
  onChooseProfile: (level: ExpertiseLevel) => void;
  onChooseLanguage: (lang: 'en' | 'ar') => void;
  /** Sends the one-click sample question so later steps have an answer to point at. */
  onRunSample: () => void;
}

interface StepDef {
  key: string;
  targetId?: string;
  title: { en: string; ar: string };
  body: { en: string; ar: string };
  /** Shown when the target is not on screen yet (for example before the first answer). */
  waiting?: { en: string; ar: string };
}

const AFTER_ANSWER = {
  en: 'This appears under an answer. Run the sample question to see it.',
  ar: 'يظهر هذا تحت الإجابة. جرّب السؤال التجريبي لتراه.',
};

const STEP_DEFS: StepDef[] = [
  {
    key: 'welcome',
    title: { en: 'Welcome to Proof Point', ar: 'أهلًا بك في Proof Point' },
    body: {
      en: 'I answer research questions from published papers and show you where each statement comes from. Pick how you like answers explained; you can change it later in Settings.',
      ar: 'أجيب عن الأسئلة البحثية من أوراق منشورة وأوضح لك مصدر كل عبارة. اختر طريقة الشرح التي تناسبك، ويمكنك تغييرها لاحقًا من الإعدادات.',
    },
  },
  {
    key: 'input',
    targetId: 'chat-input',
    title: { en: 'Ask a research question', ar: 'اكتب سؤالك البحثي' },
    body: {
      en: 'Type in English or Arabic. Specific questions (a field, years, a method) get better papers.',
      ar: 'اكتب بالعربية أو الإنجليزية. الأسئلة المحددة (مجال، سنوات، طريقة) تجلب أوراقًا أفضل.',
    },
  },
  {
    key: 'sample',
    targetId: 'sample-query-btn',
    title: { en: 'Try a sample question', ar: 'جرّب سؤالًا تجريبيًا' },
    body: {
      en: 'Press "Run sample" and I will ask one for you, so the next steps can show you a real answer.',
      ar: 'اضغط "شغّل المثال" وسأرسل سؤالًا نيابة عنك، لتعرض الخطوات التالية إجابة حقيقية.',
    },
  },
  {
    key: 'evidence',
    targetId: 'evidence-trigger-first',
    title: { en: 'Open the evidence', ar: 'افتح الأدلة' },
    body: {
      en: 'Each statement in the answer has its papers here, with the sentence from the abstract that is closest to it.',
      ar: 'لكل عبارة في الإجابة أوراقها هنا، مع أقرب جملة لها من ملخص الورقة.',
    },
    waiting: AFTER_ANSWER,
  },
  {
    key: 'labels',
    targetId: 'label-legend',
    title: { en: 'What the labels mean', ar: 'معنى التصنيفات' },
    body: {
      en: 'Green is supported by a paper. Yellow is my interpretation, blue is my recommendation, red is an unverified idea, and grey is a related paper only.',
      ar: 'الأخضر تدعمه ورقة. الأصفر تفسيري، الأزرق توصيتي، الأحمر فكرة غير متحقق منها، والرمادي ورقة ذات صلة فقط.',
    },
    waiting: AFTER_ANSWER,
  },
  {
    key: 'score',
    targetId: 'relevance-score-first',
    title: { en: 'How close each paper is', ar: 'مدى قرب كل ورقة' },
    body: {
      en: 'The relevance score (0 to 1) combines meaning match, the key terms found and the title. When papers score low, I tell you I am not sure.',
      ar: 'درجة الصلة (من 0 إلى 1) تجمع تطابق المعنى والكلمات الأساسية والعنوان. عندما تكون الدرجات منخفضة أخبرك أنني لست متأكدًا.',
    },
    waiting: AFTER_ANSWER,
  },
  {
    key: 'save',
    targetId: 'save-paper-first',
    title: { en: 'Save papers you want to read', ar: 'احفظ الأوراق التي تريد قراءتها' },
    body: {
      en: 'Saved papers go to your reading list. You can also flag a paper that does not support a statement, and I will leave it out next time.',
      ar: 'الأوراق المحفوظة تذهب إلى قائمة القراءة. ويمكنك الإشارة إلى ورقة لا تدعم عبارة، وسأستبعدها في المرة القادمة.',
    },
    waiting: AFTER_ANSWER,
  },
  {
    key: 'reading-list',
    targetId: 'reading-list-btn',
    title: { en: 'Your reading list', ar: 'قائمة القراءة' },
    body: {
      en: 'Track what you have read and turn selected papers into a research paper draft with live preview and PDF, Word or LaTeX export.',
      ar: 'تابع ما قرأته وحوّل الأوراق المختارة إلى مسودة ورقة بحثية مع معاينة مباشرة وتصدير PDF أو Word أو LaTeX.',
    },
    waiting: {
      en: 'Open the sidebar to see the reading list.',
      ar: 'افتح القائمة الجانبية لترى قائمة القراءة.',
    },
  },
  {
    key: 'librarian',
    targetId: 'librarian-btn',
    title: { en: 'Talk to a librarian', ar: 'تحدث مع أمين المكتبة' },
    body: {
      en: 'For a thesis or anything important, a university librarian can check the sources with you.',
      ar: 'للرسالة العلمية أو أي أمر مهم، يمكن لأمين مكتبة الجامعة مراجعة المصادر معك.',
    },
  },
];

const PROFILES: Array<{ value: ExpertiseLevel; en: string; ar: string }> = [
  { value: 'beginner', en: 'Guided: explain simply', ar: 'مبسّط: اشرح ببساطة' },
  { value: 'intermediate', en: 'Standard', ar: 'عادي' },
  { value: 'advanced', en: 'Expert: technical detail', ar: 'متخصص: تفاصيل تقنية' },
];

export const OnboardingTour: React.FC<OnboardingTourProps> = ({
  open,
  onClose,
  language,
  expertiseLevel,
  onChooseProfile,
  onChooseLanguage,
  onRunSample,
}) => {
  const [current, setCurrent] = useState(0);
  // Re-check which targets are on screen while the tour is open (answers arrive later).
  const [, setTick] = useState(0);
  const isAr = language === 'ar';
  const lang = isAr ? 'ar' : 'en';

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setTick((t) => t + 1), 700);
    return () => window.clearInterval(timer);
  }, [open]);

  const finish = () => {
    markOnboardingDone();
    setCurrent(0);
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        markOnboardingDone();
        setCurrent(0);
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const presence = STEP_DEFS.map((d) => (d.targetId ? Boolean(document.getElementById(d.targetId)) : true));

  const steps: TourStepProps[] = STEP_DEFS.map((def, idx) => {
    const present = presence[idx];
    const description = (
      <div dir={isAr ? 'rtl' : 'ltr'}>
        <p style={{ margin: '0 0 8px' }}>{def.body[lang]}</p>
        {!present && def.waiting && (
          <p style={{ margin: '0 0 8px', fontStyle: 'italic', opacity: 0.8 }}>{def.waiting[lang]}</p>
        )}
        {def.key === 'welcome' && (
          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            <div>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{isAr ? 'اللغة' : 'Language'}</div>
              <Segmented
                value={lang}
                onChange={(v) => onChooseLanguage(v as 'en' | 'ar')}
                options={[
                  { label: 'English', value: 'en' },
                  { label: 'العربية', value: 'ar' },
                ]}
              />
            </div>
            <div>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                {isAr ? 'كيف تفضّل الشرح؟' : 'How should I explain things?'}
              </div>
              <Radio.Group
                value={expertiseLevel}
                onChange={(e) => onChooseProfile(e.target.value)}
                aria-label={isAr ? 'ملف القراءة' : 'Reading profile'}
              >
                <Space direction="vertical" size={4}>
                  {PROFILES.map((p) => (
                    <Radio key={p.value} value={p.value}>
                      {p[lang]}
                    </Radio>
                  ))}
                </Space>
              </Radio.Group>
            </div>
          </Space>
        )}
      </div>
    );

    const step: TourStepProps = {
      title: def.title[lang],
      description,
      target: def.targetId && present ? () => document.getElementById(def.targetId as string) as HTMLElement : null,
    };
    if (def.key === 'sample' && present) {
      step.nextButtonProps = {
        children: isAr ? 'شغّل المثال' : 'Run sample',
        onClick: () => onRunSample(),
      };
    }
    return step;
  });

  const announcement = useMemo(
    () =>
      open
        ? isAr
          ? `الخطوة ${current + 1} من ${STEP_DEFS.length}: ${STEP_DEFS[current]?.title.ar ?? ''}`
          : `Step ${current + 1} of ${STEP_DEFS.length}: ${STEP_DEFS[current]?.title.en ?? ''}`
        : '',
    [open, current, isAr]
  );

  return (
    <>
      <div
        aria-live="polite"
        style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}
      >
        {announcement}
      </div>
      <Tour
        open={open}
        current={current}
        onChange={setCurrent}
        onClose={finish}
        onFinish={finish}
        steps={steps}
        keyboard
        actionsRender={(origin, { current: cur, total }) => (
          <>
            {cur < total - 1 && (
              <Button size="small" type="text" onClick={finish}>
                {isAr ? 'تخطَّ الجولة' : 'Skip tour'}
              </Button>
            )}
            {origin}
          </>
        )}
      />
    </>
  );
};

export default OnboardingTour;
