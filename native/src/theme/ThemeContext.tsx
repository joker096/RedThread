import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import { Colors, type ColorScheme, createTheme, type Theme } from './index';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

interface ThemeContextType {
  theme: Theme;
  colorScheme: ColorScheme;
  toggleTheme: () => void;
  setColorScheme: (scheme: ColorScheme) => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemScheme = useColorScheme() ?? 'dark';
  const [colorScheme, setColorSchemeState] = useState<ColorScheme>(systemScheme);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const loadTheme = async () => {
      if (Platform.OS !== 'web') {
        const saved = await SecureStore.getItemAsync('color-scheme');
        if (saved && (saved === 'light' || saved === 'dark' || saved === 'system')) {
          setColorSchemeState(saved as ColorScheme);
        }
      }
    };
    loadTheme();
  }, []);

  useEffect(() => {
    if (!mounted) return;
    if (Platform.OS !== 'web') {
      SecureStore.setItemAsync('color-scheme', colorScheme);
    }
  }, [colorScheme, mounted]);

  const effectiveScheme = colorScheme === 'system' ? systemScheme : colorScheme;
  const theme = createTheme(effectiveScheme);

  const toggleTheme = () => {
    setColorSchemeState(prev => prev === 'light' ? 'dark' : 'light');
  };

  const setColorScheme = (scheme: ColorScheme) => {
    setColorSchemeState(scheme);
  };

  return (
    <ThemeContext.Provider value={{ theme, colorScheme, toggleTheme, setColorScheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}