import { View, Text, ScrollView, TouchableOpacity, SafeAreaView, TextInput, Platform, FlatList } from 'react-native';
import { useChatStore, useMatchesStore, useAuthStore, useUISettingsStore } from '../../src/store/appStore';
import { useTheme } from '../../src/theme/ThemeContext';
import { useI18n } from '../../src/i18n/I18nContext';
import { MessageCircle, Send, Calendar, Clock, ChevronLeft, AlertCircle, CheckCircle, XCircle, MoreVertical, ShieldCheck, Crown, DollarSign, MapPin } from 'lucide-react-native';
import { useState, useEffect, useRef, useMemo } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { ru } from 'date-fns/locale';

export default function ChatsScreen() {
  const { theme } = useTheme();
  const { t } = useI18n();
  const { threads, activeThreadId, unreadCount, setActiveThread, addMessage, setThreads } = useChatStore();
  const { matches, setMatches } = useMatchesStore();
  const { isAuthenticated, user } = useAuthStore();
  const { activeTab, setActiveTab, showDemoChats, setShowDemoChats, isLadyPremium } = useUISettingsStore();
  const [messageText, setMessageText] = useState('');
  const [showDateInvite, setShowDateInvite] = useState(false);
  const [dateInvite, setDateInvite] = useState({ place: '', day: '', time: '' });
  const messagesEndRef = useRef(null);
  const flatListRef = useRef<FlatList<any>>(null);

  const activeThread = threads.find(t => t.id === activeThreadId);
  const sortedThreads = [...threads].sort((a, b) => new Date(b.lastMessageTime).getTime() - new Date(a.lastMessageTime).getTime());

  useEffect(() => {
    if (activeThreadId && flatListRef.current) {
      flatListRef.current.scrollToEnd({ animated: true });
    }
  }, [activeThread?.messages.length]);

  const scrollToBottom = () => {
    (messagesEndRef.current as any)?.scrollIntoView?.({ animated: true });
  };

  const handleSendMessage = () => {
    if (!messageText.trim() || !activeThreadId) return;
    addMessage(activeThreadId, {
      id: `msg_${Date.now()}`,
      senderId: 'current_user',
      text: messageText.trim(),
      timestamp: new Date().toISOString(),
    });
    setMessageText('');
    scrollToBottom();
  };

  const handleSendDateInvite = () => {
    if (!dateInvite.place || !dateInvite.day || !dateInvite.time || !activeThreadId) return;
    const inviteMessage = {
      id: `invite_${Date.now()}`,
      senderId: 'current_user',
      text: `${t('chat.dateInvite')}: ${dateInvite.place} (${dateInvite.day}, ${dateInvite.time})`,
      timestamp: new Date().toISOString(),
      isDateInvite: true,
      dateInviteDetails: { ...dateInvite, status: 'pending' as const },
    };
    addMessage(activeThreadId, inviteMessage);
    setShowDateInvite(false);
    setDateInvite({ place: '', day: '', time: '' });
    scrollToBottom();
  };

  const formatTime = (timestamp: string) => {
    try {
      return formatDistanceToNow(new Date(timestamp), { addSuffix: true, locale: ru });
    } catch {
      return timestamp;
    }
  };

  if (!isAuthenticated) {
    const s = useMemo(() => ({
      container: { flex: 1, backgroundColor: theme.colors.background },
      scrollContent: { padding: 16, paddingBottom: 100 },
      authCard: { padding: 32, borderRadius: 24, borderWidth: 1, alignItems: 'center', gap: 16, marginTop: 40, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    }), [theme]);
    return (
      <SafeAreaView style={s.container}>
        <ScrollView contentContainerStyle={s.scrollContent}>
          <View style={s.authCard}>
            <MessageCircle size={48} color={theme.colors.primary} />
            <Text style={{ color: theme.colors.text, fontSize: 20, fontWeight: '900', marginTop: 16 } as const}>{t('chat.title')}</Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 15, marginTop: 8, textAlign: 'center', lineHeight: 22 } as const}>{t('chat.noMatchesDesc')}</Text>
            <TouchableOpacity style={{ paddingVertical: 14, borderRadius: 16, alignItems: 'center', backgroundColor: theme.colors.primary, marginTop: 24 } as const} onPress={() => setActiveTab('tests')}>
              <Text style={{ fontSize: 16, fontWeight: '700', color: '#fff' } as const}>{t('auth.login')}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const s = useMemo(() => ({
    container: { flex: 1, backgroundColor: theme.colors.background },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, paddingHorizontal: 16 },
    unreadBadge: { backgroundColor: theme.colors.primary, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
    badgeText: { fontSize: 12, fontWeight: '700', color: '#fff' },
    authCard: { padding: 32, borderRadius: 24, borderWidth: 1, alignItems: 'center', gap: 16, marginTop: 40, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    demoPrompt: { padding: 20, borderRadius: 16, borderWidth: 1, gap: 12, backgroundColor: theme.colors.primary + '15', borderColor: theme.colors.primary + '40' },
    demoNotice: { padding: 16, borderRadius: 12, borderWidth: 1, gap: 8, backgroundColor: theme.colors.warning + '15', borderColor: theme.colors.warning + '40' },
    listContent: { paddingHorizontal: 16, flex: 1 },
    threadItem: { flexDirection: 'row', padding: 12, borderRadius: 16, borderWidth: 1, gap: 12, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    threadAvatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: theme.colors.primary + '20', justifyContent: 'center', alignItems: 'center' },
    avatarText: { fontSize: 20, fontWeight: '700', color: theme.colors.primary },
    avatarTextLarge: { fontSize: 24, fontWeight: '700', color: theme.colors.primary },
    threadContent: { flex: 1, gap: 4 },
    threadHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    threadName: { fontSize: 16, fontWeight: '700', color: theme.colors.text },
    threadPreview: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.primary },
    threadMeta: { flexDirection: 'row', gap: 8, marginTop: 8 },
    metaBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, borderWidth: 1 },
    emptyState: { padding: 40, borderRadius: 20, borderWidth: 1, alignItems: 'center', gap: 16, marginTop: 20, backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    chatHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 0.5, backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.border },
    backButton: { padding: 8 },
    chatHeaderInfo: { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 },
    chatHeaderAvatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: theme.colors.primary + '20', justifyContent: 'center', alignItems: 'center' },
    chatHeaderName: { fontSize: 16, fontWeight: '700', color: theme.colors.text },
    chatHeaderActions: { flexDirection: 'row', gap: 16 },
    headerAction: { padding: 8 },
    messagesContent: { flex: 1, padding: 16 },
    messageContainer: { maxWidth: '80%', marginBottom: 8, gap: 2 },
    messageBubble: { padding: 12, borderRadius: 18, borderWidth: 1 },
    messageTime: { fontSize: 11, marginTop: 2, marginHorizontal: 4, color: theme.colors.textMuted },
    dateInvite: { padding: 16, borderRadius: 16, borderWidth: 1, marginBottom: 8 },
    dateInviteHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
    dateInviteDetails: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 12 },
    dateInviteDetail: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    dateInviteStatus: { alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20 },
    inputContainer: { padding: 12, paddingBottom: Platform.OS === 'ios' ? 20 : 12, borderTopWidth: 0.5, backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border },
    inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
    inputAction: { padding: 12 },
    messageInput: { flex: 1, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 24, borderWidth: 1, fontSize: 15, maxHeight: 120, backgroundColor: theme.colors.background, borderColor: theme.colors.border, color: theme.colors.text },
    sendButton: { padding: 12, backgroundColor: theme.colors.primary },
    dateInviteModal: { padding: 20, paddingTop: 12, borderTopWidth: 0.5, backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border },
    modalHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: theme.colors.border, alignSelf: 'center', marginBottom: 16 },
    modalTitle: { fontSize: 18, fontWeight: '700', textAlign: 'center', marginBottom: 20, color: theme.colors.text },
    modalFields: { gap: 16 },
    modalField: { gap: 8 },
    modalLabel: { fontSize: 13, fontWeight: '600', color: theme.colors.textMuted },
    modalInput: { paddingHorizontal: 16, paddingVertical: 14, borderRadius: 12, borderWidth: 1, fontSize: 15, backgroundColor: theme.colors.background, borderColor: theme.colors.border, color: theme.colors.text },
    modalActions: { flexDirection: 'row', gap: 12, marginTop: 8 },
    secondaryButton: { flex: 1, paddingVertical: 14, borderRadius: 14, borderWidth: 1, alignItems: 'center', backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
    primaryButton: { flex: 1, paddingVertical: 14, borderRadius: 14, alignItems: 'center', backgroundColor: theme.colors.primary },
    buttonText: { fontSize: 15, fontWeight: '700', color: '#fff' },
  } as const), [theme]);

  if (!activeThreadId) {
    return (
      <SafeAreaView style={s.container}>
        <View style={s.header}>
          <Text style={{ color: theme.colors.text, fontSize: 20, fontWeight: '900' }}>{t('chat.matches')}</Text>
          {unreadCount > 0 && (
            <View style={s.unreadBadge}>
              <Text style={s.badgeText}>{unreadCount} {t('chat.unread')}</Text>
            </View>
          )}
        </View>

        {!showDemoChats && matches.length === 0 && (
          <View style={s.demoPrompt}>
            <Text style={{ color: theme.colors.primary, fontSize: 13 }}>{t('chat.demoChatsHidden')}</Text>
            <Text style={{ color: theme.colors.primary, fontSize: 13, marginTop: 4 }}>{t('chat.demoChatsHiddenDesc')}</Text>
            <TouchableOpacity style={s.primaryButton} onPress={() => setShowDemoChats(true)}>
              <Text style={s.buttonText}>{t('chat.showDemoChats')}</Text>
            </TouchableOpacity>
          </View>
        )}

        {showDemoChats && (
          <View style={s.demoNotice}>
            <Text style={{ color: theme.colors.warning, fontWeight: '700', fontSize: 13 }}>{t('chat.demoChatsPrototype')}</Text>
            <TouchableOpacity style={s.secondaryButton} onPress={() => setShowDemoChats(false)}>
              <Text style={{ color: theme.colors.warning }}>{t('chat.hideDemoChats')}</Text>
            </TouchableOpacity>
          </View>
        )}

        <ScrollView contentContainerStyle={s.listContent}>
          {sortedThreads.map((thread) => (
            <TouchableOpacity
              key={thread.id}
              style={s.threadItem}
              onPress={() => setActiveThread(thread.id)}
            >
              <View style={s.threadAvatar}>
                <Text style={s.avatarText}>{thread.partnerProfile.name[0]}</Text>
              </View>
              <View style={s.threadContent}>
                <View style={s.threadHeader}>
                  <Text style={s.threadName}>{thread.partnerProfile.name}</Text>
                  <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{formatTime(thread.lastMessageTime)}</Text>
                </View>
                <View style={s.threadPreview}>
                  {thread.unreadCount > 0 && <View style={s.unreadDot} />}
                  <Text style={{ color: thread.unreadCount > 0 ? theme.colors.text : theme.colors.textMuted, fontSize: 13, flex: 1 }}>{thread.lastMessage}</Text>
                </View>
              </View>
              <View style={s.threadMeta}>
                <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, borderWidth: 1, backgroundColor: theme.colors.primary + '20', borderColor: theme.colors.primary + '40' }]}>
                  <Heart size={12} color={theme.colors.primary} />
                  <Text style={{ color: theme.colors.primary, fontSize: 11, fontWeight: '600' }}>{thread.compatibilityScore}%</Text>
                </View>
                <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, borderWidth: 1, backgroundColor: theme.colors.accent + '20', borderColor: theme.colors.accent + '40' }]}>
                  <DollarSign size={12} color={theme.colors.accent} />
                  <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: '600' }}>{thread.partnerProfile.verification?.noBotScore || 90}%</Text>
                </View>
                <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, borderWidth: 1, backgroundColor: theme.colors.warning + '20', borderColor: theme.colors.warning + '40' }]}>
                  <Clock size={12} color={theme.colors.warning} />
                  <Text style={{ color: theme.colors.warning, fontSize: 11, fontWeight: '600' }}>{thread.meetingDeadlineHoursLeft}h</Text>
                </View>
              </View>
            </TouchableOpacity>
          ))}
          {sortedThreads.length === 0 && !showDemoChats && (
            <View style={s.emptyState}>
              <MessageCircle size={48} color={theme.colors.textMuted} />
              <Text style={{ color: theme.colors.text, fontSize: 20, fontWeight: '900', marginTop: 16 }}>{t('chat.noMatches')}</Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 15, marginTop: 8, textAlign: 'center', lineHeight: 22 }}>{t('chat.noMatchesDesc')}</Text>
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.container}>
      <View style={s.chatHeader}>
        <TouchableOpacity onPress={() => setActiveThread(null)} style={s.backButton}>
          <ChevronLeft size={24} color={theme.colors.text} />
        </TouchableOpacity>
        <View style={s.chatHeaderInfo}>
          <View style={s.chatHeaderAvatar}>
            <Text style={s.avatarTextLarge}>{activeThread.partnerProfile.name[0]}</Text>
          </View>
          <View>
            <Text style={s.chatHeaderName}>{activeThread.partnerProfile.name}</Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 13 }}>{activeThread.meetingDeadlineHoursLeft}h {t('chat.hoursLeft')}</Text>
          </View>
        </View>
        <View style={s.chatHeaderActions}>
          <TouchableOpacity style={s.headerAction}>
            <ShieldCheck size={20} color={theme.colors.textMuted} />
          </TouchableOpacity>
          <TouchableOpacity style={s.headerAction}>
            <Crown size={20} color={theme.colors.warning} />
          </TouchableOpacity>
        </View>
      </View>

      <FlatList
        ref={flatListRef}
        data={activeThread.messages}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <View style={[
            { maxWidth: '80%', marginBottom: 8, gap: 2 },
            { alignSelf: item.senderId === 'current_user' ? 'flex-end' : 'flex-start' }
          ]}>
            {item.isDateInvite && item.dateInviteDetails && (
              <View style={[{ padding: 16, borderRadius: 16, borderWidth: 1, marginBottom: 8, backgroundColor: theme.colors.primary + '15', borderColor: theme.colors.primary + '40' }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                  <Calendar size={16} color={theme.colors.primary} />
                  <Text style={{ color: theme.colors.primary, fontWeight: '600', fontSize: 13 }}>{t('chat.dateInvite')}</Text>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <MapPin size={14} color={theme.colors.textMuted} />
                    <Text style={{ color: theme.colors.text, fontSize: 13 }}>{item.dateInviteDetails.place}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Calendar size={14} color={theme.colors.textMuted} />
                    <Text style={{ color: theme.colors.text, fontSize: 13 }}>{item.dateInviteDetails.day}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Clock size={14} color={theme.colors.textMuted} />
                    <Text style={{ color: theme.colors.text, fontSize: 13 }}>{item.dateInviteDetails.time}</Text>
                  </View>
                </View>
                <View style={[
                  { alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20 },
                  {
                    backgroundColor: item.dateInviteDetails.status === 'accepted' ? theme.colors.accent + '20' :
                      item.dateInviteDetails.status === 'declined' ? theme.colors.error + '20' : theme.colors.warning + '20'
                  }
                ]}>
                  <Text style={{
                    color: item.dateInviteDetails.status === 'accepted' ? theme.colors.accent :
                      item.dateInviteDetails.status === 'declined' ? theme.colors.error : theme.colors.warning,
                    fontSize: 13, fontWeight: '600'
                  }}>
                    {item.dateInviteDetails.status === 'accepted' ? t('chat.inviteAccepted') :
                      item.dateInviteDetails.status === 'declined' ? t('chat.inviteDeclined') : t('chat.invitePending')}
                  </Text>
                </View>
              </View>
            )}
            {!item.isDateInvite && (
              <View style={[
                { padding: 12, borderRadius: 18, borderWidth: 1 },
                {
                  backgroundColor: item.senderId === 'current_user' ? theme.colors.primary : theme.colors.surface,
                  borderColor: item.senderId === 'current_user' ? theme.colors.primary : theme.colors.border,
                }
              ]}>
                <Text style={{
                  color: item.senderId === 'current_user' ? theme.colors.text : theme.colors.text,
                  fontSize: 15,
                  lineHeight: 22,
                }}>{item.text}</Text>
              </View>
            )}
            <Text style={s.messageTime}>{formatTime(item.timestamp)}</Text>
          </View>
        )}
        ListFooterComponent={<View ref={messagesEndRef} style={{ height: 20 }} />}
        contentContainerStyle={s.messagesContent}
        keyboardShouldPersistTaps="handled"
        inverted
      />

      {showDateInvite ? (
        <View style={s.dateInviteModal}>
          <View style={s.modalHandle} />
          <Text style={s.modalTitle}>{t('chat.inviteToDate')}</Text>
          <View style={s.modalFields}>
            <View style={s.modalField}>
              <Text style={s.modalLabel}>{t('chat.place')}</Text>
              <TextInput
                style={s.modalInput}
                placeholder={t('chat.place')}
                value={dateInvite.place}
                onChangeText={(v) => setDateInvite(prev => ({ ...prev, place: v }))}
              />
            </View>
            <View style={s.modalField}>
              <Text style={s.modalLabel}>{t('chat.day')}</Text>
              <TextInput
                style={s.modalInput}
                placeholder={t('chat.day')}
                value={dateInvite.day}
                onChangeText={(v) => setDateInvite(prev => ({ ...prev, day: v }))}
              />
            </View>
            <View style={s.modalField}>
              <Text style={s.modalLabel}>{t('chat.time')}</Text>
              <TextInput
                style={s.modalInput}
                placeholder={t('chat.time')}
                value={dateInvite.time}
                onChangeText={(v) => setDateInvite(prev => ({ ...prev, time: v }))}
              />
            </View>
          </View>
          <View style={s.modalActions}>
            <TouchableOpacity style={s.secondaryButton} onPress={() => setShowDateInvite(false)}>
              <Text style={{ color: theme.colors.text }}>{t('common.cancel')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={s.primaryButton} onPress={handleSendDateInvite}>
              <Text style={s.buttonText}>{t('chat.sendInvite')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <View style={s.inputContainer}>
          <View style={s.inputRow}>
            <TouchableOpacity style={s.inputAction} onPress={() => setShowDateInvite(true)}>
              <Calendar size={24} color={theme.colors.textMuted} />
            </TouchableOpacity>
            <TextInput
              style={s.messageInput}
              placeholder={t('chat.typeMessage')}
              value={messageText}
              onChangeText={setMessageText}
              multiline
              maxLength={2000}
            />
            <TouchableOpacity style={s.sendButton} onPress={handleSendMessage} disabled={!messageText.trim()}>
              <Send size={22} color={theme.colors.text} />
            </TouchableOpacity>
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}