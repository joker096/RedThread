import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from './theme/ThemeContext';
import { I18nProvider } from './i18n/I18nContext';
import { useAuthStore } from './store/appStore';
import { useEffect } from 'react';
import { api } from './api/client';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export function Providers({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, sessionToken, setAuth, clearAuth, setLoading } = useAuthStore();

  useEffect(() => {
    const initAuth = async () => {
      setLoading(true);
      try {
        if (Platform.OS === 'web') {
          return;
        }
        const token = await SecureStore.getItemAsync('nit_session');
        if (token) {
          const response = await api.get<{ user: any }>('/api/auth/me');
          setAuth(response.user, token);
        }
      } catch {
        await SecureStore.deleteItemAsync('nit_session');
        clearAuth();
      } finally {
        setLoading(false);
      }
    };
    initAuth();
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <I18nProvider>
              {children}
            </I18nProvider>
          </ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}