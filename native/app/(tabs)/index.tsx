import { View, Text, ScrollView, RefreshControl, ActivityIndicator, TouchableOpacity, Image, SafeAreaView } from 'react-native';
import { useDiscoveryStore, useAuthStore, useUISettingsStore } from '../../src/store/appStore';
import { useTheme } from '../../src/theme/ThemeContext';
import { useI18n } from '../../src/i18n/I18nContext';
import { api } from '../../src/api/client';
import { filterBinaryCandidates, calculateCompatibility, type ServerProfile, type FemaleDailyQuota } from '@vow/shared';
import { Heart, X, Star, Filter, ChevronDown, ChevronUp, UserCheck, ShieldCheck, AlertCircle, Clock, MapPin, Briefcase, GraduationCap, Languages, Baby, Home, DollarSign, Trash2, RotateCcw, ArrowRight } from 'lucide-react-native';
import { useEffect, useCallback, useState, useMemo } from 'react';
import { Platform } from 'react-native';

export default function DiscoveryScreen() {
  const { theme } = useTheme();
  const { t } = useI18n();
  const { profiles, filteredProfiles, currentGender, discoveryMode, filters, dailyQuota, isLoading, error, setProfiles, setFilteredProfiles, setCurrentGender, setDiscoveryMode, setFilters, setDailyQuota, setLoading, setError } = useDiscoveryStore();
  const { isAuthenticated, user } = useAuthStore();
  const { activeTab, setActiveTab } = useUISettingsStore();
  const [showFilters, setShowFilters] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const loadProfiles = useCallback(async () => {
    if (discoveryMode === 'server') {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          minAge: String(filters.minAge),
          maxAge: String(filters.maxAge),
          minFinancialAlignment: String(filters.minFinancialAlignment),
          limit: '50',
        });
        if (filters.country && filters.country !== 'all') params.set('country', filters.country);
        if (filters.city && filters.city !== 'all') params.set('city', filters.city);
        if (filters.intent && filters.intent !== 'all') params.set('intent', filters.intent);
        if (filters.familyFormat && filters.familyFormat !== 'all') params.set('familyFormat', filters.familyFormat);
        if (filters.hasChildren && filters.hasChildren !== 'all') params.set('hasChildren', filters.hasChildren);

        const data = await api.get<{ profiles: ServerProfile[]; dailyQuota?: FemaleDailyQuota }>(`/api/profiles/search?${params}`);
        const normalized = data.profiles.map(p => ({
          ...p,
          name: p.displayName,
          avatar: p.photoUrls?.[0] || '',
          photos: p.photoUrls || [],
          height: 170,
          interests: p.languages || [],
          mbti: '',
          attachmentStyle: '',
          loveLanguage: '',
          psychCards: [],
          onlineStatus: 'offline' as const,
          verification: {
            isVerified: false,
            livenessConfidence: 0,
            verifiedAt: '',
            idCheckPassed: false,
            noBotScore: 90,
            botRiskLevel: 'low' as const,
            reportCount: 0,
          },
          crucialAnswers: {
            marriage_and_kids: '',
            finances: '',
            free_time: '',
            conflict_resolution: '',
          },
        }));
        setProfiles(normalized);
        if (data.dailyQuota) setDailyQuota(data.dailyQuota);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('discovery.connectionError'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [discoveryMode, filters, api, setProfiles, setDailyQuota, setLoading, setError, t]);

  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  const handleLike = async (profile: ServerProfile) => {
    try {
      await api.post(`/api/likes/${profile.id}`, {});
      const filtered = filteredProfiles.filter(p => p.id !== profile.id);
      setFilteredProfiles(filtered);
    } catch (err) {
      console.error('Like failed:', err);
    }
  };

  const handlePass = async (profile: ServerProfile) => {
    try {
      await api.post(`/api/passes/${profile.id}`, {});
      const filtered = filteredProfiles.filter(p => p.id !== profile.id);
      setFilteredProfiles(filtered);
    } catch (err) {
      console.error('Pass failed:', err);
    }
  };

  const handleUndo = async () => {
    try {
      await api.post('/api/discovery/undo', {});
      loadProfiles();
    } catch (err) {
      console.error('Undo failed:', err);
    }
  };

  const displayProfiles = discoveryMode === 'server' ? filteredProfiles : profiles;
  const binaryProfiles = filterBinaryCandidates(displayProfiles, currentGender);

  if (!isAuthenticated && discoveryMode === 'server') {
    return (
      <SafeAreaView style={s.container}>
        <ScrollView contentContainerStyle={s.scrollContent}>
          <View style={s.authCard}>
            <Text style={s.title}>{t('discovery.signInToSearch')}</Text>
            <TouchableOpacity style={s.primaryButton} onPress={() => setActiveTab('tests')}>
              <Text style={s.buttonText}>{t('auth.login')}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const s = useMemo(() => ({
    container: { flex: 1, backgroundColor: theme.colors.background },
    scrollContent: { padding: 16, paddingBottom: 100 },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 },
    headerLeft: { flex: 1 },
    eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase', marginBottom: 4, color: theme.colors.primary },
    title: { fontSize: 20, fontWeight: '900', letterSpacing: -0.5, color: theme.colors.text },
    caption: { fontSize: 13, lineHeight: 20, color: theme.colors.textMuted },
    modeToggle: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    quotaCard: { padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 12, backgroundColor: theme.colors.primary + '15', borderColor: theme.colors.primary + '40' },
    filterBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
    filterButton: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    filterBadge: { minWidth: 18, height: 18, borderRadius: 9, backgroundColor: '#e11d48', justifyContent: 'center', alignItems: 'center', marginLeft: 6 },
    badgeText: { fontSize: 10, fontWeight: '700', color: '#fff' },
    filterPanel: { padding: 16, borderRadius: 16, borderWidth: 1, marginBottom: 16, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    filterRow: { flexDirection: 'row', gap: 12, marginBottom: 12 },
    filterField: { flex: 1 },
    filterLabel: { fontSize: 11, fontWeight: '600', marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.5, color: theme.colors.textMuted },
    filterValue: { padding: 10, borderRadius: 8, borderWidth: 1, backgroundColor: theme.colors.background, color: theme.colors.text },
    clearFilters: { alignSelf: 'flex-start', paddingVertical: 8 },
    errorCard: { padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 16, gap: 8, backgroundColor: theme.colors.error + '15', borderColor: theme.colors.error + '40' },
    retryButton: { alignSelf: 'flex-start', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8, backgroundColor: theme.colors.error },
    loadingContainer: { alignItems: 'center', paddingVertical: 40 },
    emptyCard: { padding: 24, borderRadius: 16, borderWidth: 1, alignItems: 'center', gap: 12, marginTop: 20, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    profileCard: { borderRadius: 20, borderWidth: 1, overflow: 'hidden', marginBottom: 16, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    photoContainer: { position: 'relative', height: 320 },
    profilePhoto: { width: '100%', height: '100%', borderRadius: 0 },
    profilePhotoCollapsed: { height: 60 },
    photoIndicators: { position: 'absolute', bottom: 12, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 6 },
    photoIndicator: { width: 8, height: 8, borderRadius: 4 },
    photoIndicatorActive: { width: 24 },
    collapseButton: { position: 'absolute', top: 12, right: 12, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, backgroundColor: 'rgba(24,24,27,0.8)' },
    noPhoto: { height: 200, justifyContent: 'center', alignItems: 'center', borderRadius: 0, borderWidth: 1, borderStyle: 'dashed', backgroundColor: theme.colors.background, borderColor: theme.colors.border },
    cardContent: { padding: 16, gap: 12 },
    profileHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
    profileName: { fontSize: 18, fontWeight: '700', color: theme.colors.text },
    badges: { flexDirection: 'row', gap: 8, marginTop: 8 },
    badge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, borderWidth: 1 },
    badgeText: { fontSize: 11, fontWeight: '600' },
    bio: { fontSize: 14, lineHeight: 22, color: theme.colors.textSecondary },
    tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    tag: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.05)' },
    actions: { flexDirection: 'row', gap: 12, marginTop: 8 },
    actionButton: { flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, paddingVertical: 14, borderRadius: 16, borderWidth: 1 },
    primaryButton: { paddingVertical: 14, borderRadius: 16, alignItems: 'center', backgroundColor: theme.colors.primary },
    buttonText: { fontSize: 15, fontWeight: '700', color: '#fff' },
    authCard: { padding: 24, borderRadius: 20, backgroundColor: '#18181b', borderWidth: 1, borderColor: '#27272a', alignItems: 'center', gap: 16, marginTop: 40 },
    bottomActions: { position: 'absolute', bottom: 0, left: 0, right: 0, padding: 16, paddingBottom: 30, borderTopWidth: 0.5, flexDirection: 'row', justifyContent: 'center', backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border },
    undoButton: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12, borderRadius: 20, borderWidth: 1, borderColor: theme.colors.warning + '40' },
  } as const), [theme]);

  return (
    <SafeAreaView style={s.container}>
      <ScrollView
        contentContainerStyle={s.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={loadProfiles}
            colors={[theme.colors.primary]}
            progressBackgroundColor={theme.colors.surface}
          />
        }
      >
        <View style={s.header}>
          <View style={s.headerLeft}>
            <Text style={s.eyebrow}>{discoveryMode === 'server' ? t('discovery.serverSearchEyebrow') : t('discovery.demoProfilesNotice')}</Text>
            <Text style={s.title}>{discoveryMode === 'server' ? t('discovery.serverProfilesTitle') : t('discovery.demoProfilesNotice')}</Text>
            <Text style={s.caption}>{discoveryMode === 'server' ? t('discovery.realProfilesNote') : t('discovery.demoProfilesDescription')}</Text>
          </View>
          <TouchableOpacity style={s.modeToggle} onPress={() => setDiscoveryMode(discoveryMode === 'server' ? 'demo' : 'server')}>
            <Text style={{ color: theme.colors.text, fontSize: 13 }}>{discoveryMode === 'server' ? t('discovery.openDemo') : t('discovery.openServer')}</Text>
          </TouchableOpacity>
        </View>

        {dailyQuota && discoveryMode === 'server' && (
          <View style={s.quotaCard}>
            <Text style={{ color: theme.colors.primary, fontSize: 13 }}>{t('discovery.femaleDailyQuotaStatus').replace('{used}', String(dailyQuota.used)).replace('{limit}', String(dailyQuota.limit)).replace('{remaining}', String(dailyQuota.remaining))}</Text>
            {dailyQuota.remaining === 0 && <Text style={{ color: theme.colors.primary, fontSize: 13 }}>{t('discovery.quotaExhausted')}</Text>}
          </View>
        )}

        <View style={s.filterBar}>
          <Text style={s.caption}>{t('discovery.registeredProfiles')}{binaryProfiles.length ? ` · ${binaryProfiles.length}` : ''}</Text>
          <TouchableOpacity style={s.filterButton} onPress={() => setShowFilters(!showFilters)}>
            <Filter size={16} color={theme.colors.text} />
            <Text style={{ color: theme.colors.text, marginLeft: 4, fontSize: 13 }}>{t('discovery.filters')}</Text>
            {(Object.values(filters).filter(v => v !== 'all' && v !== 18 && v !== 99 && v !== 0 && v !== false).length > 0) && (
              <View style={s.filterBadge}>
                <Text style={s.badgeText}>{Object.values(filters).filter(v => v !== 'all' && v !== 18 && v !== 99 && v !== 0 && v !== false).length}</Text>
              </View>
            )}
          </TouchableOpacity>
        </View>

        {showFilters && (
          <View style={s.filterPanel}>
            <View style={s.filterRow}>
              <View style={s.filterField}>
                <Text style={s.filterLabel}>{t('discovery.country')}</Text>
                <Text style={s.filterValue}>{filters.country || t('discovery.anyCountry')}</Text>
              </View>
              <View style={s.filterField}>
                <Text style={s.filterLabel}>{t('discovery.city')}</Text>
                <Text style={s.filterValue}>{filters.city || t('discovery.anyCity')}</Text>
              </View>
            </View>
            <View style={s.filterRow}>
              <View style={s.filterField}>
                <Text style={s.filterLabel}>{t('discovery.ageFrom')}</Text>
                <Text style={s.filterValue}>{filters.minAge}</Text>
              </View>
              <View style={s.filterField}>
                <Text style={s.filterLabel}>{t('discovery.ageTo')}</Text>
                <Text style={s.filterValue}>{filters.maxAge}</Text>
              </View>
            </View>
            <View style={s.filterRow}>
              <View style={s.filterField}>
                <Text style={s.filterLabel}>{t('discovery.relationshipGoal')}</Text>
                <Text style={s.filterValue}>{filters.intent === 'all' ? t('discovery.any') : t(`discovery.${filters.intent}`)}</Text>
              </View>
              <View style={s.filterField}>
                <Text style={s.filterLabel}>{t('discovery.financialMatch')}</Text>
                <Text style={s.filterValue}>{filters.minFinancialAlignment > 0 ? `${filters.minFinancialAlignment}%` : t('discovery.doNotFilter')}</Text>
              </View>
            </View>
            <TouchableOpacity style={s.clearFilters} onPress={() => setFilters({ country: 'all', city: 'all', minAge: 18, maxAge: 99, intent: 'all', familyFormat: 'all', hasChildren: 'all', minFinancialAlignment: 0 })}>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('discovery.clearFilters')}</Text>
            </TouchableOpacity>
          </View>
        )}

        {error && (
          <View style={s.errorCard}>
            <Text style={{ color: theme.colors.error, fontSize: 13 }}>{error}</Text>
            <TouchableOpacity style={s.retryButton} onPress={loadProfiles}>
              <Text style={s.buttonText}>{t('discovery.retry')}</Text>
            </TouchableOpacity>
          </View>
        )}

        {isLoading && !refreshing && binaryProfiles.length === 0 && (
          <View style={s.loadingContainer}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={{ color: theme.colors.textMuted, marginTop: 8, fontSize: 13 }}>{t('discovery.searching')}</Text>
          </View>
        )}

        {binaryProfiles.length === 0 && !isLoading && !error && (
          <View style={s.emptyCard}>
            <Text style={s.title}>{t('discovery.noProfiles')}</Text>
            <Text style={s.caption}>{t('discovery.noProfilesDesc')}</Text>
            <TouchableOpacity style={s.primaryButton} onPress={loadProfiles}>
              <Text style={s.buttonText}>{t('discovery.retry')}</Text>
            </TouchableOpacity>
          </View>
        )}

        {binaryProfiles.map((profile, index) => (
          <ProfileCard
            key={profile.id}
            profile={profile}
            index={index}
            onLike={() => handleLike(profile)}
            onPass={() => handlePass(profile)}
            theme={theme}
            t={t}
            compatibility={calculateCompatibility(
              { marriage_and_kids: '', finances: '', free_time: '', conflict_resolution: '' },
              '',
              [],
              profile as any
            )}
          />
        ))}

        <View style={{ height: 100 }} />
      </ScrollView>

      <View style={s.bottomActions}>
        <TouchableOpacity style={s.undoButton} onPress={handleUndo} disabled={isLoading}>
          <RotateCcw size={18} color={theme.colors.warning} />
          <Text style={{ color: theme.colors.warning, marginLeft: 4, fontSize: 13 }}>{t('discovery.undoAction')}</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

function ProfileCard({ profile, onLike, onPass, theme, t, compatibility }: any) {
  const [collapsed, setCollapsed] = useState(false);
  const [photoIndex, setPhotoIndex] = useState(0);
  const photos = profile.photos?.length ? profile.photos : [profile.avatar];

  return (
    <View style={[{ backgroundColor: theme.colors.surface, borderColor: theme.colors.border, borderRadius: 20, borderWidth: 1, overflow: 'hidden', marginBottom: 16 }]}>
      {photos.length > 0 ? (
        <View style={{ position: 'relative', height: 320 }}>
          <Image
            source={{ uri: photos[photoIndex] }}
            style={[{ width: '100%', height: '100%', borderRadius: 0 }, collapsed && { height: 60 }]}
            resizeMode="cover"
          />
          {photos.length > 1 && (
            <View style={{ position: 'absolute', bottom: 12, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 6 }}>
              {photos.map((_, i) => (
                <View
                  key={i}
                  style={[
                    { width: 8, height: 8, borderRadius: 4 },
                    i === photoIndex && { width: 24 },
                    { backgroundColor: i === photoIndex ? theme.colors.primary : theme.colors.border }
                  ]}
                  onPress={() => setPhotoIndex(i)}
                />
              ))}
            </View>
          )}
          <TouchableOpacity
            style={[{ position: 'absolute', top: 12, right: 12, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, backgroundColor: 'rgba(24,24,27,0.8)' }]}
            onPress={() => setCollapsed(!collapsed)}
          >
            <Text style={{ color: theme.colors.text, fontSize: 13 }}>{collapsed ? t('discovery.expandPhoto') : t('discovery.collapsePhoto')}</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={[{ height: 200, justifyContent: 'center', alignItems: 'center', borderRadius: 0, borderWidth: 1, borderStyle: 'dashed', backgroundColor: theme.colors.background, borderColor: theme.colors.border }]}>
          <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('discovery.noPhotos')}</Text>
        </View>
      )}

      <View style={{ padding: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View>
            <Text style={{ color: theme.colors.text, fontSize: 18, fontWeight: '700' }}>{profile.name}, {profile.age}</Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{profile.city}, {profile.country}</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
            {compatibility.compatibilityScore && (
              <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, borderWidth: 1, backgroundColor: theme.colors.primary + '20', borderColor: theme.colors.primary + '40' }]}>
                <Heart size={10} color={theme.colors.primary} />
                <Text style={{ color: theme.colors.primary, fontSize: 11, fontWeight: '600' }}>{t('discovery.compatibility')} {compatibility.overallScore}%</Text>
              </View>
            )}
            {compatibility.financialAlignment !== null && (
              <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, borderWidth: 1, backgroundColor: theme.colors.accent + '20', borderColor: theme.colors.accent + '40' }]}>
                <DollarSign size={10} color={theme.colors.accent} />
                <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: '600' }}>{t('discovery.finance')} {compatibility.financialAlignment}%</Text>
              </View>
            )}
          </View>
        </View>

        {profile.bio && <Text style={{ color: theme.colors.textSecondary, fontSize: 14, lineHeight: 22 }}>{profile.bio}</Text>}

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {profile.intent === 'family_without_marriage' && <Tag text={t('discovery.familyWithoutMarriage')} color={theme.colors.warning} />}
          {profile.familyFormat === 'cohabitation' && <Tag text={t('discovery.cohabitation')} color={theme.colors.textMuted} />}
          {profile.hasChildren === true && <Tag text={t('discovery.hasChildren')} color={theme.colors.text} />}
          {profile.hasChildren === false && <Tag text={t('discovery.noChildren')} color={theme.colors.textMuted} />}
          {profile.wantsChildren === 'yes' && <Tag text={t('discovery.childrenWant')} color={theme.colors.text} />}
          {profile.wantsChildren === 'no' && <Tag text={t('discovery.childrenNoWant')} color={theme.colors.textMuted} />}
        </View>

        {(profile.occupation || profile.education) && (
          <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{[profile.occupation, profile.education].filter(Boolean).join(' · ')}</Text>
        )}

        {profile.languages?.length && (
          <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('discovery.languages')}: {profile.languages.join(', ')}</Text>
        )}

        <View style={{ flexDirection: 'row', gap: 12, marginTop: 8 }}>
          <TouchableOpacity style={[{ flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, paddingVertical: 14, borderRadius: 16, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]} onPress={onPass}>
            <X size={20} color={theme.colors.textMuted} />
            <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('discovery.pass')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[{ flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, paddingVertical: 14, borderRadius: 16, borderWidth: 1, backgroundColor: theme.colors.primary }]} onPress={onLike}>
            <Heart size={20} color={theme.colors.primary} fill={theme.colors.primary} />
            <Text style={{ color: theme.colors.text, fontSize: 13 }}>{t('discovery.like')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

function Tag({ text, color }: { text: string; color: string }) {
  return (
    <View style={[{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.05)' }]}>
      <Text style={{ color, fontSize: 10 }}>{text}</Text>
    </View>
  );
}