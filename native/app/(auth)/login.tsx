import { View, Text, ScrollView, TouchableOpacity, TextInput, SafeAreaView, KeyboardAvoidingView, Platform, Alert } from 'react-native';
import { useAuthStore, useUISettingsStore } from '../../src/store/appStore';
import { useTheme } from '../../src/theme/ThemeContext';
import { useI18n } from '../../src/i18n/I18nContext';
import { Mail, Lock, Eye, EyeOff, ArrowLeft, Flame } from 'lucide-react-native';
import { useState, useMemo } from 'react';
import { router } from 'expo-router';
import { api } from '../../src/api/client';

export default function LoginScreen() {
  const { theme } = useTheme();
  const { t } = useI18n();
  const { setAuth } = useAuthStore();
  const { activeTab, setActiveTab } = useUISettingsStore();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async () => {
    if (!email || !password) {
      setError(t('auth.invalidCredentials'));
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await api.post<{ user: any }>('/api/auth/login', { email, password });
      setAuth(response.user, '');
      router.replace('/(tabs)');
    } catch (err: any) {
      setError(err.response?.data?.error === 'email_verification_required' ? t('auth.verificationRequired') : t('auth.invalidCredentials'));
    } finally {
      setLoading(false);
    }
  };

  const styles = useMemo(() => ({
    container: { flex: 1, backgroundColor: theme.colors.background },
    keyboardView: { flex: 1 },
    scrollContent: { flexGrow: 1, padding: 24, paddingBottom: 40 },
    backButton: { position: 'absolute', top: 0, left: 0, zIndex: 10, padding: 12 },
    header: { alignItems: 'center', marginBottom: 32 },
    logo: { width: 64, height: 64, borderRadius: 20, justifyContent: 'center', alignItems: 'center', shadowColor: theme.colors.primary, shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.3, shadowRadius: 16, elevation: 8, backgroundColor: theme.colors.primary },
    title: { fontSize: 28, fontWeight: '900', letterSpacing: -0.5, color: theme.colors.text },
    caption: { fontSize: 15, lineHeight: 22, color: theme.colors.textMuted },
    errorBanner: { padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 16, alignItems: 'center', backgroundColor: theme.colors.error + '15', borderColor: theme.colors.error + '40' },
    form: { gap: 20 },
    field: { gap: 8 },
    fieldLabel: { fontSize: 13, fontWeight: '600', color: theme.colors.textMuted },
    inputWrapper: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 16, borderWidth: 1, backgroundColor: theme.colors.background, borderColor: theme.colors.border },
    input: { flex: 1, fontSize: 16, color: theme.colors.text },
    eyeButton: { padding: 4 },
    primaryButton: { paddingVertical: 16, borderRadius: 16, alignItems: 'center', justifyContent: 'center', minHeight: 56, backgroundColor: theme.colors.primary },
    buttonText: { fontSize: 16, fontWeight: '700', color: '#fff' },
    buttonLoader: { width: 24, height: 24, borderRadius: 12, borderWidth: 3, borderColor: '#fff', borderTopColor: 'transparent' },
    divider: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 8 },
    dividerLine: { flex: 1, height: 1, backgroundColor: theme.colors.border },
    secondaryButton: { paddingVertical: 16, borderRadius: 16, borderWidth: 1, alignItems: 'center', backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    forgotPassword: { marginTop: 16, alignItems: 'center' },
  } as const), [theme]);

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.keyboardView} keyboardVerticalOffset={0}>
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <TouchableOpacity style={styles.backButton} onPress={() => router.back()}>
            <ArrowLeft size={24} color={theme.colors.text} />
          </TouchableOpacity>

          <View style={styles.header}>
            <View style={styles.logo}>
              <Flame size={28} color={theme.colors.text} fill={theme.colors.text} />
            </View>
            <Text style={styles.title}>{t('auth.welcome')}</Text>
            <Text style={styles.caption}>{t('auth.subtitle')}</Text>
          </View>

          {error && (
            <View style={styles.errorBanner}>
              <Text style={{ color: theme.colors.error, fontSize: 13 }}>{error}</Text>
            </View>
          )}

          <View style={styles.form}>
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>{t('auth.emailLabel')}</Text>
              <View style={styles.inputWrapper}>
                <Mail size={20} color={theme.colors.textMuted} />
                <TextInput
                  style={styles.input}
                  placeholder={t('auth.emailPlaceholder')}
                  value={email}
                  onChangeText={setEmail}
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
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry={!showPassword}
                  autoComplete="password"
                  textContentType="password"
                />
                <TouchableOpacity style={styles.eyeButton} onPress={() => setShowPassword(!showPassword)}>
                  {showPassword ? <EyeOff size={20} color={theme.colors.textMuted} /> : <Eye size={20} color={theme.colors.textMuted} />}
                </TouchableOpacity>
              </View>
            </View>

            <TouchableOpacity style={styles.primaryButton} onPress={handleLogin} disabled={loading}>
              {loading ? (
                <View style={styles.buttonLoader} />
              ) : (
                <Text style={styles.buttonText}>{t('auth.signIn')}</Text>
              )}
            </TouchableOpacity>
          </View>

          <View style={styles.divider}>
            <View style={styles.dividerLine} />
            <Text style={styles.caption}>{t('auth.or')}</Text>
            <View style={styles.dividerLine} />
          </View>

          <TouchableOpacity style={styles.secondaryButton} onPress={() => router.push('/(auth)/register')}>
            <Text style={{ color: theme.colors.text }}>{t('auth.createAccount')}</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.forgotPassword} onPress={() => Alert.alert(t('auth.passwordResetSent'))}>
            <Text style={{ color: theme.colors.primary }}>{t('auth.forgotPassword')}</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}