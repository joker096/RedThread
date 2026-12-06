export type Gender = 'female' | 'male';

export type RelationshipGoal = 
  | 'marriage_family' 
  | 'serious_relationship' 
  | 'cohabitation' 
  | 'not_sure';

export interface CrucialAnswers {
  marriage_and_kids: string;
  finances: string;
  free_time: string;
  conflict_resolution: string;
}

export interface VerificationData {
  isVerified: boolean;
  livenessConfidence: number;
  verifiedAt: string;
  idCheckPassed: boolean;
  noBotScore: number;
  botRiskLevel: 'low' | 'medium' | 'high';
  reportCount: number;
}

export interface CompatibilityBreakdown {
  overallScore: number;
  dataCoverage: number;
  valuesMatch: number;
  familyGoalsMatch: number;
  lifestyleMatch: number;
  temperamentMatch: number;
  communicationMatch: number;
  greenFlags: string[];
  frictionPoints: string[];
  zodiacHarmony?: string;
}

export interface UserProfile {
  id: string;
  name: string;
  age: number;
  city: string;
  country?: string;
  gender: Gender;
  occupation: string;
  height: number;
  photos: string[];
  avatar: string;
  bio: string;
  voiceIntroSeconds?: number;
  intent: RelationshipGoal;
  crucialAnswers: CrucialAnswers;
  verification: VerificationData;
  interests: string[];
  mbti?: string;
  attachmentStyle?: string;
  loveLanguage?: string;
  psychCards?: Array<{ question: string; answer: string; matchBonus: number }>;
  onlineStatus: 'online' | 'recently' | 'offline';
  superLikedByMe?: boolean;
  likedByMe?: boolean;
  likedByCandidate?: boolean;
  isSponsorAd?: boolean;
  sponsorCampaignId?: string;
  sponsorTitle?: string;
  sponsorDescription?: string;
  sponsorCta?: string;
  sponsorUrl?: string;
}

export interface Message {
  id: string;
  senderId: string;
  text: string;
  timestamp: string;
  isAudio?: boolean;
  audioDuration?: number;
  isDateInvite?: boolean;
  dateInviteDetails?: {
    place: string;
    day: string;
    time: string;
    status: 'pending' | 'accepted' | 'declined';
  };
}

export interface ChatThread {
  id: string;
  partnerProfile: UserProfile;
  compatibilityScore: number;
  createdAt: string;
  lastMessage: string;
  lastMessageTime: string;
  unreadCount: number;
  meetingDeadlineHoursLeft: number;
  messages: Message[];
}

export interface AdStats {
  impressions: number;
  clicks: number;
  rewardedWatched: number;
  estimatedRevenueRub: number;
  averageEcpmRub: number;
}

export interface ServerProfile {
  id: string;
  displayName: string;
  age: number;
  gender: Gender;
  country: string;
  city: string;
  bio: string;
  photoUrls?: string[];
  occupation?: string;
  education?: string;
  languages?: string[];
  relationshipIntent: RelationshipGoal;
  familyFormat?: 'marriage' | 'cohabitation' | 'open_to_both';
  hasChildren?: boolean | null;
  wantsChildren?: 'yes' | 'no' | 'discuss' | 'unsure';
  childrenLivingArrangement?: string;
  financialAlignment: number | null;
  compatibilityScore?: number | null;
}

export interface FemaleDailyQuota {
  limit: number;
  used: number;
  remaining: number;
  timezone: 'UTC';
}

export interface MatchData {
  id: string;
  partnerId: string;
  displayName: string;
  age: number;
  country: string;
  city: string;
  lastMessage: string;
  lastMessageAt: string;
  compatibilityScore: number;
  unreadCount: number;
}