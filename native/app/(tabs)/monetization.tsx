import { View, Text, ScrollView, TouchableOpacity, SafeAreaView, Switch } from 'react-native';
import { useAuthStore, useUISettingsStore } from '../../src/store/appStore';
import { useTheme } from '../../src/theme/ThemeContext';
import { useI18n } from '../../src/i18n/I18nContext';
import { DollarSign, Crown, Crown as CrownIcon, TrendingUp, TrendingDown, Activity, CreditCard, Gift, Zap, Shield, Star, CheckCircle, XCircle, MoreHorizontal, Settings, ArrowRight, Download, Info, AlertCircle, MapPin, Calendar, Clock } from 'lucide-react-native';
import { shouldShowAds } from '@vow/shared';
import { useState, useMemo } from 'react';

export default function MonetizationScreen() {
  const { theme } = useTheme();
  const { t } = useI18n();
  const { isAuthenticated, user } = useAuthStore();
  const { activeTab, setActiveTab, isLadyPremium, superLikesCount, boostActive, adStats, setIsLadyPremium, setSuperLikesCount, setBoostActive } = useUISettingsStore();
  const [selectedPlan, setSelectedPlan] = useState<'monthly' | 'quarterly' | 'lifetime'>('monthly');

  const adConfig = shouldShowAds(isLadyPremium, user?.gender === 'male');
  const plans = [
    { id: 'monthly', title: t('monetization.monthly'), price: '₽299', period: t('monetization.perMonth'), features: [t('monetization.noAds'), t('monetization.unlimitedSuperLikes'), t('monetization.priorityVisibility'), t('monetization.advancedFilters')], popular: false },
    { id: 'quarterly', title: t('monetization.quarterly'), price: '₽799', period: t('monetization.perQuarter'), features: [t('monetization.noAds'), t('monetization.unlimitedSuperLikes'), t('monetization.priorityVisibility'), t('monetization.advancedFilters'), t('monetization.save33')], popular: true },
    { id: 'lifetime', title: t('monetization.lifetime'), price: '₽4,999', period: t('monetization.oneTime'), features: [t('monetization.noAds'), t('monetization.unlimitedSuperLikes'), t('monetization.priorityVisibility'), t('monetization.advancedFilters'), t('monetization.lifetimeAccess')], popular: false },
  ];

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
            <DollarSign size={48} color={theme.colors.primary} />
            <Text style={{ color: theme.colors.text, fontSize: 20, fontWeight: '900', marginTop: 16 }}>{t('monetization.title')}</Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 15, marginTop: 8, textAlign: 'center', lineHeight: 22 }}>{t('monetization.subtitle')}</Text>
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
    header: { flexDirection: 'row', gap: 12, marginBottom: 20 },
    headerIcon: { width: 56, height: 56, borderRadius: 18, justifyContent: 'center', alignItems: 'center', backgroundColor: theme.colors.primary + '20' },
    authCard: { padding: 32, borderRadius: 24, borderWidth: 1, alignItems: 'center', gap: 16, marginTop: 40, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    infoCard: { flexDirection: 'row', padding: 16, borderRadius: 16, borderWidth: 1, gap: 12, backgroundColor: theme.colors.accent + '15', borderColor: theme.colors.accent + '40' },
    infoRow: { flexDirection: 'row', gap: 12 },
    infoIcon: { width: 44, height: 44, borderRadius: 12, justifyContent: 'center', alignItems: 'center', backgroundColor: theme.colors.accent + '20' },
    infoTitle: { fontSize: 15, fontWeight: '700', color: theme.colors.text },
    sectionCard: { padding: 20, borderRadius: 20, borderWidth: 1, marginBottom: 16, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    sectionHeader: { flexDirection: 'row', gap: 12, marginBottom: 16 },
    sectionIcon: { width: 44, height: 44, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
    sectionTitleContainer: { flex: 1 },
    sectionTitle: { fontSize: 17, fontWeight: '700', color: theme.colors.text },
    vipStatus: { marginBottom: 16 },
    statusBadge: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 20, borderWidth: 1, alignSelf: 'flex-start' },
    vipBenefits: { gap: 12, marginBottom: 16 },
    vipBenefit: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12, backgroundColor: theme.colors.background },
    benefitIcon: { width: 40, height: 40, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
    benefitTitle: { fontSize: 15, fontWeight: '600', flex: 1, color: theme.colors.text },
    plansContainer: { gap: 12 },
    planCard: { padding: 20, borderRadius: 20, borderWidth: 1, position: 'relative' },
    popularBadge: { position: 'absolute', top: -8, right: 16, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: theme.colors.primary },
    badgeText: { fontSize: 11, fontWeight: '700', color: '#fff' },
    planHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 16 },
    planTitle: { fontSize: 17, fontWeight: '700', color: theme.colors.text },
    planPrice: { alignItems: 'flex-end' },
    planFeatures: { gap: 10 },
    featureItem: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
    statCard: { flex: 1, minWidth: '45%', padding: 16, borderRadius: 16, borderWidth: 1, alignItems: 'center', backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    statIcon: { width: 48, height: 48, borderRadius: 14, justifyContent: 'center', alignItems: 'center', marginBottom: 8 },
    statValue: { fontSize: 22, fontWeight: '900', color: theme.colors.text },
    demoAdBanner: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, borderRadius: 16, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    adBannerContent: { flexDirection: 'row', gap: 12 },
    adIcon: { width: 40, height: 40, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
    adTitle: { fontSize: 15, fontWeight: '700', color: theme.colors.text },
    adCta: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, backgroundColor: theme.colors.primary },
    demoNotice: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 16, borderRadius: 16, borderWidth: 1 },
    boostControls: { gap: 12 },
    boostItem: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 16, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    boostIcon: { width: 48, height: 48, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
    boostContent: { flex: 1 },
    boostTitle: { fontSize: 15, fontWeight: '700', color: theme.colors.text },
    boostCounter: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    counterButton: { padding: 8 },
    primaryButton: { paddingVertical: 14, borderRadius: 14, alignItems: 'center', backgroundColor: theme.colors.primary },
    secondaryButton: { paddingVertical: 14, borderRadius: 14, borderWidth: 1, alignItems: 'center', backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    buttonText: { fontSize: 15, fontWeight: '700', color: '#fff' },
  } as const), [theme]);

  return (
    <SafeAreaView style={s.container}>
      <ScrollView contentContainerStyle={s.scrollContent}>
        <View style={s.header}>
          <View style={s.headerIcon}>
            <DollarSign size={28} color={theme.colors.primary} />
          </View>
          <View>
            <Text style={{ color: theme.colors.text, fontSize: 28, fontWeight: '900' }}>{t('monetization.title')}</Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 15, lineHeight: 22 }}>{t('monetization.subtitle')}</Text>
          </View>
        </View>

        {user?.gender === 'male' && (
          <View style={s.infoCard}>
            <View style={s.infoRow}>
              <View style={s.infoIcon}>
                <Shield size={20} color={theme.colors.accent} />
              </View>
              <View>
                <Text style={s.infoTitle}>{t('monetization.freeForMen')}</Text>
                <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('monetization.freeForMenDesc')}</Text>
              </View>
            </View>
          </View>
        )}

        <View style={s.sectionCard}>
          <View style={s.sectionHeader}>
            <View style={[s.sectionIcon, { backgroundColor: theme.colors.warning + '20' }]}>
              <CrownIcon size={24} color={theme.colors.warning} />
            </View>
            <View style={s.sectionTitleContainer}>
              <Text style={s.sectionTitle}>{t('monetization.ladyVip')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('monetization.ladyVipDesc')}</Text>
            </View>
          </View>

          <View style={s.vipStatus}>
            <View style={[
              s.statusBadge,
              { backgroundColor: isLadyPremium ? theme.colors.accent + '20' : theme.colors.warning + '20', borderColor: isLadyPremium ? theme.colors.accent + '40' : theme.colors.warning + '40' }
            ]}>
              <Text style={{ color: isLadyPremium ? theme.colors.accent : theme.colors.warning, fontWeight: '700', fontSize: 13 }}>
                {isLadyPremium ? t('monetization.vipActive') : t('monetization.vipInactive')}
              </Text>
            </View>
          </View>

          {isLadyPremium ? (
            <View style={s.vipBenefits}>
              <VipBenefit icon={XCircle} iconColor={theme.colors.accent} title={t('monetization.noAds')} active />
              <VipBenefit icon={Zap} iconColor={theme.colors.warning} title={t('monetization.unlimitedSuperLikes')} active />
              <VipBenefit icon={Star} iconColor={theme.colors.warning} title={t('monetization.priorityVisibility')} active />
              <VipBenefit icon={Settings} iconColor={theme.colors.primary} title={t('monetization.advancedFilters')} active />
            </View>
          ) : (
            <View style={s.plansContainer}>
              {plans.map((plan) => (
                <PlanCard
                  key={plan.id}
                  plan={plan}
                  selected={selectedPlan === plan.id}
                  onSelect={() => setSelectedPlan(plan.id)}
                  theme={theme}
                />
              ))}
            </View>
          )}

          <TouchableOpacity style={s.primaryButton} onPress={() => setIsLadyPremium(!isLadyPremium)}>
            <Text style={s.buttonText}>{isLadyPremium ? t('monetization.vipActive') : t('monetization.getPremium')}</Text>
          </TouchableOpacity>
        </View>

        <View style={s.sectionCard}>
          <View style={s.sectionHeader}>
            <View style={[s.sectionIcon, { backgroundColor: theme.colors.primary + '20' }]}>
              <Activity size={24} color={theme.colors.primary} />
            </View>
            <View style={s.sectionTitleContainer}>
              <Text style={s.sectionTitle}>{t('monetization.adStats')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('monetization.adStatsDesc')}</Text>
            </View>
          </View>

          <View style={s.statsGrid}>
            <StatCard icon={Activity} iconColor={theme.colors.primary} title={t('monetization.impressions')} value={adStats.impressions.toLocaleString()} color={theme.colors.primary} />
            <StatCard icon={TrendingUp} iconColor={theme.colors.accent} title={t('monetization.clicks')} value={adStats.clicks.toLocaleString()} color={theme.colors.accent} />
            <StatCard icon={Gift} iconColor={theme.colors.warning} title={t('monetization.rewardedWatched')} value={adStats.rewardedWatched.toLocaleString()} color={theme.colors.warning} />
            <StatCard icon={CreditCard} iconColor={theme.colors.primary} title={t('monetization.estimatedRevenue')} value={`${adStats.estimatedRevenueRub.toLocaleString()} ₽`} color={theme.colors.primary} />
          </View>

          {adConfig.showBanners && (
            <View style={s.demoAdBanner}>
              <View style={s.adBannerContent}>
                <View style={[s.adIcon, { backgroundColor: theme.colors.primary + '20' }]}>
                  <DollarSign size={20} color={theme.colors.primary} />
                </View>
                <View>
                  <Text style={s.adTitle}>{t('monetization.sponsoredContent')}</Text>
                  <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{t('monetization.sponsoredContentDesc')}</Text>
                </View>
              </View>
              <TouchableOpacity style={s.adCta}>
                <Text style={s.buttonText}>{t('monetization.learnMore')}</Text>
              </TouchableOpacity>
            </View>
          )}

          <TouchableOpacity style={s.secondaryButton}>
            <Text style={{ color: theme.colors.text }}>{t('monetization.manageSubscription')}</Text>
          </TouchableOpacity>
        </View>

        <View style={s.sectionCard}>
          <View style={s.sectionHeader}>
            <View style={[s.sectionIcon, { backgroundColor: theme.colors.accent + '20' }]}>
              <Zap size={24} color={theme.colors.accent} />
            </View>
            <View style={s.sectionTitleContainer}>
              <Text style={s.sectionTitle}>{t('monetization.boosts')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, lineHeight: 20 }}>{t('monetization.boostsDesc')}</Text>
            </View>
          </View>

          <View style={s.boostControls}>
            <BoostControl
              icon={Star}
              iconColor={theme.colors.warning}
              title={t('monetization.superLikes')}
              subtitle={t('monetization.superLikesDesc')}
              count={superLikesCount}
              onIncrement={() => setSuperLikesCount(c => c + 1)}
              onDecrement={() => setSuperLikesCount(c => Math.max(0, c - 1))}
              color={theme.colors.warning}
            />
            <BoostControl
              icon={Activity}
              iconColor={theme.colors.primary}
              title={t('monetization.profileBoost')}
              subtitle={t('monetization.profileBoostDesc')}
              active={boostActive}
              onToggle={() => setBoostActive(!boostActive)}
              color={theme.colors.primary}
            />
          </View>

          <TouchableOpacity style={s.secondaryButton}>
            <Text style={{ color: theme.colors.text }}>{t('monetization.watchAdForBoost')}</Text>
          </TouchableOpacity>
        </View>

        <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 16, borderRadius: 16, borderWidth: 1, backgroundColor: theme.colors.warning + '15', borderColor: theme.colors.warning + '40' }]}>
          <AlertCircle size={20} color={theme.colors.warning} />
          <Text style={{ color: theme.colors.warning, flex: 1, fontSize: 13 }}>{t('monetization.demoModeDesc')}</Text>
        </View>

        <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 16, borderRadius: 16, borderWidth: 1, backgroundColor: theme.colors.primary + '15', borderColor: theme.colors.primary + '40' }]}>
          <Info size={20} color={theme.colors.primary} />
          <Text style={{ color: theme.colors.primary, flex: 1, fontSize: 13 }}>{t('monetization.sandboxNotice')}</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function VipBenefit({ icon: Icon, iconColor, title, active }: any) {
  const { theme } = useTheme();
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12, backgroundColor: theme.colors.background }]}>
      <View style={[{ width: 40, height: 40, borderRadius: 12, justifyContent: 'center', alignItems: 'center', backgroundColor: active ? iconColor + '20' : theme.colors.border + '40' }]}>
        <Icon size={20} color={active ? iconColor : theme.colors.textMuted} />
      </View>
      <Text style={[{ fontSize: 15, fontWeight: '600', flex: 1, color: active ? theme.colors.text : theme.colors.textMuted }]}>{title}</Text>
      {active && <CheckCircle size={20} color={theme.colors.accent} />}
    </View>
  );
}

