package com.vow.app.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.core.view.WindowCompat
import androidx.lifecycle.lifecycleScope
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.vow.app.data.repository.UserRepository
import com.vow.app.di.AppModule
import com.vow.app.push.NotificationManager
import com.vow.app.ui.navigation.AppNavigator
import com.vow.app.ui.navigation.AppRoute
import com.vow.app.ui.navigation.AuthScreen
import com.vow.app.ui.navigation.MainScreen
import com.vow.app.ui.navigation.ProfileScreen
import com.vow.app.ui.navigation.SettingsScreen
import com.vow.app.ui.screens.auth.*
import com.vow.app.ui.screens.chats.ChatsScreen
import com.vow.app.ui.screens.chats.ChatScreen
import com.vow.app.ui.screens.discover.DiscoverScreen
import com.vow.app.ui.screens.matches.MatchesScreen
import com.vow.app.ui.screens.matches.MatchDetailScreen
import com.vow.app.ui.screens.profile.EditProfileScreen
import com.vow.app.ui.screens.profile.ProfileScreen
import com.vow.app.ui.screens.profile.UserProfileScreen
import com.vow.app.ui.screens.settings.SettingsScreen
import com.vow.app.ui.theme.VowTheme
import com.vow.app.util.TokenManager
import kotlinx.coroutines.launch
import org.koin.androidx.compose.ext.inject

class MainActivity : ComponentActivity() {

    private val navigator: AppNavigator by inject()
    private val tokenManager: TokenManager by inject()
    private val userRepository: UserRepository by inject()
    private val notificationManager: NotificationManager by inject()

    private val authViewModel: AuthViewModel by viewModels()
    private val mainViewModel: MainViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        navigator.setNavController(rememberNavController())
        notificationManager.init(this)

