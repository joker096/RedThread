import { Tabs } from 'expo-router';
import { useTheme } from '../../src/theme/ThemeContext';
import { useI18n } from '../../src/i18n/I18nContext';
import { useUISettingsStore } from '../../src/store/appStore';
import { Heart, Brain, MessageCircle, ShieldCheck, Crown, DollarSign } from 'lucide-react-native';
import { Colors } from '../../src/theme/colors';
import React from 'react';
import { Platform } from 'react-native';

export default function TabsLayout() {
  const { theme } = useTheme();
  const { t } = useI18n();
  const { activeTab, setActiveTab } = useUISettingsStore();

  const tabs = [
    { name: 'index', title: t('common.discovery'), icon: Heart, testID: 'nav-discovery' },
    { name: 'tests', title: t('common.tests'), icon: Brain, testID: 'nav-tests' },
    { name: 'chats', title: t('common.chats'), icon: MessageCircle, testID: 'nav-chats' },
    { name: 'safety', title: t('common.safety'), icon: ShieldCheck, testID: 'nav-safety' },
    { name: 'monetization', title: t('common.monetization'), icon: DollarSign, testID: 'nav-monetization' },
  ] as const;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.colors.primary,
        tabBarInactiveTintColor: theme.colors.textMuted,
        tabBarStyle: {
          backgroundColor: theme.colors.surfaceElevated,
          borderTopWidth: 0.5,
          borderTopColor: theme.colors.border,
          height: 70,
          paddingBottom: Platform.OS === 'ios' ? 10 : 0,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '600',
          marginTop: 2,
        },
        tabBarIconStyle: {
          marginBottom: 2,
        },
      }}
    >
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            tabBarIcon: ({ focused, color }) => (
              <tab.icon
                size={24}
                color={focused ? theme.colors.primary : theme.colors.textMuted}
                strokeWidth={focused ? 2.5 : 2}
              />
            ),
          }}
        />
      ))}
    </Tabs>
  );
}