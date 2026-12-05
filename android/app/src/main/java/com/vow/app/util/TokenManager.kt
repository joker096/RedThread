package com.vow.app.util

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.mutablePreferencesOf
import androidx.datastore.preferences.core.preferencesKey
import androidx.datastore.preferences.rx.preferenceDataStoreFactory
import androidx.datastore.rx.RxDataStore
import com.vow.app.data.model.AuthResponse
import io.reactivex.rxjava3.core.Completable
import io.reactivex.rxjava3.core.Single
import kotlinx.coroutines.tasks.await
import java.util.concurrent.TimeUnit

class TokenManager(private val context: Context) {

    private val dataStore: RxDataStore<Preferences> = context.createDataStore(
        name = "vow_tokens",
        serializer = mutablePreferencesOf()
    )

    private val ACCESS_TOKEN_KEY = preferencesKey<String>("access_token")
    private val REFRESH_TOKEN_KEY = preferencesKey<String>("refresh_token")
    private val TOKEN_EXPIRY_KEY = preferencesKey<Long>("token_expiry")
    private val CURRENT_USER_ID_KEY = preferencesKey<String>("current_user_id")
    private val FCM_TOKEN_KEY = preferencesKey<String>("fcm_token")

    suspend fun saveTokens(authResponse: AuthResponse) {
        val expiry = System.currentTimeMillis() + (authResponse.expiresIn * 1000)
        dataStore.updateDataAsync {
            it[ACCESS_TOKEN_KEY] = authResponse.accessToken
            it[REFRESH_TOKEN_KEY] = authResponse.refreshToken
            it[TOKEN_EXPIRY_KEY] = expiry
        }.await()
    }

    suspend fun getAccessToken(): String? {
        return dataStore.data.firstOrNull()
            ?.getString(ACCESS_TOKEN_KEY)
    }

    suspend fun getRefreshToken(): String? {
        return dataStore.data.firstOrNull()
            ?.getString(REFRESH_TOKEN_KEY)
    }

    suspend fun isTokenExpired(): Boolean {
        val expiry = dataStore.data.firstOrNull()
            ?.getLong(TOKEN_EXPIRY_KEY) ?: 0
        return System.currentTimeMillis() >= expiry - 60000 // 1 minute buffer
    }

    suspend fun refreshAccessToken(refreshToken: String): String? {
        return null
    }

    suspend fun clearTokens() {
        dataStore.updateDataAsync {
            it[ACCESS_TOKEN_KEY] = ""
            it[REFRESH_TOKEN_KEY] = ""
            it[TOKEN_EXPIRY_KEY] = 0L
        }.await()
    }

    suspend fun hasValidTokens(): Boolean {
        val accessToken = getAccessToken()
        val isExpired = isTokenExpired()
        return accessToken != null && accessToken.isNotEmpty() && !isExpired
    }

    suspend fun setCurrentUserId(userId: String) {
        dataStore.updateDataAsync {
            it[CURRENT_USER_ID_KEY] = userId
        }.await()
    }

    suspend fun getCurrentUserId(): String? {
        return dataStore.data.firstOrNull()
            ?.getString(CURRENT_USER_ID_KEY)
    }

    suspend fun clearCurrentUserId() {
        dataStore.updateDataAsync {
            it[CURRENT_USER_ID_KEY] = ""
        }.await()
    }

    suspend fun saveFcmToken(token: String) {
        dataStore.updateDataAsync {
            it[FCM_TOKEN_KEY] = token
        }.await()
    }

    suspend fun getFcmToken(): String? {
        return dataStore.data.firstOrNull()
            ?.getString(FCM_TOKEN_KEY)
    }
}