        setContent {
            VowTheme {
                val navController = rememberNavController()
                navigator.setNavController(navController)

                // Observe auth state
                val authState by authViewModel.authState.collectAsStateWithLifecycle()

                NavHost(navController, startDestination = when (authState) {
                    AuthState.AUTHENTICATED -> AppRoute.Main(MainScreen.DISCOVER).toRoute()
                    AuthState.UNAUTHENTICATED -> AppRoute.Auth(AuthScreen.WELCOME).toRoute()
                    AuthState.LOADING -> AppRoute.Auth(AuthScreen.WELCOME).toRoute()
                }) {
                    // Auth flow
                    composable(AppRoute.Auth(AuthScreen.WELCOME).toRoute()) {
                        WelcomeScreen(onGetStarted = { navController.navigate(AppRoute.Auth(AuthScreen.LOGIN).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.LOGIN).toRoute()) {
                        LoginScreen(
                            onLoginSuccess = { navController.navigate(AppRoute.Main(MainScreen.DISCOVER).toRoute()) },
                            onForgotPassword = { navController.navigate(AppRoute.Auth(AuthScreen.FORGOT_PASSWORD).toRoute()) },
                            onSignUp = { navController.navigate(AppRoute.Auth(AuthScreen.REGISTER).toRoute()) }
                        )
                    }
                    composable(AppRoute.Auth(AuthScreen.REGISTER).toRoute()) {
                        RegisterScreen(
                            onRegisterSuccess = { navController.navigate(AppRoute.Auth(AuthScreen.VERIFY_EMAIL).toRoute()) },
                            onLogin = { navController.navigate(AppRoute.Auth(AuthScreen.LOGIN).toRoute()) }
                        )
                    }
                    composable(AppRoute.Auth(AuthScreen.VERIFY_EMAIL).toRoute()) {
                        VerifyEmailScreen(
                            onVerified = { navController.navigate(AppRoute.Auth(AuthScreen.ONBOARDING_GENDER).toRoute()) },
                            onResend = { authViewModel.resendVerification() }
                        )
                    }
                    composable(AppRoute.Auth(AuthScreen.FORGOT_PASSWORD).toRoute()) {
                        ForgotPasswordScreen(onBackToLogin = { navController.navigate(AppRoute.Auth(AuthScreen.LOGIN).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.RESET_PASSWORD).toRoute()) {
                        ResetPasswordScreen(onSuccess = { navController.navigate(AppRoute.Auth(AuthScreen.LOGIN).toRoute()) })
                    }

                    // Onboarding flow
                    composable(AppRoute.Auth(AuthScreen.ONBOARDING_GENDER).toRoute()) {
                        OnboardingGenderScreen(onNext = { navController.navigate(AppRoute.Auth(AuthScreen.ONBOARDING_BIRTH_DATE).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.ONBOARDING_BIRTH_DATE).toRoute()) {
                        OnboardingBirthDateScreen(onNext = { navController.navigate(AppRoute.Auth(AuthScreen.ONBOARDING_LOOKING_FOR).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.ONBOARDING_LOOKING_FOR).toRoute()) {
                        OnboardingLookingForScreen(onNext = { navController.navigate(AppRoute.Auth(AuthScreen.ONBOARDING_PHOTOS).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.ONBOARDING_PHOTOS).toRoute()) {
                        OnboardingPhotosScreen(onNext = { navController.navigate(AppRoute.Auth(AuthScreen.ONBOARDING_BIO).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.ONBOARDING_BIO).toRoute()) {
                        OnboardingBioScreen(onNext = { navController.navigate(AppRoute.Auth(AuthScreen.ONBOARDING_INTERESTS).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.ONBOARDING_INTERESTS).toRoute()) {
                        OnboardingInterestsScreen(onNext = { navController.navigate(AppRoute.Auth(AuthScreen.ONBOARDING_VALUES).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.ONBOARDING_VALUES).toRoute()) {
                        OnboardingValuesScreen(onNext = { navController.navigate(AppRoute.Auth(AuthScreen.ONBOARDING_FAMILY_GOALS).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.ONBOARDING_FAMILY_GOALS).toRoute()) {
                        OnboardingFamilyGoalsScreen(onComplete = { navController.navigate(AppRoute.Auth(AuthScreen.ONBOARDING_COMPLETE).toRoute()) })
                    }
                    composable(AppRoute.Auth(AuthScreen.ONBOARDING_COMPLETE).toRoute()) {
                        OnboardingCompleteScreen(onContinue = { navController.navigate(AppRoute.Main(MainScreen.DISCOVER).toRoute()) })
                    }

                    // Main app
                    composable(AppRoute.Main(MainScreen.DISCOVER).toRoute()) {
                        DiscoverScreen(onProfileClick = { userId ->
                            navController.navigate(AppRoute.Main(MainScreen.USER_PROFILE).toRoute() + "/$userId")
                        })
                    }
                    composable(AppRoute.Main(MainScreen.MATCHES).toRoute()) {
                        MatchesScreen(onMatchClick = { matchId ->
                            navController.navigate(AppRoute.Main(MainScreen.MATCH_DETAIL).toRoute() + "/$matchId")
                        })
                    }
                    composable(AppRoute.Main(MainScreen.MATCH_DETAIL).toRoute() + "/{matchId}") {
                        val matchId = getStringParameter("matchId") ?: ""
                        MatchDetailScreen(matchId = matchId, onChatClick = {
                            navController.navigate(AppRoute.Main(MainScreen.CHAT).toRoute() + "/$matchId")
                        })
                    }
                    composable(AppRoute.Main(MainScreen.CHATS).toRoute()) {
                        ChatsScreen(onChatClick = { matchId ->
                            navController.navigate(AppRoute.Main(MainScreen.CHAT).toRoute() + "/$matchId")
                        })
                    }
                    composable(AppRoute.Main(MainScreen.CHAT).toRoute() + "/{matchId}") {
                        val matchId = getStringParameter("matchId") ?: ""
                        ChatScreen(matchId = matchId)
                    }
                    composable(AppRoute.Main(MainScreen.USER_PROFILE).toRoute() + "/{userId}") {
                        val userId = getStringParameter("userId") ?: ""
                        UserProfileScreen(userId = userId)
                    }
                    composable(AppRoute.Main(MainScreen.PROFILE).toRoute()) {
                        ProfileScreen(
                            onEditProfile = { navController.navigate(AppRoute.Profile(ProfileScreen.EDIT).toRoute()) },
                            onSettings = { navController.navigate(AppRoute.Settings(SettingsScreen.MAIN).toRoute()) },
                            onLogout = { authViewModel.logout() }
                        )
                    }

                    // Profile
                    composable(AppRoute.Profile(ProfileScreen.EDIT).toRoute()) {
                        EditProfileScreen(onSave = { navController.navigate(AppRoute.Main(MainScreen.PROFILE).toRoute()) })
                    }

                    // Settings
                    composable(AppRoute.Settings(SettingsScreen.MAIN).toRoute()) {
                        SettingsScreen(
                            onNotificationSettings = { navController.navigate(AppRoute.Settings(SettingsScreen.NOTIFICATIONS).toRoute()) },
                            onPrivacySettings = { navController.navigate(AppRoute.Settings(SettingsScreen.PRIVACY).toRoute()) },
                            onBlockedUsers = { navController.navigate(AppRoute.Settings(SettingsScreen.BLOCKED_USERS).toRoute()) },
                            onHelp = { navController.navigate(AppRoute.Settings(SettingsScreen.HELP).toRoute()) },
                            onTerms = { navController.navigate(AppRoute.Settings(SettingsScreen.TERMS).toRoute()) },
                            onPrivacyPolicy = { navController.navigate(AppRoute.Settings(SettingsScreen.PRIVACY_POLICY).toRoute()) },
                            onCommunityGuidelines = { navController.navigate(AppRoute.Settings(SettingsScreen.COMMUNITY_GUIDELINES).toRoute()) },
                            onDeleteAccount = { navController.navigate(AppRoute.Settings(SettingsScreen.DELETE_ACCOUNT).toRoute()) },
                            onAbout = { navController.navigate(AppRoute.Settings(SettingsScreen.ABOUT).toRoute()) },
                            onLogout = { authViewModel.logout() }
                        )
                    }
                }
            }
        }

        // Check for deep links
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent) {
        val action = intent.action
        val data = intent.data
        if (Intent.ACTION_VIEW == action && data != null) {
            // Handle deep links
            val path = data.path ?: return
            when {
                path.startsWith("/match/") -> {
                    val matchId = path.substring("/match/".length)
                    navigator.navigate(AppRoute.Main(MainScreen.MATCH_DETAIL).toRoute() + "/$matchId")
                }
                path.startsWith("/chat/") -> {
                    val matchId = path.substring("/chat/".length)
                    navigator.navigate(AppRoute.Main(MainScreen.CHAT).toRoute() + "/$matchId")
                }
                path.startsWith("/profile/") -> {
                    val userId = path.substring("/profile/".length)
                    navigator.navigate(AppRoute.Main(MainScreen.USER_PROFILE).toRoute() + "/$userId")
                }
            }
        }
    }

    companion object {
        fun getMatchIntent(context: Context, matchId: String): Intent {
            return Intent(context, MainActivity::class.java).apply {
                action = Intent.ACTION_VIEW
                data = android.net.Uri.parse("https://vow.cvr.name/match/$matchId")
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
        }

        fun getProfileIntent(context: Context, userId: String): Intent {
            return Intent(context, MainActivity::class.java).apply {
                action = Intent.ACTION_VIEW
                data = android.net.Uri.parse("https://vow.cvr.name/profile/$userId")
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
        }
    }
}