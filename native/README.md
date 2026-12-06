# Vow Native — React Native + Expo App

Native mobile application for Vow relationship platform. Built with React Native, Expo Router, TypeScript, and shared business logic.

## Architecture

```
vow/
├── native/                 # This React Native app
│   ├── app/                # Expo Router file-based routing
│   │   ├── (tabs)/         # Main tab screens
│   │   ├── (auth)/         # Auth flow screens
│   │   └── _layout.tsx     # Root layout
│   ├── src/
│   │   ├── api/            # Axios API client
│   │   ├── components/     # Reusable UI components
│   │   ├── i18n/           # Internationalization (ru/en)
│   │   ├── store/          # Zustand state management
│   │   ├── theme/          # Design system (colors, spacing, typography)
│   │   └── utils/          # Platform-specific utilities
│   ├── shared/             # Shared package (git submodule or symlink)
│   │   └── src/
│   │       ├── types/      # TypeScript types
│   │       └── utils/      # Pure business logic (compatibility, assessment, etc.)
│   ├── assets/             # Icons, splash screens
│   └── package.json
├── shared/                 # Shared package (published or local)
└── server/                 # Express API backend
```

## Features

- **5 Main Tabs**: Discovery (Radar), Tests, Chats, Safety, Monetization
- **Auth Flow**: Login, Register (3-step), Password Reset
- **Real-time Chat**: Messages, Date Invitations, 72h Anti-chit-chat Deadline
- **Compatibility Engine**: Shared with web (calculateCompatibility, assessment)
- **i18n**: Russian + English with RTL support
- **Theme**: Light/Dark/System with persistence
- **Secure Storage**: Session tokens in SecureStore
- **TypeScript**: Strict mode, shared types

## Development

### Prerequisites

- Node.js 20+
- Expo CLI: `npm install -g expo-cli`
- EAS CLI: `npm install -g eas-cli` (for builds)
- Android Studio / Xcode for simulators

### Setup

```bash
cd native
npm install
npx expo install --fix
```

### Running

```bash
# Start dev server
npm start

# Run on Android
npm run android

# Run on iOS
npm run ios

# Run on Web
npm run web
```

### Type Checking

```bash
npm run typecheck
```

### Linting

```bash
npm run lint
```

## Shared Package

The `@vow/shared` package contains:
- TypeScript types (`UserProfile`, `ChatThread`, `CompatibilityBreakdown`, etc.)
- Pure business logic (`calculateCompatibility`, `detectBotRisk`, `assessment` calculations)
- Utilities (`currency`, `location`, `swipe`, `adEvents`)

Link it locally during development:

```bash
# In native/
npm link ../shared
```

Or add as git submodule:

```bash
git submodule add <shared-repo-url> shared
```

## API Configuration

API base URL is configured in `src/api/client.ts`:

```typescript
const API_BASE_URL = __DEV__ ? 'http://10.0.2.2:3001' : 'https://api.vow.app';
```

- Development: Uses `10.0.2.2` (Android emulator localhost)
- Production: Uses production API domain

## State Management (Zustand)

Stores:
- `useAuthStore` — Authentication, session tokens
- `useDiscoveryStore` — Profiles, filters, daily quota
- `useChatStore` — Threads, messages, active thread
- `useMatchesStore` — Mutual matches
- `useUISettingsStore` — Theme, locale, active tab, premium status

All stores persist to AsyncStorage/SecureStore.

## Theming

Design system in `src/theme/`:
- `colors.ts` — Light/dark palettes
- `spacing.ts` — Spacing scale, border radius
- `typography.ts` — Font families, sizes, weights
- `ThemeContext` — React context for theme access

## Internationalization

- `src/i18n/index.ts` — Translations (ru/en)
- `I18nContext` — React context for locale
- Supports RTL (Arabic, Hebrew, etc.)
- Date formatting with `date-fns`

## Building for Production

### EAS Build (Recommended)

```bash
# Configure
eas build:configure

# Build Android
eas build --platform android --profile production

# Build iOS
eas build --platform ios --profile production

# Submit to stores
eas submit --platform android
eas submit --platform ios
```

### Local Builds

```bash
# Android
eas build --platform android --local

# iOS (requires macOS)
eas build --platform ios --local
```

## Environment Variables

Create `.env` file:

```env
# API
EXPO_PUBLIC_API_URL=https://api.vow.app

# Optional: Analytics, Crashlytics, etc.
EXPO_PUBLIC_SENTRY_DSN=
```

## Testing

```bash
npm test
```

## Code Style

- TypeScript strict mode
- ESLint + Prettier
- Expo/React Native conventions
- File-based routing with Expo Router

## License

Private — Vow Relationship App