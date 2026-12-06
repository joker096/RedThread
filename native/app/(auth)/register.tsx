import { View, Text, ScrollView, TouchableOpacity, TextInput, SafeAreaView, KeyboardAvoidingView, Platform, Alert } from 'react-native';
import { useAuthStore, useUISettingsStore } from '../../src/store/appStore';
import { useTheme } from '../../src/theme/ThemeContext';
import { useI18n } from '../../src/i18n/I18nContext';
import { Mail, Lock, Eye, EyeOff, ArrowLeft, Flame, User, Calendar, User as Male, User as Female, MapPin, Building2, Baby, Heart, Settings } from 'lucide-react-native';
import { useState, useMemo } from 'react';
import { router } from 'expo-router';
import { api } from '../../src/api/client';

const GENDERS = ['female', 'male'] as const;
const INTENTS = ['marriage_family', 'serious_relationship', 'family_without_marriage'] as const;
const FAMILY_FORMATS = ['marriage', 'cohabitation', 'open_to_both'] as const;
const WANTS_CHILDREN = ['yes', 'no', 'discuss', 'unsure'] as const;
const CHILDREN_ARRANGEMENTS = ['with_me', 'shared_custody', 'with_other_parent', 'not_applicable', 'prefer_to_discuss'] as const;

export default function RegisterScreen() {
  const { theme } = useTheme();
  const { t } = useI18n();
  const { setAuth } = useAuthStore();
  const { activeTab, setActiveTab } = useUISettingsStore();
  const [step, setStep] = useState(1);
  const [formData, setFormData] = useState({
    email: '',
    password: '',
    confirmPassword: '',
    displayName: '',
    birthDate: '',
    gender: 'female' as 'female' | 'male',
    country: '',
    city: '',
    relationshipIntent: 'marriage_family' as typeof INTENTS[0],
    familyFormat: 'open_to_both' as typeof FAMILY_FORMATS[0],
    hasChildren: false,
    wantsChildren: 'discuss' as typeof WANTS_CHILDREN[0],
    childrenLivingArrangement: 'not_applicable' as typeof CHILDREN_ARRANGEMENTS[0],
  });
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const updateField = (field: string, value: any) => {
    setFormData(prev => ({ ...prev, [field]: value }));
    setError('');
  };

  const validateStep = () => {
    if (step === 1) {
      if (!formData.email || !formData.password || !formData.confirmPassword) {
        setError(t('auth.fillAllFields'));
        return false;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) {
        setError(t('auth.invalidEmail'));
        return false;
      }
      if (formData.password.length < 12) {
        setError(t('auth.passwordTooShort'));
        return false;
      }
      if (formData.password !== formData.confirmPassword) {
        setError(t('auth.passwordsDontMatch'));
        return false;
      }
    }
    if (step === 2) {
      if (!formData.displayName || !formData.birthDate || !formData.country || !formData.city) {
        setError(t('auth.fillAllFields'));
        return false;
      }
      const birthYear = new Date(formData.birthDate).getFullYear();
      const currentYear = new Date().getFullYear();
      if (currentYear - birthYear < 18) {
        setError(t('auth.mustBe18'));
        return false;
      }
    }
    return true;
  };

  const handleNext = () => {
    if (validateStep()) {
      if (step < 3) setStep(prev => prev + 1);
    }
  };

  const handleBack = () => {
    if (step > 1) setStep(prev => prev - 1);
  };

  const handleRegister = async () => {
    if (!validateStep()) return;
    setLoading(true);
    setError('');
    try {
      const response = await api.post<{ user: any }>('/api/auth/register', formData);
      setAuth(response.user, '');
      router.replace('/(tabs)');
    } catch (err: any) {
      setError(err.response?.data?.error === 'email_verification_required' ? t('auth.verificationRequired') : t('auth.registrationFailed'));
    } finally {
      setLoading(false);
    }
  };

  const progress = (step / 3) * 100;

  const styles = useMemo(() => ({
    container: { flex: 1, backgroundColor: theme.colors.background },
    keyboardView: { flex: 1 },
    scrollContent: { flexGrow: 1, padding: 20, paddingBottom: 40 },
    backButton: { position: 'absolute', top: 0, left: 0, zIndex: 10, padding: 12 },
    progressContainer: { marginBottom: 24 },
    progressBar: { height: 4, borderRadius: 2, overflow: 'hidden', backgroundColor: theme.colors.border },
    progressFill: { height: '100%', borderRadius: 2, backgroundColor: theme.colors.primary, width: `${progress}%` } as const,
    errorBanner: { padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 16, alignItems: 'center', backgroundColor: theme.colors.error + '15', borderColor: theme.colors.error + '40' },
    form: { gap: 20 },
    field: { gap: 8 },
    fieldRow: { flexDirection: 'row', gap: 12 },
    fieldLabel: { fontSize: 13, fontWeight: '600', color: theme.colors.textMuted },
    inputWrapper: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 16, borderWidth: 1, backgroundColor: theme.colors.background, borderColor: theme.colors.border },
    input: { flex: 1, fontSize: 16, color: theme.colors.text },
    eyeButton: { padding: 4 },
    genderOptions: { flexDirection: 'row', gap: 12 },
    genderOption: { flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, paddingVertical: 14, borderRadius: 14, borderWidth: 1 },
    selectOptions: { gap: 10 },
    selectOption: { paddingVertical: 14, paddingHorizontal: 16, borderRadius: 14, borderWidth: 1, alignItems: 'center' },
    booleanOptions: { flexDirection: 'row', gap: 12 },
    booleanOption: { flex: 1, paddingVertical: 14, borderRadius: 14, borderWidth: 1, alignItems: 'center' },
    terms: { marginTop: 20 },
    navigation: { flexDirection: 'row', gap: 12, marginTop: 24, paddingTop: 16, borderTopWidth: 0.5, borderTopColor: theme.colors.border },
    primaryButton: { flex: 1, paddingVertical: 16, borderRadius: 16, alignItems: 'center', justifyContent: 'center', minHeight: 56, backgroundColor: theme.colors.primary },
    secondaryButton: { flex: 1, paddingVertical: 16, borderRadius: 16, borderWidth: 1, alignItems: 'center', backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    buttonText: { fontSize: 16, fontWeight: '700', color: '#fff' },
    buttonLoader: { width: 24, height: 24, borderRadius: 12, borderWidth: 3, borderColor: '#fff', borderTopColor: 'transparent' },
    loginLink: { flexDirection: 'row', justifyContent: 'center', marginTop: 16 },
  } as const), [theme]);

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.keyboardView} keyboardVerticalOffset={0}>
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <TouchableOpacity style={styles.backButton} onPress={handleBack} disabled={step === 1}>
            <ArrowLeft size={24} color={theme.colors.text} />
          </TouchableOpacity>

          <View style={styles.progressContainer}>
            <View style={styles.progressBar}>
              <View style={styles.progressFill} />
            </View>
            <Text style={{ color: theme.colors.textMuted, marginTop: 4, textAlign: 'center', fontSize: 13 } as const}>{t('auth.step')} {step} {t('auth.of')} 3</Text>
          </View>

          {error && (
            <View style={styles.errorBanner}>
              <Text style={{ color: theme.colors.error, fontSize: 13 } as const}>{error}</Text>
            </View>
          )}

          {step === 1 && <Step1Account formData={formData} updateField={updateField} showPassword={showPassword} setShowPassword={setShowPassword} showConfirmPassword={showConfirmPassword} setShowConfirmPassword={setShowConfirmPassword} theme={theme} t={t} />}
          {step === 2 && <Step2Profile formData={formData} updateField={updateField} theme={theme} t={t} />}
          {step === 3 && <Step3Preferences formData={formData} updateField={updateField} theme={theme} t={t} />}

          <View style={styles.navigation}>
            {step > 1 && (
              <TouchableOpacity style={styles.secondaryButton} onPress={handleBack}>
                <Text style={styles.buttonText}>{t('auth.back')}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.primaryButton} onPress={step < 3 ? handleNext : handleRegister} disabled={loading}>
              {loading ? <View style={styles.buttonLoader} /> : <Text style={styles.buttonText}>{step < 3 ? t('auth.next') : t('auth.createAccount')}</Text>}
            </TouchableOpacity>
          </View>

           {step === 1 && (
            <TouchableOpacity style={styles.loginLink} onPress={() => router.replace('/(auth)/login')}>
              <Text style={{ color: theme.colors.textMuted } as const}>{t('auth.alreadyHaveAccount')} </Text>
              <Text style={{ color: theme.colors.primary, fontWeight: '700' } as const}>{t('auth.signIn')}</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Step1Account({ formData, updateField, showPassword, setShowPassword, showConfirmPassword, setShowConfirmPassword, theme, t }: any) {
  return (
    <View style={styles.form}>
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.emailLabel')}</Text>
        <View style={styles.inputWrapper}>
          <Mail size={20} color={theme.colors.textMuted} />
          <TextInput
            style={styles.input}
            placeholder={t('auth.emailPlaceholder')}
            value={formData.email}
            onChangeText={(v) => updateField('email', v)}
            keyboardType="email-address"
            autoCapitalize="none"
            autoComplete="email"
            textContentType="emailAddress"
          />
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.passwordLabel')}</Text>
        <View style={styles.inputWrapper}>
          <Lock size={20} color={theme.colors.textMuted} />
          <TextInput
            style={styles.input}
            placeholder={t('auth.passwordPlaceholder')}
            value={formData.password}
            onChangeText={(v) => updateField('password', v)}
            secureTextEntry={!showPassword}
            autoComplete="new-password"
            textContentType="newPassword"
          />
          <TouchableOpacity style={styles.eyeButton} onPress={() => setShowPassword(!showPassword)}>
            {showPassword ? <EyeOff size={20} color={theme.colors.textMuted} /> : <Eye size={20} color={theme.colors.textMuted} />}
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.confirmPassword')}</Text>
        <View style={styles.inputWrapper}>
          <Lock size={20} color={theme.colors.textMuted} />
          <TextInput
            style={styles.input}
            placeholder={t('auth.confirmPasswordPlaceholder')}
            value={formData.confirmPassword}
            onChangeText={(v) => updateField('confirmPassword', v)}
            secureTextEntry={!showConfirmPassword}
            autoComplete="new-password"
            textContentType="newPassword"
          />
          <TouchableOpacity style={styles.eyeButton} onPress={() => setShowConfirmPassword(!showConfirmPassword)}>
            {showConfirmPassword ? <EyeOff size={20} color={theme.colors.textMuted} /> : <Eye size={20} color={theme.colors.textMuted} />}
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

function Step2Profile({ formData, updateField, theme, t }: any) {
  return (
    <View style={styles.form}>
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.nameLabel')}</Text>
        <View style={styles.inputWrapper}>
          <User size={20} color={theme.colors.textMuted} />
          <TextInput
            style={styles.input}
            placeholder={t('auth.namePlaceholder')}
            value={formData.displayName}
            onChangeText={(v) => updateField('displayName', v)}
            autoCapitalize="words"
            autoComplete="name"
            textContentType="name"
          />
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.birthDateLabel')}</Text>
        <View style={styles.inputWrapper}>
          <Calendar size={20} color={theme.colors.textMuted} />
          <TextInput
            style={styles.input}
            placeholder="YYYY-MM-DD"
            value={formData.birthDate}
            onChangeText={(v) => updateField('birthDate', v)}
            keyboardType="numeric"
            maxLength={10}
          />
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.genderLabel')}</Text>
        <View style={styles.genderOptions}>
          {GENDERS.map(gender => (
            <TouchableOpacity
              key={gender}
              style={{
                ...styles.genderOption,
                backgroundColor: formData.gender === gender ? theme.colors.primary + '20' : theme.colors.background,
                borderColor: formData.gender === gender ? theme.colors.primary : theme.colors.border
              }}
              onPress={() => updateField('gender', gender)}
            >
              {gender === 'female' ? <Female size={24} color={formData.gender === 'female' ? theme.colors.primary : theme.colors.textMuted} /> : <Male size={24} color={formData.gender === 'male' ? theme.colors.primary : theme.colors.textMuted} />}
              <Text style={{ color: formData.gender === gender ? theme.colors.primary : theme.colors.text, fontWeight: '600', marginLeft: 8 } as const}>{t(`auth.${gender}`)}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      <View style={styles.fieldRow}>
        <View style={[styles.field, { flex: 1 }]}>
          <Text style={styles.fieldLabel}>{t('auth.countryLabel')}</Text>
          <View style={styles.inputWrapper}>
            <MapPin size={20} color={theme.colors.textMuted} />
            <TextInput
              style={styles.input}
              placeholder={t('auth.countryPlaceholder')}
              value={formData.country}
              onChangeText={(v) => updateField('country', v)}
              autoCapitalize="words"
            />
          </View>
        </View>
        <View style={[styles.field, { flex: 1 }]}>
          <Text style={styles.fieldLabel}>{t('auth.cityLabel')}</Text>
          <View style={styles.inputWrapper}>
            <Building2 size={20} color={theme.colors.textMuted} />
            <TextInput
              style={styles.input}
              placeholder={t('auth.cityPlaceholder')}
              value={formData.city}
              onChangeText={(v) => updateField('city', v)}
              autoCapitalize="words"
            />
          </View>
        </View>
      </View>
    </View>
  );
}

function Step3Preferences({ formData, updateField, theme, t }: any) {
  return (
    <View style={styles.form}>
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.intentLabel')}</Text>
        <View style={styles.selectOptions}>
          {INTENTS.map(intent => (
            <TouchableOpacity
              key={intent}
              style={{
                ...styles.selectOption,
                backgroundColor: formData.relationshipIntent === intent ? theme.colors.primary + '20' : theme.colors.background,
                borderColor: formData.relationshipIntent === intent ? theme.colors.primary : theme.colors.border
              }}
              onPress={() => updateField('relationshipIntent', intent)}
            >
              <Text style={{ color: formData.relationshipIntent === intent ? theme.colors.primary : theme.colors.text, fontWeight: formData.relationshipIntent === intent ? '700' : '500' } as const}>{t(`auth.intent.${intent}`)}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.familyFormatLabel')}</Text>
        <View style={styles.selectOptions}>
          {FAMILY_FORMATS.map(format => (
            <TouchableOpacity
              key={format}
              style={{
                ...styles.selectOption,
                backgroundColor: formData.familyFormat === format ? theme.colors.primary + '20' : theme.colors.background,
                borderColor: formData.familyFormat === format ? theme.colors.primary : theme.colors.border
              }}
              onPress={() => updateField('familyFormat', format)}
            >
              <Text style={{ color: formData.familyFormat === format ? theme.colors.primary : theme.colors.text, fontWeight: formData.familyFormat === format ? '700' : '500' } as const}>{t(`auth.familyFormat.${format}`)}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.hasChildrenLabel')}</Text>
        <View style={styles.booleanOptions}>
          <TouchableOpacity
            style={{
              ...styles.booleanOption,
              backgroundColor: formData.hasChildren ? theme.colors.primary + '20' : theme.colors.background,
              borderColor: formData.hasChildren ? theme.colors.primary : theme.colors.border
            }}
            onPress={() => updateField('hasChildren', true)}
          >
            <Text style={{ color: formData.hasChildren ? theme.colors.primary : theme.colors.text, fontWeight: formData.hasChildren ? '700' : '500' } as const}>{t('auth.yes')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={{
              ...styles.booleanOption,
              backgroundColor: !formData.hasChildren ? theme.colors.primary + '20' : theme.colors.background,
              borderColor: !formData.hasChildren ? theme.colors.primary : theme.colors.border
            }}
            onPress={() => updateField('hasChildren', false)}
          >
            <Text style={{ color: !formData.hasChildren ? theme.colors.primary : theme.colors.text, fontWeight: !formData.hasChildren ? '700' : '500' } as const}>{t('auth.no')}</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{t('auth.wantsChildrenLabel')}</Text>
        <View style={styles.selectOptions}>
          {WANTS_CHILDREN.map(option => (
            <TouchableOpacity
              key={option}
              style={{
                ...styles.selectOption,
                backgroundColor: formData.wantsChildren === option ? theme.colors.primary + '20' : theme.colors.background,
                borderColor: formData.wantsChildren === option ? theme.colors.primary : theme.colors.border
              }}
              onPress={() => updateField('wantsChildren', option)}
            >
              <Text style={{ color: formData.wantsChildren === option ? theme.colors.primary : theme.colors.text, fontWeight: formData.wantsChildren === option ? '700' : '500' } as const}>{t(`auth.wantsChildren.${option}`)}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {formData.hasChildren && (
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{t('auth.childrenArrangementLabel')}</Text>
          <View style={styles.selectOptions}>
            {CHILDREN_ARRANGEMENTS.map(arrangement => (
              <TouchableOpacity
                key={arrangement}
                style={{
                  ...styles.selectOption,
                  backgroundColor: formData.childrenLivingArrangement === arrangement ? theme.colors.primary + '20' : theme.colors.background,
                  borderColor: formData.childrenLivingArrangement === arrangement ? theme.colors.primary : theme.colors.border
                }}
                onPress={() => updateField('childrenLivingArrangement', arrangement)}
              >
                <Text style={{ color: formData.childrenLivingArrangement === arrangement ? theme.colors.primary : theme.colors.text, fontWeight: formData.childrenLivingArrangement === arrangement ? '700' : '500' } as const}>{t(`auth.childrenArrangement.${arrangement}`)}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      )}

      <View style={styles.terms}>
        <Text style={{ color: theme.colors.textMuted, fontSize: 12, textAlign: 'center' } as const}>{t('auth.termsAgreement')}</Text>
      </View>
    </View>
  );
}

const styles = {
  form: { gap: 20 },
  field: { gap: 8 },
  fieldRow: { flexDirection: 'row', gap: 12 },
  fieldLabel: { fontSize: 13, fontWeight: '600', color: 'inherit' },
  inputWrapper: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 16, borderWidth: 1 },
  input: { flex: 1, fontSize: 16 },
  eyeButton: { padding: 4 },
  genderOptions: { flexDirection: 'row', gap: 12 },
  genderOption: { flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, paddingVertical: 14, borderRadius: 14, borderWidth: 1 },
  selectOptions: { gap: 10 },
  selectOption: { paddingVertical: 14, paddingHorizontal: 16, borderRadius: 14, borderWidth: 1, alignItems: 'center' },
  booleanOptions: { flexDirection: 'row', gap: 12 },
  booleanOption: { flex: 1, paddingVertical: 14, borderRadius: 14, borderWidth: 1, alignItems: 'center' },
  terms: { marginTop: 20 },
} as const;