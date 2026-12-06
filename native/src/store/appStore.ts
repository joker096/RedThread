import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { UserProfile, ChatThread, MatchData, Gender, RelationshipGoal, AdStats } from '@vow/shared';

interface AuthState {
  user: UserProfile | null;
  sessionToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  setAuth: (user: UserProfile, token: string) => void;
  clearAuth: () => void;
  setLoading: (loading: boolean) => void;
}

interface DiscoveryState {
  profiles: UserProfile[];
  filteredProfiles: UserProfile[];
  currentGender: Gender;
  discoveryMode: 'server' | 'demo';
  filters: {
    minAge: number;
    maxAge: number;
    minCompatibility: number;
    onlyVerified: boolean;
    country: string;
    city: string;
    intent: string;
    minFinancialAlignment: number;
    familyFormat: string;
    hasChildren: string;
  };
  dailyQuota: { limit: number; used: number; remaining: number; timezone: 'UTC' } | null;
  isLoading: boolean;
  error: string | null;
  setProfiles: (profiles: UserProfile[]) => void;
  setFilteredProfiles: (profiles: UserProfile[]) => void;
  setCurrentGender: (gender: Gender) => void;
  setDiscoveryMode: (mode: 'server' | 'demo') => void;
  setFilters: (filters: Partial<DiscoveryState['filters']>) => void;
  setDailyQuota: (quota: DiscoveryState['dailyQuota']) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
}

interface ChatState {
  threads: ChatThread[];
  activeThreadId: string | null;
  unreadCount: number;
  isLoading: boolean;
  setThreads: (threads: ChatThread[]) => void;
  addThread: (thread: ChatThread) => void;
  updateThread: (id: string, updates: Partial<ChatThread>) => void;
  removeThread: (id: string) => void;
  setActiveThread: (id: string | null) => void;
  addMessage: (threadId: string, message: ChatThread['messages'][0]) => void;
  setUnreadCount: (count: number) => void;
  setLoading: (loading: boolean) => void;
}

interface MatchesState {
  matches: MatchData[];
  isLoading: boolean;
  error: string | null;
  setMatches: (matches: MatchData[]) => void;
  addMatch: (match: MatchData) => void;
  removeMatch: (id: string) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
}

interface UISettings {
  theme: 'light' | 'dark' | 'system';
  locale: string;
  activeTab: 'discovery' | 'tests' | 'chats' | 'safety' | 'monetization';
  showDemoChats: boolean;
  isLadyPremium: boolean;
  superLikesCount: number;
  boostActive: boolean;
  adStats: AdStats;
  setTheme: (theme: UISettings['theme']) => void;
  setLocale: (locale: string) => void;
  setActiveTab: (tab: UISettings['activeTab']) => void;
  setShowDemoChats: (show: boolean) => void;
  setIsLadyPremium: (premium: boolean) => void;
  setSuperLikesCount: (count: number) => void;
  setBoostActive: (active: boolean) => void;
  setAdStats: (stats: AdStats) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      sessionToken: null,
      isAuthenticated: false,
      isLoading: false,
      setAuth: (user, token) => set({ user, sessionToken: token, isAuthenticated: true, isLoading: false }),
      clearAuth: () => set({ user: null, sessionToken: null, isAuthenticated: false, isLoading: false }),
      setLoading: (loading) => set({ isLoading: loading }),
    }),
    {
      name: 'auth-storage',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ user: state.user, sessionToken: state.sessionToken, isAuthenticated: state.isAuthenticated }),
    }
  )
);

