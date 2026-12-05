# Vow Android App

Native Android app for Vow - Serious relationships and family.

## Requirements

- Android Studio (latest stable)
- JDK 17
- Android SDK 35

## Building

```bash
# Build debug APK
./gradlew assembleDebug

# Build release APK (requires signing config)
./gradlew assembleRelease

# Run tests
./gradlew test
```

## Project Structure

```
app/
├── src/main/
│   ├── java/com/vow/app/
│   │   ├── data/           # Data layer (API, Repository, Database)
│   │   ├── di/             # Dependency injection (Koin)
│   │   ├── push/           # Push notifications (FCM)
│   │   ├── ui/             # UI layer (Screens, Theme, Navigation)
│   │   │   ├── screens/    # Screen composables
│   │   │   ├── theme/      # Material3 theme
│   │   │   └── navigation/ # Navigation setup
│   │   ├── util/           # Utilities
│   │   └── viewmodel/      # ViewModels
│   ├── res/                # Resources
│   └── AndroidManifest.xml
└── build.gradle.kts
```

## Features

- **Authentication**: Email/password, Google Sign-In, email verification
- **Onboarding**: 8-step profile creation flow
- **Discover**: Swipe cards with like/pass/super-like actions
- **Matches**: Match list with unread counts
- **Chat**: Real-time messaging with media support
- **Profile**: View/edit profile, photos, verification status
- **Settings**: Notifications, preferences, privacy, account management
- **Push Notifications**: FCM integration for matches, messages, likes
- **Offline Support**: Room database for local caching
- **Material3 Design**: Dark theme with Vow branding

## API Integration

The app connects to the Vow backend at `https://vow.cvr.name/api/`.

Key endpoints:
- `POST /auth/login` - User login
- `POST /auth/register` - User registration
- `POST /auth/verify-email` - Email verification
- `GET /discover` - Discover profiles
- `POST /likes` - Like/pass/super-like
- `GET /matches` - Get matches
- `GET /matches/{id}/messages` - Get messages
- `POST /matches/{id}/messages` - Send message

## Dependencies

Key libraries:
- Jetpack Compose (UI)
- Koin (Dependency Injection)
- Retrofit + Moshi (Networking)
- Room (Local Database)
- DataStore (Preferences)
- Coil (Image Loading)
- Firebase Messaging (Push Notifications)
- Google Play Services Auth (Google Sign-In)

## Signing Configuration

For release builds, add signing config to `app/build.gradle.kts`:

```kotlin
signingConfigs {
    create("release") {
        storeFile = file("keystore.jks")
        storePassword = "your_store_password"
        keyAlias = "your_key_alias"
        keyPassword = "your_key_password"
    }
}

buildTypes {
    release {
        signingConfig = signingConfigs.getByName("release")
        isMinifyEnabled = true
        proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
    }
}
```

## Google Play Store

1. Update version code/name in `app/build.gradle.kts`
2. Build release bundle: `./gradlew bundleRelease`
3. Upload `app/build/outputs/bundle/release/app-release.aab` to Play Console

## Store Assets

Required assets in `store-assets/google-play/`:
- App icon (512x512)
- Feature graphic (1024x500)
- Phone screenshots (at least 2)

## Localization

Strings are in `app/src/main/res/values/strings.xml`. Add translations in `values-<locale>/strings.xml`.