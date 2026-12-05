package com.vow.app.ui.navigation

import androidx.navigation.NavController
import androidx.navigation.compose.NavHostController

class AppNavigator {
    private var navController: NavController? = null

    fun setNavController(navController: NavHostController) {
        this.navController = navController
    }

    fun getNavController(): NavController? {
        return navController
    }

    fun navigate(route: String) {
        navController?.navigate(route)
    }

    fun navigateUp() {
        navController?.navigateUp()
    }

    fun popBackStack() {
        navController?.popBackStack()
    }

    fun popBackStack(route: String, inclusive: Boolean = false) {
        navController?.popBackStack(route, inclusive)
    }

    fun clearBackStack(route: String) {
        navController?.popBackStack(route, true)
    }
}

sealed interface AppRoute {
    data class Auth(val screen: AuthScreen) : AppRoute
    data class Main(val screen: MainScreen) : AppRoute
    data class Profile(val screen: ProfileScreen) : AppRoute
    data class Settings(val screen: SettingsScreen) : AppRoute
}

enum class AuthScreen {
    WELCOME("welcome"),
    LOGIN("login"),
    REGISTER("register"),
    VERIFY_EMAIL("verify-email"),
    FORGOT_PASSWORD("forgot-password"),
    RESET_PASSWORD("reset-password"),
    ONBOARDING_GENDER("onboarding-gender"),
    ONBOARDING_BIRTH_DATE("onboarding-birth-date"),
    ONBOARDING_LOOKING_FOR("onboarding-looking-for"),
    ONBOARDING_PHOTOS("onboarding-photos"),
    ONBOARDING_BIO("onboarding-bio"),
    ONBOARDING_INTERESTS("onboarding-interests"),
    ONBOARDING_VALUES("onboarding-values"),
    ONBOARDING_FAMILY_GOALS("onboarding-family-goals"),
    ONBOARDING_COMPLETE("onboarding-complete");

    val route: String
        get() = name.lowercase().replace("_", "-")
}

enum class MainScreen {
    DISCOVER("discover"),
    MATCHES("matches"),
    CHATS("chats"),
    PROFILE("profile"),
    MATCH_DETAIL("match-detail"),
    CHAT("chat"),
    USER_PROFILE("user-profile");

    val route: String
        get() = name.lowercase().replace("_", "-")
}

enum class ProfileScreen {
    EDIT("edit"),
    PHOTOS("photos"),
    VERIFICATION("verification"),
    PREMIUM("premium");

    val route: String
        get() = name.lowercase().replace("_", "-")
}

enum class SettingsScreen {
    MAIN("main"),
    NOTIFICATIONS("notifications"),
    PRIVACY("privacy"),
    BLOCKED_USERS("blocked-users"),
    HELP("help"),
    TERMS("terms"),
    PRIVACY_POLICY("privacy-policy"),
    COMMUNITY_GUIDELINES("community-guidelines"),
    DELETE_ACCOUNT("delete-account"),
    ABOUT("about");

    val route: String
        get() = name.lowercase().replace("_", "-")
}

fun AppRoute.toRoute(): String {
    return when (this) {
        is AppRoute.Auth -> "auth/${this.screen.route}"
        is AppRoute.Main -> "main/${this.screen.route}"
        is AppRoute.Profile -> "profile/${this.screen.route}"
        is AppRoute.Settings -> "settings/${this.screen.route}"
    }
}