export const useDiscoveryStore = create<DiscoveryState>()(
  persist(
    (set) => ({
      profiles: [],
      filteredProfiles: [],
      currentGender: 'female',
      discoveryMode: 'demo',
      filters: {
        minAge: 18,
        maxAge: 99,
        minCompatibility: 70,
        onlyVerified: false,
        country: 'all',
        city: 'all',
        intent: 'all',
        minFinancialAlignment: 0,
        familyFormat: 'all',
        hasChildren: 'all',
      },
      dailyQuota: null,
      isLoading: false,
      error: null,
      setProfiles: (profiles) => set({ profiles, filteredProfiles: profiles }),
      setFilteredProfiles: (filteredProfiles) => set({ filteredProfiles }),
      setCurrentGender: (currentGender) => set({ currentGender }),
      setDiscoveryMode: (discoveryMode) => set({ discoveryMode }),
      setFilters: (filters) => set((state) => ({ filters: { ...state.filters, ...filters } })),
      setDailyQuota: (dailyQuota) => set({ dailyQuota }),
      setLoading: (isLoading) => set({ isLoading }),
      setError: (error) => set({ error }),
    }),
    {
      name: 'discovery-storage',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        currentGender: state.currentGender,
        discoveryMode: state.discoveryMode,
        filters: state.filters,
      }),
    }
  )
);

export const useChatStore = create<ChatState>()(
  persist(
    (set) => ({
      threads: [],
      activeThreadId: null,
      unreadCount: 0,
      isLoading: false,
      setThreads: (threads) => set({ threads, unreadCount: threads.reduce((acc, t) => acc + t.unreadCount, 0) }),
      addThread: (thread) => set((state) => ({
        threads: [thread, ...state.threads],
        unreadCount: state.unreadCount + thread.unreadCount,
      })),
      updateThread: (id, updates) => set((state) => ({
        threads: state.threads.map(t => t.id === id ? { ...t, ...updates } : t),
      })),
      removeThread: (id) => set((state) => {
        const thread = state.threads.find(t => t.id === id);
        return {
          threads: state.threads.filter(t => t.id !== id),
          unreadCount: thread ? state.unreadCount - thread.unreadCount : state.unreadCount,
        };
      }),
      setActiveThread: (activeThreadId) => set({ activeThreadId }),
      addMessage: (threadId, message) => set((state) => ({
        threads: state.threads.map(t => t.id === threadId ? { ...t, messages: [...t.messages, message], lastMessage: `Вы: ${message.text}`, lastMessageTime: 'Только что' } : t),
      })),
      setUnreadCount: (unreadCount) => set({ unreadCount }),
      setLoading: (isLoading) => set({ isLoading }),
    }),
    {
      name: 'chat-storage',
      storage: createJSONStorage(() => AsyncStorage),
    }
  )
);

export const useMatchesStore = create<MatchesState>()(
  persist(
    (set) => ({
      matches: [],
      isLoading: false,
      error: null,
      setMatches: (matches) => set({ matches }),
      addMatch: (match) => set((state) => ({ matches: [match, ...state.matches] })),
      removeMatch: (id) => set((state) => ({ matches: state.matches.filter(m => m.id !== id) })),
      setLoading: (isLoading) => set({ isLoading }),
      setError: (error) => set({ error }),
    }),
    {
      name: 'matches-storage',
      storage: createJSONStorage(() => AsyncStorage),
    }
  )
);

export const useUISettingsStore = create<UISettings>()(
  persist(
    (set) => ({
      theme: 'dark',
      locale: 'ru',
      activeTab: 'discovery',
      showDemoChats: false,
      isLadyPremium: false,
      superLikesCount: 0,
      boostActive: false,
      adStats: { impressions: 0, clicks: 0, rewardedWatched: 0, estimatedRevenueRub: 0, averageEcpmRub: 0 },
      setTheme: (theme) => set({ theme }),
      setLocale: (locale) => set({ locale }),
      setActiveTab: (activeTab) => set({ activeTab }),
      setShowDemoChats: (showDemoChats) => set({ showDemoChats }),
      setIsLadyPremium: (isLadyPremium) => set({ isLadyPremium }),
      setSuperLikesCount: (superLikesCount) => set({ superLikesCount }),
      setBoostActive: (boostActive) => set({ boostActive }),
      setAdStats: (adStats) => set({ adStats }),
    }),
    {
      name: 'ui-settings',
      storage: createJSONStorage(() => AsyncStorage),
    }
  )
);

export const useStore = () => ({
  auth: useAuthStore(),
  discovery: useDiscoveryStore(),
  chat: useChatStore(),
  matches: useMatchesStore(),
  ui: useUISettingsStore(),
});