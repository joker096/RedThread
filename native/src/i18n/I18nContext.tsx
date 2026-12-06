import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { i18n, type Locale, availableLocales, t, setLocale } from '../i18n';

interface I18nContextType {
  locale: Locale;
  t: typeof t;
  setLocale: (locale: Locale) => void;
  availableLocales: readonly Locale[];
}

const I18nContext = createContext<I18nContextType | undefined>(undefined);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('ru');
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const loadLocale = async () => {
      if (Platform.OS !== 'web') {
        const saved = await SecureStore.getItemAsync('locale');
        if (saved && availableLocales.includes(saved as Locale)) {
          setLocaleState(saved as Locale);
          i18n.locale = saved as Locale;
        }
      }
    };
    loadLocale();
  }, []);

  const changeLocale = (newLocale: Locale) => {
    setLocaleState(newLocale);
    i18n.locale = newLocale;
    if (Platform.OS !== 'web') {
      SecureStore.setItemAsync('locale', newLocale);
    }
  };

  return (
    <I18nContext.Provider value={{ locale, t, setLocale: changeLocale, availableLocales }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return context;
}