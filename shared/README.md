# @vow/shared — Shared Business Logic & Types

Pure TypeScript package containing types and business logic shared between Vow web and native apps.

## Contents

```
src/
├── types/
│   └── index.ts          # All TypeScript interfaces (UserProfile, ChatThread, etc.)
└── utils/
    ├── compatibility.ts   # calculateCompatibility, detectBotRisk, filters, ad logic
    ├── currency.ts        # formatMinorCurrency
    ├── location.ts        # matchesProfileLocation
    ├── swipe.ts           # getSwipeActionFromDelta
    ├── sessionRequest.ts  # isCurrentSessionRequest
    ├── relationshipAssessment.ts  # Assessment questions, validation, scoring
    ├── assessmentTranslations.ts # EN/RU translations for assessment
    └── adEvents.ts        # createAdEventId
```

## Installation

```bash
# As local package (development)
npm link ../shared

# Or as git submodule
git submodule add <repo-url> shared
cd shared && npm install
```

## Usage

```typescript
import {
  UserProfile,
  ChatThread,
  calculateCompatibility,
  detectBotRisk,
  calculateAssessmentCompatibility,
} from '@vow/shared';

const profile: UserProfile = { ... };
const compat = calculateCompatibility(myAnswers, myIntent, myInterests, profile);
```

## Principles

- **Zero dependencies** on React, React Native, or browser APIs
- **Pure functions** — no side effects, easy to test
- **TypeScript strict** — full type safety
- **Platform-agnostic** — works in Node, browser, React Native
- **Versioned** — semantic versioning for breaking changes

## Testing

```bash
npm test
npm run typecheck
```

## Publishing

```bash
npm version patch|minor|major
npm publish --access public
```

## License

Private — Vow Relationship App