function PlanCard({ plan, selected, onSelect, theme }: any) {
  return (
    <TouchableOpacity style={[
      { padding: 20, borderRadius: 20, borderWidth: 1, position: 'relative' },
      {
        backgroundColor: selected ? theme.colors.primary + '15' : theme.colors.background,
        borderColor: selected ? theme.colors.primary : theme.colors.border,
        borderWidth: selected ? 2 : 1,
      }
    ]} onPress={onSelect}>
      {plan.popular && (
        <View style={[{ position: 'absolute', top: -8, right: 16, backgroundColor: theme.colors.primary, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 }]}>
          <Text style={{ fontSize: 11, fontWeight: '700', color: '#fff' }}>{'Popular'}</Text>
        </View>
      )}
      <View style={[{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 16 }]}>
        <Text style={[{ fontSize: 17, fontWeight: '700', color: theme.colors.text }]}>{plan.title}</Text>
        <View style={[{ alignItems: 'flex-end' }]}>
          <Text style={{ color: theme.colors.text, fontSize: 28, fontWeight: '900' }}>{plan.price}</Text>
          <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{plan.period}</Text>
        </View>
      </View>
      <View style={[{ gap: 10 }]}>
        {plan.features.map((feature: string, i: number) => (
          <View key={i} style={[{ flexDirection: 'row', alignItems: 'center', gap: 8 }]}>
            <CheckCircle size={16} color={theme.colors.accent} />
            <Text style={{ color: theme.colors.text, fontSize: 13 }}>{feature}</Text>
          </View>
        ))}
      </View>
    </TouchableOpacity>
  );
}

