import React, { useState, useEffect } from 'react';
import {
  Modal,
  Form,
  Input,
  InputNumber,
  Select,
  Button,
  Space,
  message,
  Tag,
  Switch,
  Radio,
  Tabs,
} from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  SyncOutlined,
  ExperimentOutlined,
  RocketOutlined,
  KeyOutlined,
  CloudServerOutlined,
  RobotOutlined,
  BookOutlined,
} from '@ant-design/icons';
import type { AppSettings, AIModelInfo, UserPreferences } from '../types';
import {
  checkBackendHealth,
  getAvailableModels,
  getModelThinkingCapabilities,
} from '../services/api';
import { DEFAULT_USER_PREFERENCES } from '../services/ragStorage';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onSave: (newSettings: AppSettings) => void;
  userPreferences?: UserPreferences;
  onSavePreferences?: (prefs: UserPreferences) => void;
  onRestartTour?: () => void;
}

type SettingsFormValues = AppSettings & UserPreferences;

interface SettingsModalContentProps {
  onClose: () => void;
  settings: AppSettings;
  onSave: (newSettings: AppSettings) => void;
  userPreferences?: UserPreferences;
  onSavePreferences?: (prefs: UserPreferences) => void;
  onRestartTour?: () => void;
}

const SettingsModalContent: React.FC<SettingsModalContentProps> = ({
  onClose,
  settings,
  onSave,
  userPreferences,
  onSavePreferences,
  onRestartTour,
}) => {
  const isArabic = settings.language === 'ar';
  const initialProvider: 'openrouter' | 'gemini' =
    settings.provider || (settings.geminiModel?.startsWith('gemini') ? 'gemini' : 'openrouter');

  const [form] = Form.useForm<SettingsFormValues>();
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<'success' | 'failed' | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [openRouterModels, setOpenRouterModels] = useState<AIModelInfo[]>([]);
  const [geminiModels, setGeminiModels] = useState<AIModelInfo[]>([]);
  const [openRouterConnected, setOpenRouterConnected] = useState<boolean>(true);
  const [activeProvider, setActiveProvider] = useState<'openrouter' | 'gemini'>(initialProvider);

  const mergedPrefs: UserPreferences = {
    ...DEFAULT_USER_PREFERENCES,
    ...(userPreferences || {}),
  };

  const allKnownModels = [...openRouterModels, ...geminiModels];

  const renderModelOption = (m: { id: string; name?: string }) => {
    const caps = getModelThinkingCapabilities(m.id, allKnownModels);
    const displayName = m.name || m.id;
    return (
      <Select.Option key={m.id} value={m.id} label={displayName}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            width: '100%',
          }}
        >
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
            }}
          >
            {displayName}
          </span>
          <Tag
            style={{
              margin: 0,
              fontSize: 10.5,
              borderRadius: 9999,
              flexShrink: 0,
              background: caps.supportsThinking ? '#E8F5E9' : '#F3F4F6',
              color: caps.supportsThinking ? '#1B5E20' : '#4B5563',
              border: caps.supportsThinking ? '1px solid #A5D6A7' : '1px solid #D1D5DB',
            }}
          >
            {caps.supportsThinking
              ? (isArabic ? '🧠 يدعم التفكير' : '🧠 Reasoning')
              : (isArabic ? '⚡ سريع / بدون تفكير' : '⚡ Fast / No Think')}
          </Tag>
        </div>
      </Select.Option>
    );
  };

  useEffect(() => {
    let cancelled = false;
    getAvailableModels(settings.backendUrl, false)
      .then((res) => {
        if (cancelled || !res) return;
        if (res.openRouterModels?.length) {
          setOpenRouterModels(res.openRouterModels);
        }
        if (res.geminiModels?.length) {
          setGeminiModels(res.geminiModels);
        }
        setOpenRouterConnected(res.openRouterConnected);
      })
      .catch(() => {
        // ignore initial model fetch failures
      });
    return () => {
      cancelled = true;
    };
  }, [settings.backendUrl]);

  const fetchModels = async (refresh: boolean = false) => {
    const currentUrl = form.getFieldValue('backendUrl') || settings.backendUrl;
    setFetchingModels(true);
    try {
      const res = await getAvailableModels(currentUrl, refresh);
      if (res) {
        if (res.openRouterModels?.length) {
          setOpenRouterModels(res.openRouterModels);
        }
        if (res.geminiModels?.length) {
          setGeminiModels(res.geminiModels);
        }
        setOpenRouterConnected(res.openRouterConnected);
        if (refresh) {
          message.success(
            isArabic
              ? `تم تحديث الموديلات بنجاح (${res.openRouterModels?.length || 0} موديل مجاني متاح)`
              : `Models refreshed (${res.openRouterModels?.length || 0} free models available)`
          );
        }
      }
    } catch {
      // ignore
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestConnection = async () => {
    const currentUrl = form.getFieldValue('backendUrl') || settings.backendUrl;
    setTesting(true);
    setTestResult(null);

    const isAlive = await checkBackendHealth(currentUrl);
    setTesting(false);

    if (isAlive) {
      setTestResult('success');
      message.success(
        isArabic ? 'خادم البحث المحلي متصل وجاهز!' : 'Backend server is connected and ready!'
      );
      void fetchModels(true);
    } else {
      setTestResult('failed');
      message.error(
        isArabic
          ? 'تعذر الاتصال بالخادم. يرجى التحقق من الرابط وعمل السيرفر.'
          : 'Failed to connect to backend. Please check the URL and server status.'
      );
    }
  };

  const handleProviderChange = (newProv: 'openrouter' | 'gemini') => {
    setActiveProvider(newProv);
    form.setFieldValue('provider', newProv);
  };

  const handleFinish = (values: SettingsFormValues) => {
    const chosenProvider = values.provider || activeProvider;
    const chosenModel =
      chosenProvider === 'openrouter'
        ? values.openRouterModel || 'openrouter/free'
        : values.geminiModel || 'gemini-2.5-flash';

    onSave({
      ...settings,
      backendUrl: values.backendUrl,
      language: values.language,
      useMockMode: Boolean(values.useMockMode),
      provider: chosenProvider,
      selectedModel: chosenModel,
      geminiModel: values.geminiModel,
      openRouterModel: values.openRouterModel,
      customApiKey: values.customApiKey,
      openRouterApiKey: values.openRouterApiKey,
    });

    if (onSavePreferences) {
      const parsedYear =
        typeof values.minPublicationYear === 'number' &&
        Number.isFinite(values.minPublicationYear)
          ? Math.floor(values.minPublicationYear)
          : undefined;

      onSavePreferences({
        enableRagMemory: true,
        autoSaveToRag: values.autoSaveToRag !== false,
        expertiseLevel: values.expertiseLevel || 'intermediate',
        simplifiedReading: Boolean(values.simplifiedReading),
        favoriteTopics: Array.isArray(values.favoriteTopics) ? values.favoriteTopics : [],
        preferredKeywords: Array.isArray(values.preferredKeywords) ? values.preferredKeywords : [],
        excludedKeywords: Array.isArray(values.excludedKeywords) ? values.excludedKeywords : [],
        minPublicationYear: parsedYear,
        researchGoal: typeof values.researchGoal === 'string' ? values.researchGoal.trim() : '',
      });
    }

    const providerLabel = chosenProvider === 'openrouter' ? 'OpenRouter' : 'Google Gemini';
    message.success(
      isArabic
        ? `تم حفظ الإعدادات وتفضيلات البحث بنجاح (المزود النشط: ${providerLabel})`
        : `Settings & research preferences saved (Active provider: ${providerLabel})`
    );
    onClose();
  };

  const aiProvidersTabContent = (
    <div>
      {/* Provider Switcher */}
      <Form.Item
        label={isArabic ? 'اختر مزود الذكاء الاصطناعي' : 'Select AI Provider'}
        name="provider"
        rules={[{ required: true }]}
      >
        <Radio.Group
          value={activeProvider}
          onChange={(e) => handleProviderChange(e.target.value)}
          buttonStyle="solid"
          style={{ width: '100%', display: 'flex' }}
        >
          <Radio.Button
            value="openrouter"
            style={{
              flex: 1,
              textAlign: 'center',
              fontWeight: 600,
              background: activeProvider === 'openrouter' ? '#3C5245' : undefined,
              borderColor: activeProvider === 'openrouter' ? '#3C5245' : undefined,
            }}
          >
            <RocketOutlined style={{ marginInlineEnd: 4 }} />
            {isArabic ? 'OpenRouter (مجاني)' : 'OpenRouter (Free)'}
          </Radio.Button>
          <Radio.Button
            value="gemini"
            style={{
              flex: 1,
              textAlign: 'center',
              fontWeight: 600,
              background: activeProvider === 'gemini' ? '#3C5245' : undefined,
              borderColor: activeProvider === 'gemini' ? '#3C5245' : undefined,
            }}
          >
            <RobotOutlined style={{ marginInlineEnd: 4 }} />
            {isArabic ? 'Google Gemini (رسمي)' : 'Google Gemini (Official)'}
          </Radio.Button>
        </Radio.Group>
      </Form.Item>

      {/* OpenRouter Model Selection */}
      {activeProvider === 'openrouter' && (
        <Form.Item
          label={
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                width: '100%',
              }}
            >
              <span>{isArabic ? 'موديل OpenRouter المجاني' : 'OpenRouter Free Model'}</span>
              <Button
                type="link"
                size="small"
                icon={<SyncOutlined spin={fetchingModels} />}
                onClick={() => fetchModels(true)}
                style={{ padding: 0, fontSize: '11px', height: 'auto' }}
              >
                {isArabic ? 'تحديث الموديلات' : 'Refresh Models'}
              </Button>
            </div>
          }
          name="openRouterModel"
          extra={
            isArabic
              ? 'موديلات مجانية تماماً وبدون أي تكلفة. اختر الموديل الأنسب أو دع الراوتر التلقائي يختار الأسرع.'
              : 'Completely free models. Choose a specific model or let the auto-router pick the fastest available.'
          }
        >
          <Select
            placeholder={isArabic ? 'اختر موديل OpenRouter' : 'Select OpenRouter model'}
            loading={fetchingModels}
            showSearch
            optionLabelProp="label"
            filterOption={(input, option) =>
              ((option?.label as string) || '').toLowerCase().includes(input.toLowerCase()) ||
              ((option?.value as string) || '').toLowerCase().includes(input.toLowerCase())
            }
          >
            {(openRouterModels.length > 0
              ? openRouterModels
              : [
                  {
                    id: 'openrouter/free',
                    name: '🚀 Free Models Auto-Router (Best Available Free Model)',
                  },
                  {
                    id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
                    name: '🧠 NVIDIA Nemotron 3 Nano Omni (Free Reasoning)',
                  },
                  {
                    id: 'liquid/lfm-3-1.7b:free',
                    name: '⚡ LiquidAI LFM3-1.7B (Ultra Fast Free)',
                  },
                  {
                    id: 'google/gemma-4-26b-a4b-it:free',
                    name: 'Google Gemma 4 26B A4B (Free)',
                  },
                  {
                    id: 'baidu/ernie-5.5-flash-preview:free',
                    name: 'Baidu ERNIE 5.5 Flash (Free)',
                  },
                  {
                    id: 'inclusionai/ling-3.2-flash:free',
                    name: 'inclusionAI Ling 3.2 Flash (Free)',
                  },
                  {
                    id: 'nvidia/nemotron-3.5-lightning:free',
                    name: 'NVIDIA Nemotron 3.5 Lightning (Free)',
                  },
                  {
                    id: 'nvidia/nemotron-3.5-super-vl:free',
                    name: 'NVIDIA Nemotron 3.5 Super VL (Free)',
                  },
                  {
                    id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
                    name: 'NVIDIA Nemotron 3 Ultra 550B (Free)',
                  },
                  { id: 'particle-ai/particle-1:free', name: 'Particle AI Particle-1 (Free)' },
                  { id: 'recursive/flint-v1.0:free', name: 'Recursive Flint v1.0 (Free)' },
                  { id: 'google/gemma-4-31b-it:free', name: 'Google Gemma 4 31B (Free)' },
                ]
            ).map(renderModelOption)}
          </Select>
        </Form.Item>
      )}

      {/* Google Gemini Model Selection */}
      {activeProvider === 'gemini' && (
        <Form.Item
          label={isArabic ? 'موديل Google Gemini' : 'Google Gemini Model'}
          name="geminiModel"
          extra={
            isArabic
              ? 'اختر إصدار Google Gemini (Flash, Lite, Pro, 2.5, إلخ)'
              : 'Select Google Gemini model version (Flash, Lite, Pro, 2.5, etc.)'
          }
        >
          <Select
            placeholder={isArabic ? 'اختر موديل Gemini' : 'Select Gemini model'}
            optionLabelProp="label"
          >
            {(geminiModels.length > 0
              ? geminiModels
              : [
                  {
                    id: 'gemini-2.5-flash',
                    name: '⚡ Gemini 2.5 Flash (Recommended - Ultra Fast & Accurate)',
                  },
                  { id: 'gemini-2.0-flash', name: '⚡ Gemini 2.0 Flash (Next-Gen Multimodal)' },
                  { id: 'gemini-2.0-flash-lite', name: '🪶 Gemini 2.0 Flash Lite (Lowest Latency)' },
                  { id: 'gemini-1.5-flash', name: '⚡ Gemini 1.5 Flash (Standard Fast)' },
                  { id: 'gemini-1.5-pro', name: '🧠 Gemini 1.5 Pro (Deep Reasoning & Analysis)' },
                  { id: 'gemini-3.8-flash', name: '🚀 Gemini 3.8 Flash (Experimental Preview)' },
                  { id: 'gemini-3.7-flash', name: '🚀 Gemini 3.7 Flash (Experimental Reasoning)' },
                  { id: 'gemini-3.5-flash', name: '🚀 Gemini 3.5 Flash (Experimental Preview)' },
                ]
            ).map(renderModelOption)}
          </Select>
        </Form.Item>
      )}

      {/* Preferred Language */}
      <Form.Item
        label={isArabic ? 'لغة الواجهة والإجابة المفضلة' : 'Preferred UI & Response Language'}
        name="language"
      >
        <Select
          options={[
            {
              label: isArabic ? 'تلقائي (بناءً على لغتك)' : 'Automatic (Detect from query)',
              value: 'auto',
            },
            { label: 'العربية (Arabic)', value: 'ar' },
            { label: 'English (الإنجليزية)', value: 'en' },
          ]}
        />
      </Form.Item>

      {/* API Key overrides based on provider */}
      {activeProvider === 'openrouter' ? (
        <Form.Item
          label={
            <Space>
              <KeyOutlined style={{ color: '#526D5C' }} />
              <span>{isArabic ? 'مفتاح OpenRouter API (اختياري)' : 'OpenRouter API Key (Optional)'}</span>
            </Space>
          }
          name="openRouterApiKey"
          extra={
            isArabic
              ? 'مسجل تلقائياً من .env.local. املأ هنا فقط إذا أردت استبداله بمفتاح آخر.'
              : 'Configured on server by default. Fill only to override with your own key.'
          }
        >
          <Input.Password placeholder="sk-or-v1-..." />
        </Form.Item>
      ) : (
        <Form.Item
          label={
            <Space>
              <KeyOutlined style={{ color: '#526D5C' }} />
              <span>{isArabic ? 'مفتاح Google Gemini API (اختياري)' : 'Google Gemini API Key (Optional)'}</span>
            </Space>
          }
          name="customApiKey"
          extra={
            isArabic
              ? 'مسجل تلقائياً من .env.local. املأ هنا في حال أردت استخدام مفتاح Google AI Studio مخصص.'
              : 'Configured on server by default. Fill only to override with a custom Google AI Studio key.'
          }
        >
          <Input.Password placeholder="AIzaSy... or AQ.Ab..." />
        </Form.Item>
      )}

      {/* Backend API Base URL */}
      <Form.Item
        label={isArabic ? 'رابط خادم البحث الأكاديمي (Backend URL)' : 'Backend API Base URL'}
        name="backendUrl"
        rules={[
          {
            required: true,
            message: isArabic ? 'يرجى إدخال رابط الخادم' : 'Please enter the backend URL',
          },
        ]}
        extra={
          isArabic
            ? 'رابط خادم البحث الأكاديمي المحلي (افتراضياً: http://localhost:5023)'
            : 'Academic search backend URL (default: http://localhost:5023)'
        }
      >
        <Input placeholder="http://localhost:5023" />
      </Form.Item>

      {/* Connection Status */}
      <Form.Item label={isArabic ? 'حالة الاتصال والخدمات' : 'Connection & Service Status'}>
        <Space wrap size={6}>
          <Button
            size="small"
            icon={<SyncOutlined spin={testing} />}
            loading={testing}
            onClick={handleTestConnection}
          >
            {isArabic ? 'فحص الاتصال' : 'Test Connection'}
          </Button>
          {testResult === 'success' && (
            <Tag icon={<CheckCircleOutlined />} color="success">
              {isArabic ? 'متصل' : 'Connected'}
            </Tag>
          )}
          {testResult === 'failed' && (
            <Tag icon={<CloseCircleOutlined />} color="error">
              {isArabic ? 'غير متصل' : 'Offline'}
            </Tag>
          )}
          {openRouterConnected && (
            <Tag icon={<RocketOutlined />} color="processing" style={{ borderRadius: 999 }}>
              {isArabic
                ? `OpenRouter: ${openRouterModels.length > 0 ? `${openRouterModels.length} موديل مجاني` : 'متصل'}`
                : `OpenRouter: ${openRouterModels.length > 0 ? `${openRouterModels.length} free models` : 'Connected'}`}
            </Tag>
          )}
        </Space>
      </Form.Item>

      {/* Local Mock Mode */}
      <Form.Item
        label={
          <Space>
            <ExperimentOutlined style={{ color: '#fa8c16' }} />
            <span>{isArabic ? 'الوضع التجريبي المحلي (Mock Mode)' : 'Local Demo / Mock Mode'}</span>
          </Space>
        }
        name="useMockMode"
        valuePropName="checked"
        extra={
          isArabic
            ? 'تفعيل الوضع التجريبي المحلي بدون استهلاك أي APIs خارجية.'
            : 'Simulate scholarly responses locally without calling external APIs.'
        }
      >
        <Switch
          checkedChildren={isArabic ? 'مفعّل' : 'Mock On'}
          unCheckedChildren={isArabic ? 'مباشر' : 'Live API'}
        />
      </Form.Item>
    </div>
  );

  const preferencesTabContent = (
    <div>
      <Form.Item
        label={isArabic ? 'مين انت؟ (طريقة الشرح)' : 'Who are you? (how answers are explained)'}
        name="expertiseLevel"
        extra={
          isArabic
            ? 'بيغير طريقة الشرح بس؛ المصادر والتحقق زي ما هم.'
            : 'Changes how answers are explained only; sources and checks stay the same.'
        }
      >
        <Radio.Group style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Radio value="beginner">
            <strong>{isArabic ? 'محتاج شرح مبسط (Guided)' : 'Guided: explain simply'}</strong>
            <span style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>
              {isArabic
                ? 'تعريف المصطلحات، فقرات قصيرة، خطوة جاية واحدة. الدرجات مخفية ورا "التفاصيل".'
                : 'Defines terms, short paragraphs, one next step. Scores hidden behind "Details".'}
            </span>
          </Radio>
          <Radio value="intermediate">
            <strong>{isArabic ? 'عايز أتأكد بسرعة (Standard)' : 'Standard: check sources quickly'}</strong>
            <span style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>
              {isArabic ? 'شرح متوسط وتذكير بمراجعة كل مصدر.' : 'Moderate depth, with a reminder to check each source.'}
            </span>
          </Radio>
          <Radio value="advanced">
            <strong>{isArabic ? 'متقدم (Expert)' : 'Expert: concise and technical'}</strong>
            <span style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>
              {isArabic
                ? 'مختصر وتقني: الطرق والبيانات والمقاييس والقيود، والدرجات بالتفصيل.'
                : 'Methods, datasets, metrics and limitations, with full score details.'}
            </span>
          </Radio>
        </Radio.Group>
      </Form.Item>

      <Form.Item
        label={isArabic ? 'قراءة مبسطة' : 'Simplified reading'}
        name="simplifiedReading"
        valuePropName="checked"
        extra={isArabic ? 'من غير جداول، وجمل قصيرة.' : 'No tables, short sentences.'}
      >
        <Switch />
      </Form.Item>

      <Form.Item
        label={isArabic ? 'تذكّر الأوراق تلقائيًا لتحسين الإجابات' : 'Remember papers automatically for better answers'}
        name="autoSaveToRag"
        valuePropName="checked"
        extra={
          isArabic
            ? 'دي ذاكرة البحث بس. قائمة القراءة بتتحفظ لما تدوس "احفظ".'
            : 'This is search memory only. Your reading list only changes when you press Save.'
        }
      >
        <Switch />
      </Form.Item>

      {onRestartTour && (
        <Form.Item>
          <Button
            onClick={() => {
              onClose();
              onRestartTour();
            }}
          >
            {isArabic ? 'إعادة تشغيل الجولة التعريفية' : 'Restart the tour'}
          </Button>
        </Form.Item>
      )}

      <Form.Item
        label={isArabic ? 'الموضوعات البحثية المفضلة' : 'Favorite Research Topics'}
        name="favoriteTopics"
        extra={
          isArabic
            ? 'اكتب الموضوع واضغط Enter لإضافته (تظهر كمقترحات مخصصة في الشاشة الرئيسية).'
            : 'Type a topic and press Enter (used to personalize welcome recommendations and ranking).'
        }
      >
        <Select
          mode="tags"
          tokenSeparators={[',']}
          placeholder={
            isArabic
              ? 'مثال: التعلم العميق، معالجة اللغات الطبيعية...'
              : 'e.g. Precision Agriculture, Clinical NLP, Transformers'
          }
          open={false}
        />
      </Form.Item>

      <Form.Item
        label={isArabic ? 'الكلمات المفتاحية المفضلة' : 'Preferred Keywords'}
        name="preferredKeywords"
        extra={
          isArabic
            ? 'كلمات تُعزّز أولوية الأوراق البحثية المطابقة لها.'
            : 'Terms used to boost matching papers in retrieval and planning.'
        }
      >
        <Select
          mode="tags"
          tokenSeparators={[',']}
          placeholder={
            isArabic
              ? 'مثال: Vision Transformer, Federated Learning'
              : 'e.g. ablation, benchmark, lightweight CNN'
          }
          open={false}
        />
      </Form.Item>

      <Form.Item
        label={isArabic ? 'الكلمات المستبعدة' : 'Excluded Keywords'}
        name="excludedKeywords"
        extra={
          isArabic
            ? 'استبعاد الأوراق التي تحتوي على هذه المصطلحات من نتائج البحث.'
            : 'Filter out research results matching these unwanted terms.'
        }
      >
        <Select
          mode="tags"
          tokenSeparators={[',']}
          placeholder={
            isArabic ? 'مثال: survey-only, animal-model' : 'e.g. animal-model, preprint-only'
          }
          open={false}
        />
      </Form.Item>

      <Form.Item
        label={isArabic ? 'الحد الأدنى لسنة النشر' : 'Minimum Publication Year'}
        name="minPublicationYear"
        extra={
          isArabic
            ? 'تفضيل الأوراق المنشورة في هذا العام أو بعده (1950 - 2030).'
            : 'Filter or prioritize papers published in or after this year (1950–2030).'
        }
      >
        <InputNumber
          min={1950}
          max={2030}
          placeholder={isArabic ? 'مثال: 2020' : 'e.g. 2020'}
          style={{ width: '100%' }}
        />
      </Form.Item>

      <Form.Item
        label={isArabic ? 'الهدف البحثي الحالي' : 'Current Research Goal'}
        name="researchGoal"
        extra={
          isArabic
            ? 'وصف موجز لأطروحتك أو مشروعك لتوجيه التخطيط المستقبلي.'
            : 'Short summary of your thesis or paper objective to guide future research planning.'
        }
      >
        <Input.TextArea
          rows={2}
          placeholder={
            isArabic
              ? 'مثال: تطوير نموذج خفيف الوزن لتشخيص أمراض أوراق النباتات في الأجهزة الطرفية...'
              : 'e.g. Design a lightweight multimodal model for edge plant pathology diagnosis...'
          }
        />
      </Form.Item>
    </div>
  );

  return (
    <div dir={isArabic ? 'rtl' : 'ltr'}>
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          ...settings,
          ...mergedPrefs,
          provider: initialProvider,
          openRouterModel:
            settings.openRouterModel || settings.selectedModel || 'openrouter/free',
          geminiModel: settings.geminiModel?.startsWith('gemini')
            ? settings.geminiModel
            : 'gemini-2.5-flash',
        }}
        onFinish={handleFinish}
        size="small"
      >
        <Tabs
          defaultActiveKey="ai"
          items={[
            {
              key: 'ai',
              forceRender: true,
              label: (
                <Space size={6}>
                  <CloudServerOutlined />
                  <span>{isArabic ? 'الذكاء الاصطناعي والاتصال' : 'AI & Providers'}</span>
                </Space>
              ),
              children: aiProvidersTabContent,
            },
            {
              key: 'preferences',
              forceRender: true,
              label: (
                <Space size={6}>
                  <BookOutlined />
                  <span>{isArabic ? 'تفضيلات البحث' : 'Research Preferences'}</span>
                </Space>
              ),
              children: preferencesTabContent,
            },
          ]}
        />

        <Form.Item
          style={{
            marginBottom: 0,
            marginTop: 12,
            textAlign: isArabic ? 'left' : 'right',
          }}
        >
          <Space>
            <Button onClick={onClose}>{isArabic ? 'إلغاء' : 'Cancel'}</Button>
            <Button
              type="primary"
              htmlType="submit"
              style={{ background: '#3C5245', borderColor: '#3C5245' }}
            >
              {isArabic ? 'حفظ الإعدادات' : 'Save Settings'}
            </Button>
          </Space>
        </Form.Item>
      </Form>
    </div>
  );
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  settings,
  onSave,
  userPreferences,
  onSavePreferences,
  onRestartTour,
}) => {
  const isArabic = settings.language === 'ar';

  return (
    <Modal
      title={
        <Space dir={isArabic ? 'rtl' : 'ltr'}>
          <CloudServerOutlined style={{ color: '#526D5C' }} />
          <span>
            {isArabic
              ? 'إعدادات الذكاء الاصطناعي وتفضيلات البحث'
              : 'AI Settings & Research Preferences'}
          </span>
        </Space>
      }
      open={open}
      onCancel={onClose}
      footer={null}
      destroyOnHidden
      width={560}
      style={{ maxWidth: '94vw', top: 20 }}
      className="compact-modal"
    >
      {open && (
        <SettingsModalContent
          onClose={onClose}
          settings={settings}
          onSave={onSave}
          userPreferences={userPreferences}
          onSavePreferences={onSavePreferences}
          onRestartTour={onRestartTour}
        />
      )}
    </Modal>
  );
};
