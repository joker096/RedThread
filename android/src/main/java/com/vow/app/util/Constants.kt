package com.vow.app.util

object Constants {
    const val API_BASE_URL = "https://vow.cvr.name/api/"
    const val WS_BASE_URL = "wss://vow.cvr.name/ws/"

    const val DEFAULT_DISCOVER_LIMIT = 20
    const val DEFAULT_MESSAGES_LIMIT = 50

    const val MIN_AGE = 18
    const val MAX_AGE = 99
    const val MAX_DISTANCE_KM = 1000

    const val PHOTO_MAX_SIZE_MB = 10
    const val PHOTO_MAX_COUNT = 6
    const val PHOTO_MIN_COUNT = 1

    const val BIO_MAX_LENGTH = 500
    const val MESSAGE_MAX_LENGTH = 2000

    const val NOTIFICATION_CHANNEL_ID = "vow_notifications"
    const val NOTIFICATION_CHANNEL_NAME = "Vow Notifications"

    const val FCM_TOKEN_KEY = "fcm_token"
    const val ONBOARDING_COMPLETE_KEY = "onboarding_complete"

    const val PREMIUM_PLAN_MONTHLY = "monthly"
    const val PREMIUM_PLAN_QUARTERLY = "quarterly"
    const val PREMIUM_PLAN_LIFETIME = "lifetime"

    object Intents {
        const val EXTRA_MATCH_ID = "match_id"
        const val EXTRA_USER_ID = "user_id"
        const val EXTRA_DEEP_LINK = "deep_link"
    }
}