function StatCard({ icon: Icon, iconColor, title, value, color }: any) {
  const { theme } = useTheme();
  return (
    <View style={[{ flex: 1, minWidth: '45%', padding: 16, borderRadius: 16, borderWidth: 1, alignItems: 'center', backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
      <View style={[{ width: 48, height: 48, borderRadius: 14, justifyContent: 'center', alignItems: 'center', marginBottom: 8, backgroundColor: color + '20' }]}>
        <Icon size={22} color={color} />
      </View>
      <Text style={[{ fontSize: 22, fontWeight: '900', color: theme.colors.text }]}>{value}</Text>
      <Text style={[{ fontSize: 13, color: theme.colors.textMuted }]}>{title}</Text>
    </View>
  );
}

function BoostControl({ icon: Icon, iconColor, title, subtitle, count, onIncrement, onDecrement, active, onToggle, color }: any) {
  const { theme } = useTheme();
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 16, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
      <View style={[{ width: 48, height: 48, borderRadius: 14, justifyContent: 'center', alignItems: 'center', backgroundColor: iconColor + '20' }]}>
        <Icon size={24} color={iconColor} />
      </View>
      <View style={[{ flex: 1 }]}>
        <Text style={[{ fontSize: 15, fontWeight: '700', color: theme.colors.text }]}>{title}</Text>
        <Text style={[{ fontSize: 13, color: theme.colors.textMuted }]}>{subtitle}</Text>
      </View>
      {count !== undefined ? (
        <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
          <TouchableOpacity style={[{ padding: 8 }]} onPress={onDecrement} disabled={count <= 0}>
            <XCircle size={20} color={count > 0 ? color : theme.colors.textMuted} />
          </TouchableOpacity>
          <Text style={{ color: theme.colors.text, fontSize: 18, fontWeight: '700', minWidth: 40, textAlign: 'center' }}>{count}</Text>
          <TouchableOpacity style={[{ padding: 8 }]} onPress={onIncrement}>
            <Star size={20} color={color} fill={color} />
          </TouchableOpacity>
        </View>
      ) : (
        <Switch
          value={active}
          onValueChange={onToggle}
          trackColor={{ false: theme.colors.border, true: color }}
          thumbColor={active ? color : theme.colors.textMuted}
        />
      )}
    </View>
  );
}