import { View, Text, ScrollView, TouchableOpacity, SafeAreaView } from 'react-native';
import { useAuthStore, useUISettingsStore } from '../../src/store/appStore';
import { useTheme } from '../../src/theme/ThemeContext';
import { useI18n } from '../../src/i18n/I18nContext';
import { Brain, Flame, Heart, Shield, Users, Settings, ArrowRight, CheckCircle, XCircle, HelpCircle } from 'lucide-react-native';
import { ASSESSMENT_QUESTIONS, validateAssessmentAnswers, calculateAssessmentCompatibility, getFinancialAlignment, type AssessmentAnswers } from '@vow/shared';
import { useState, useEffect, useMemo } from 'react';

export default function TestsScreen() {
  const { theme } = useTheme();
  const { t } = useI18n();
  const { isAuthenticated, user } = useAuthStore();
  const { activeTab, setActiveTab } = useUISettingsStore();
  const [currentQuestion, setCurrentQuestion] = useState(0);
  const [answers, setAnswers] = useState<AssessmentAnswers>({});
  const [showResults, setShowResults] = useState(false);
  const [results, setResults] = useState<{ score: number; alignedCategories: string[]; differences: string[]; financial: { score: number; differences: string[] } } | null>(null);

  const question = ASSESSMENT_QUESTIONS[currentQuestion];
  const progress = ((currentQuestion + 1) / ASSESSMENT_QUESTIONS.length) * 100;

  const handleAnswer = (value: string) => {
    setAnswers(prev => ({ ...prev, [question.id]: value }));
  };

  const handleNext = () => {
    if (answers[question.id]) {
      if (currentQuestion < ASSESSMENT_QUESTIONS.length - 1) {
        setCurrentQuestion(prev => prev + 1);
      } else {
        finishAssessment();
      }
    }
  };

  const handlePrevious = () => {
    if (currentQuestion > 0) {
      setCurrentQuestion(prev => prev - 1);
    }
  };

  const finishAssessment = () => {
    if (validateAssessmentAnswers(answers)) {
      const compat = calculateAssessmentCompatibility(answers, answers);
      const financial = getFinancialAlignment(answers, answers);
      setResults({ ...compat, financial });
      setShowResults(true);
    }
  };

  const resetAssessment = () => {
    setCurrentQuestion(0);
    setAnswers({});
    setShowResults(false);
    setResults(null);
  };

  if (!isAuthenticated) {
    const s = useMemo(() => ({
      container: { flex: 1, backgroundColor: theme.colors.background },
      scrollContent: { padding: 16, paddingBottom: 100 },
      authCard: { padding: 32, borderRadius: 24, borderWidth: 1, alignItems: 'center', gap: 16, marginTop: 40, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    }), [theme]);
    return (
      <SafeAreaView style={s.container}>
        <ScrollView contentContainerStyle={s.scrollContent}>
          <View style={s.authCard}>
            <Brain size={48} color={theme.colors.primary} />
            <Text style={{ color: theme.colors.text, fontSize: 20, fontWeight: '900', marginTop: 16 }}>{t('tests.title')}</Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 15, marginTop: 8, textAlign: 'center', lineHeight: 22 }}>{t('tests.subtitle')}</Text>
            <TouchableOpacity style={{ paddingVertical: 14, borderRadius: 16, alignItems: 'center', backgroundColor: theme.colors.primary, marginTop: 24 }} onPress={() => setActiveTab('tests')}>
              <Text style={{ fontSize: 16, fontWeight: '700', color: '#fff' }}>{t('auth.login')}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const s = useMemo(() => ({
    container: { flex: 1, backgroundColor: theme.colors.background },
    scrollContent: { padding: 16, paddingBottom: 100 },
    header: { marginBottom: 24 },
    progressContainer: { gap: 8 },
    progressBar: { height: 4, borderRadius: 2, overflow: 'hidden', backgroundColor: theme.colors.border },
    progressFill: { height: '100%', borderRadius: 2, backgroundColor: theme.colors.primary },
    questionCard: { padding: 20, borderRadius: 20, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    categoryLabel: { fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, color: theme.colors.primary },
    questionText: { fontSize: 18, fontWeight: '600', lineHeight: 26, color: theme.colors.text, marginTop: 8 },
    options: { marginTop: 16, gap: 10 },
    option: { padding: 16, borderRadius: 16, borderWidth: 1, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    optionText: { fontSize: 15, fontWeight: '500', flex: 1 },
    navigation: { flexDirection: 'row', gap: 12, marginTop: 24 },
    secondaryButton: { flex: 1, paddingVertical: 16, borderRadius: 16, borderWidth: 1, alignItems: 'center', backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    primaryButton: { flex: 1, paddingVertical: 16, borderRadius: 16, alignItems: 'center', backgroundColor: theme.colors.primary },
    buttonText: { fontSize: 15, fontWeight: '700', color: '#fff' },
    resultCard: { padding: 24, borderRadius: 24, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    resultHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
    closeButton: { padding: 8 },
    scoreCircle: { alignItems: 'center', marginVertical: 16 },
    scoreNumber: { fontSize: 56, fontWeight: '900', lineHeight: 60, color: theme.colors.text },
    resultSection: { marginTop: 24 },
    sectionTitle: { fontSize: 15, fontWeight: '700', marginBottom: 12, color: theme.colors.text },
    alignedItem: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
    differenceItem: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
    financialDifferences: { marginTop: 12, gap: 8 },
  } as const), [theme]);

  if (showResults && results) {
    return (
      <SafeAreaView style={s.container}>
        <ScrollView contentContainerStyle={s.scrollContent}>
          <View style={s.resultCard}>
            <View style={s.resultHeader}>
              <Text style={{ color: theme.colors.text, fontSize: 20, fontWeight: '900' }}>{t('tests.results')}</Text>
              <TouchableOpacity style={s.closeButton} onPress={resetAssessment}>
                <XCircle size={24} color={theme.colors.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={s.scoreCircle}>
              <Text style={s.scoreNumber}>{results.score}%</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('tests.compatibilityScore')}</Text>
            </View>

            <View style={s.resultSection}>
              <Text style={s.sectionTitle}>{t('tests.alignedCategories')}</Text>
              {results.alignedCategories.length > 0 ? (
                results.alignedCategories.map((cat, i) => (
                  <View key={i} style={s.alignedItem}>
                    <CheckCircle size={18} color={theme.colors.accent} />
                    <Text style={{ color: theme.colors.text, flex: 1, fontSize: 13 }}>{cat}</Text>
                  </View>
                ))
              ) : (
                <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('tests.noAligned')}</Text>
              )}
            </View>

            <View style={s.resultSection}>
              <Text style={s.sectionTitle}>{t('tests.differences')}</Text>
              {results.differences.length > 0 ? (
                results.differences.map((cat, i) => (
                  <View key={i} style={s.differenceItem}>
                    <XCircle size={18} color={theme.colors.error} />
                    <Text style={{ color: theme.colors.text, flex: 1, fontSize: 13 }}>{cat}</Text>
                  </View>
                ))
              ) : (
                <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('tests.noDifferences')}</Text>
              )}
            </View>

            <View style={s.resultSection}>
              <Text style={s.sectionTitle}>{t('tests.financialAlignment')}</Text>
              <View style={s.scoreCircle}>
                <Text style={{ color: theme.colors.text, fontSize: 36, fontWeight: '900' }}>{results.financial.score}%</Text>
                <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('tests.financialAlignment')}</Text>
              </View>
              {results.financial.differences.length > 0 && (
                <View style={s.financialDifferences}>
                  {results.financial.differences.map((cat, i) => (
                    <View key={i} style={s.differenceItem}>
                      <XCircle size={16} color={theme.colors.warning} />
                      <Text style={{ color: theme.colors.text, fontSize: 13 }}>{cat}</Text>
                    </View>
                  ))}
                </View>
              )}
            </View>

            <TouchableOpacity style={s.primaryButton} onPress={resetAssessment}>
              <Text style={s.buttonText}>{t('tests.retakeTest')}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.container}>
      <ScrollView contentContainerStyle={s.scrollContent}>
        <View style={s.header}>
          <View style={s.progressContainer}>
            <View style={s.progressBar}>
              <View style={s.progressFill} style={{ width: `${progress}%` }} />
            </View>
            <Text style={{ color: theme.colors.textMuted, marginTop: 4, textAlign: 'center', fontSize: 13 }}>{t('tests.question')} {currentQuestion + 1} {t('tests.of')} {ASSESSMENT_QUESTIONS.length}</Text>
          </View>
        </View>

        <View style={s.questionCard}>
          <Text style={s.categoryLabel}>{question.category}</Text>
          <Text style={s.questionText}>{question.prompt}</Text>

          <View style={s.options}>
            {question.options.map((option) => (
              <TouchableOpacity
                key={option.value}
                style={[
                  s.option,
                  {
                    backgroundColor: answers[question.id] === option.value ? theme.colors.primary + '20' : theme.colors.background,
                    borderColor: answers[question.id] === option.value ? theme.colors.primary : theme.colors.border,
                    borderWidth: answers[question.id] === option.value ? 2 : 1,
                  }
                ]}
                onPress={() => handleAnswer(option.value)}
              >
                <Text style={[
                  s.optionText,
                  { color: answers[question.id] === option.value ? theme.colors.primary : theme.colors.text }
                ]}>{option.label}</Text>
                {answers[question.id] === option.value && <CheckCircle size={20} color={theme.colors.primary} />}
              </TouchableOpacity>
            ))}
          </View>
        </View>

        <View style={s.navigation}>
          <TouchableOpacity style={s.secondaryButton} onPress={handlePrevious} disabled={currentQuestion === 0} opacity={currentQuestion === 0 ? 0.5 : 1}>
            <Text style={s.buttonText}>{t('tests.previous')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={s.primaryButton} onPress={handleNext}>
            <Text style={s.buttonText}>{currentQuestion === ASSESSMENT_QUESTIONS.length - 1 ? t('tests.finish') : t('tests.next')}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}