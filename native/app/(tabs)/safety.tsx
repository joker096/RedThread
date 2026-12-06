import { View, Text, ScrollView, TouchableOpacity, SafeAreaView, Switch } from 'react-native';
import { useAuthStore, useUISettingsStore } from '../../src/store/appStore';
import { useTheme } from '../../src/theme/ThemeContext';
import { useI18n } from '../../src/i18n/I18nContext';
import { ShieldCheck, UserCheck, AlertCircle, Ban as Block, Flag, Lock, Eye, EyeOff, ExternalLink, HelpCircle, CheckCircle, XCircle, AlertTriangle, Settings } from 'lucide-react-native';
import { useState, useMemo } from 'react';

export default function SafetyScreen() {
  const { theme } = useTheme();
  const { t } = useI18n();
  const { isAuthenticated, user } = useAuthStore();
  const { activeTab, setActiveTab } = useUISettingsStore();
  const [verificationStatus, setVerificationStatus] = useState<'none' | 'pending' | 'verified' | 'failed'>('none');

  if (!isAuthenticated) {
    const s = useMemo(() => ({
      container: { flex: 1, backgroundColor: theme.colors.background },
      scrollContent: { padding: 16, paddingBottom: 40 },
      authCard: { padding: 32, borderRadius: 24, borderWidth: 1, alignItems: 'center', gap: 16, marginTop: 40, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    }), [theme]);
    return (
      <SafeAreaView style={s.container}>
        <ScrollView contentContainerStyle={s.scrollContent}>
          <View style={s.authCard}>
            <ShieldCheck size={48} color={theme.colors.primary} />
            <Text style={{ color: theme.colors.text, fontSize: 20, fontWeight: '900', marginTop: 16 }}>{t('safety.title')}</Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 15, marginTop: 8, textAlign: 'center', lineHeight: 22 }}>{t('safety.subtitle')}</Text>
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
    scrollContent: { padding: 16, paddingBottom: 40 },
    header: { marginBottom: 24 },
    authCard: { padding: 32, borderRadius: 24, borderWidth: 1, alignItems: 'center', gap: 16, marginTop: 40, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    sectionCard: { padding: 20, borderRadius: 20, borderWidth: 1, marginBottom: 16, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    sectionHeader: { flexDirection: 'row', gap: 12, marginBottom: 16 },
    sectionIcon: { width: 44, height: 44, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
    sectionTitleContainer: { flex: 1 },
    sectionTitle: { fontSize: 17, fontWeight: '700', color: theme.colors.text },
    verificationStatus: { marginBottom: 16 },
    statusBadge: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 20, borderWidth: 1, alignSelf: 'flex-start' },
    primaryButton: { paddingVertical: 14, borderRadius: 14, borderWidth: 1, alignItems: 'center' },
    reportOptions: { gap: 12 },
    reportOption: { flexDirection: 'row', padding: 16, borderRadius: 16, gap: 12, backgroundColor: theme.colors.background },
    reportIcon: { width: 40, height: 40, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
    reportContent: { flex: 1 },
    reportTitle: { fontSize: 15, fontWeight: '600', color: theme.colors.text },
    actionItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, borderRadius: 16, backgroundColor: theme.colors.background },
    actionItemContent: { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 },
    actionItemTitle: { fontSize: 15, fontWeight: '600', color: theme.colors.text },
    privacyItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 16, borderBottomWidth: 0.5, borderBottomColor: theme.colors.border },
    privacyIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: theme.colors.primary + '20', justifyContent: 'center', alignItems: 'center', marginRight: 12 },
    privacyContent: { flex: 1 },
    privacyTitle: { fontSize: 15, fontWeight: '600', color: theme.colors.text },
    tipsList: { gap: 16 },
    tipItem: { flexDirection: 'row', gap: 12 },
    tipIcon: { width: 40, height: 40, borderRadius: 12, justifyContent: 'center', alignItems: 'center', backgroundColor: theme.colors.primary + '20' },
    tipTitle: { fontSize: 15, fontWeight: '600', color: theme.colors.text },
    destructiveButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 16, borderRadius: 14, borderWidth: 1, backgroundColor: theme.colors.error + '15', borderColor: theme.colors.error + '40' },
    legalLinks: { flexDirection: 'row', justifyContent: 'center', gap: 24, marginTop: 24, paddingTop: 16, borderTopWidth: 0.5, borderTopColor: theme.colors.border },
    legalLink: { paddingVertical: 8 },
  } as const), [theme]);

  return (
    <SafeAreaView style={s.container}>
      <ScrollView contentContainerStyle={s.scrollContent}>
        <View style={s.header}>
          <Text style={{ color: theme.colors.text, fontSize: 28, fontWeight: '900' }}>{t('safety.title')}</Text>
          <Text style={{ color: theme.colors.textMuted, fontSize: 15, lineHeight: 22 }}>{t('safety.subtitle')}</Text>
        </View>

        <View style={s.sectionCard}>
          <View style={s.sectionHeader}>
            <View style={[s.sectionIcon, { backgroundColor: theme.colors.primary + '20' }]}>
              <UserCheck size={24} color={theme.colors.primary} />
            </View>
            <View style={s.sectionTitleContainer}>
              <Text style={s.sectionTitle}>{t('safety.verification')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('safety.verificationDesc')}</Text>
            </View>
          </View>

          <View style={s.verificationStatus}>
            <View style={[
              s.statusBadge,
              {
                backgroundColor: verificationStatus === 'verified' ? theme.colors.accent + '20' :
                  verificationStatus === 'pending' ? theme.colors.warning + '20' :
                    verificationStatus === 'failed' ? theme.colors.error + '20' : theme.colors.border + '40',
                borderColor: verificationStatus === 'verified' ? theme.colors.accent + '40' :
                  verificationStatus === 'pending' ? theme.colors.warning + '40' :
                    verificationStatus === 'failed' ? theme.colors.error + '40' : theme.colors.border,
              }
            ]}>
              <Text style={{
                color: verificationStatus === 'verified' ? theme.colors.accent :
                  verificationStatus === 'pending' ? theme.colors.warning :
                    verificationStatus === 'failed' ? theme.colors.error : theme.colors.textMuted,
                fontWeight: '700', fontSize: 13
              }}>
                {verificationStatus === 'verified' ? t('safety.verified') :
                  verificationStatus === 'pending' ? t('safety.verificationPending') :
                    verificationStatus === 'failed' ? t('safety.verificationFailed') : t('safety.notVerified')}
              </Text>
            </View>
          </View>

          <TouchableOpacity style={[
            s.primaryButton,
            { backgroundColor: verificationStatus === 'verified' ? theme.colors.surface : theme.colors.primary, borderColor: theme.colors.border }
          ]} onPress={() => setVerificationStatus('pending')}>
            <Text style={{ color: verificationStatus === 'verified' ? theme.colors.text : theme.colors.text, fontSize: 15, fontWeight: '700' }}>
              {verificationStatus === 'verified' ? t('safety.verified') : t('safety.startVerification')}
            </Text>
          </TouchableOpacity>
        </View>

        <View style={s.sectionCard}>
          <View style={s.sectionHeader}>
            <View style={[s.sectionIcon, { backgroundColor: theme.colors.error + '20' }]}>
              <Flag size={24} color={theme.colors.error} />
            </View>
            <View style={s.sectionTitleContainer}>
              <Text style={s.sectionTitle}>{t('safety.reports')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('safety.reportsDesc')}</Text>
            </View>
          </View>

          <View style={s.reportOptions}>
            <ReportOption
              icon={AlertCircle}
              iconColor={theme.colors.error}
              title={t('safety.reportFakeProfile')}
              description={t('safety.reportFakeProfileDesc')}
              onPress={() => {}}
            />
            <ReportOption
              icon={AlertTriangle}
              iconColor={theme.colors.warning}
              title={t('safety.reportScam')}
              description={t('safety.reportScamDesc')}
              onPress={() => {}}
            />
            <ReportOption
              icon={Block}
              iconColor={theme.colors.textMuted}
              title={t('safety.reportHarassment')}
              description={t('safety.reportHarassmentDesc')}
              onPress={() => {}}
            />
            <ReportOption
              icon={ExternalLink}
              iconColor={theme.colors.primary}
              title={t('safety.reportExternalLinks')}
              description={t('safety.reportExternalLinksDesc')}
              onPress={() => {}}
            />
          </View>
        </View>

        <View style={s.sectionCard}>
          <View style={s.sectionHeader}>
            <View style={[s.sectionIcon, { backgroundColor: theme.colors.accent + '20' }]}>
              <Block size={24} color={theme.colors.accent} />
            </View>
            <View style={s.sectionTitleContainer}>
              <Text style={s.sectionTitle}>{t('safety.blocks')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('safety.blocksDesc')}</Text>
            </View>
          </View>

          <TouchableOpacity style={s.actionItem}>
            <View style={s.actionItemContent}>
              <Block size={22} color={theme.colors.accent} />
              <View>
                <Text style={s.actionItemTitle}>{t('safety.manageBlocked')}</Text>
                <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('safety.manageBlockedDesc')}</Text>
              </View>
            </View>
            <Settings size={20} color={theme.colors.textMuted} />
          </TouchableOpacity>
        </View>

        <View style={s.sectionCard}>
          <View style={s.sectionHeader}>
            <View style={[s.sectionIcon, { backgroundColor: theme.colors.warning + '20' }]}>
              <Lock size={24} color={theme.colors.warning} />
            </View>
            <View style={s.sectionTitleContainer}>
              <Text style={s.sectionTitle}>{t('safety.privacy')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('safety.privacyDesc')}</Text>
            </View>
          </View>

          <PrivacySetting
            icon={Eye}
            title={t('safety.profileVisibility')}
            description={t('safety.profileVisibilityDesc')}
            value={true}
            onChange={() => {}}
          />
          <PrivacySetting
            icon={Lock}
            title={t('safety.showOnlineStatus')}
            description={t('safety.showOnlineStatusDesc')}
            value={true}
            onChange={() => {}}
          />
          <PrivacySetting
            icon={ShieldCheck}
            title={t('safety.safeMode')}
            description={t('safety.safeModeDesc')}
            value={false}
            onChange={() => {}}
          />
        </View>

        <View style={s.sectionCard}>
          <View style={s.sectionHeader}>
            <View style={[s.sectionIcon, { backgroundColor: theme.colors.textMuted + '20' }]}>
              <HelpCircle size={24} color={theme.colors.textMuted} />
            </View>
            <View style={s.sectionTitleContainer}>
              <Text style={s.sectionTitle}>{t('safety.safetyTips')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('safety.safetyTipsDesc')}</Text>
            </View>
          </View>

          <View style={s.tipsList}>
            {[
              { icon: ShieldCheck, title: t('safety.tipMeetPublic'), desc: t('safety.tipMeetPublicDesc') },
              { icon: EyeOff, title: t('safety.tipNoExternalLinks'), desc: t('safety.tipNoExternalLinksDesc') },
              { icon: Lock, title: t('safety.tipNoMoney'), desc: t('safety.tipNoMoneyDesc') },
              { icon: AlertCircle, title: t('safety.tipReportSuspicious'), desc: t('safety.tipReportSuspiciousDesc') },
              { icon: CheckCircle, title: t('safety.tipVerifyIdentity'), desc: t('safety.tipVerifyIdentityDesc') },
            ].map((tip, i) => (
              <View key={i} style={s.tipItem}>
                <View style={s.tipIcon}>
                  <tip.icon size={20} color={theme.colors.primary} />
                </View>
                <View>
                  <Text style={s.tipTitle}>{tip.title}</Text>
                  <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{tip.desc}</Text>
                </View>
              </View>
            ))}
          </View>
        </View>

        <View style={s.sectionCard}>
          <View style={s.sectionHeader}>
            <View style={[s.sectionIcon, { backgroundColor: theme.colors.error + '20' }]}>
              <XCircle size={24} color={theme.colors.error} />
            </View>
            <View style={s.sectionTitleContainer}>
              <Text style={s.sectionTitle}>{t('safety.dataDeletion')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('safety.dataDeletionDesc')}</Text>
            </View>
          </View>

          <TouchableOpacity style={s.destructiveButton}>
            <XCircle size={20} color={theme.colors.error} />
            <Text style={{ color: theme.colors.error, fontWeight: '700', fontSize: 15 }}>{t('safety.deleteAccount')}</Text>
          </TouchableOpacity>
        </View>

        <View style={s.legalLinks}>
          <TouchableOpacity style={s.legalLink} onPress={() => {}}>
            <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('safety.privacyPolicy')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={s.legalLink} onPress={() => {}}>
            <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('safety.termsOfService')}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function ReportOption({ icon: Icon, iconColor, title, description, onPress }: any) {
  const { theme } = useTheme();
  return (
    <TouchableOpacity style={[{ flexDirection: 'row', padding: 16, borderRadius: 16, gap: 12, backgroundColor: theme.colors.background }]} onPress={onPress}>
      <View style={[{ width: 40, height: 40, borderRadius: 12, justifyContent: 'center', alignItems: 'center', backgroundColor: iconColor + '20' }]}>
        <Icon size={20} color={iconColor} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: theme.colors.text }}>{title}</Text>
        <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{description}</Text>
      </View>
    </TouchableOpacity>
  );
}

function PrivacySetting({ icon: Icon, title, description, value, onChange }: any) {
  const { theme } = useTheme();
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 16, borderBottomWidth: 0.5, borderBottomColor: theme.colors.border }]}>
      <View style={[{ width: 40, height: 40, borderRadius: 12, backgroundColor: theme.colors.primary + '20', justifyContent: 'center', alignItems: 'center', marginRight: 12 }]}>
        <Icon size={22} color={theme.colors.primary} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: theme.colors.text }}>{title}</Text>
        <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{description}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ false: theme.colors.border, true: theme.colors.primary }}
        thumbColor={value ? theme.colors.primary : theme.colors.textMuted}
      />
    </View>
  );
}