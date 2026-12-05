package com.vow.app.push

import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.vow.app.util.TokenManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.koin.core.context.startKoin
import org.koin.core.context.stopKoin

class VowFirebaseMessagingService : FirebaseMessagingService() {

    private val TAG = "VowFCM"

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.d(TAG, "Refreshed token: $token")
        saveTokenToPreferences(token)
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        Log.d(TAG, "From: ${remoteMessage.from}")

        if (remoteMessage.data.isNotEmpty()) {
            Log.d(TAG, "Message data: ${remoteMessage.data}")
            handleDataMessage(remoteMessage.data)
        }

        remoteMessage.notification?.let {
            Log.d(TAG, "Message Notification Body: ${it.body}")
            handleNotification(it.title, it.body, remoteMessage.data)
        }
    }

    private fun handleDataMessage(data: Map<String, String>) {
        val type = data["type"] ?: return
        when (type) {
            "match" -> {
                val matchName = data["match_name"] ?: "Someone"
                val matchId = data["match_id"] ?: return
                NotificationManager.getInstance().showMatchNotification(matchName, matchId)
            }
            "message" -> {
                val senderName = data["sender_name"] ?: "Someone"
                val message = data["message"] ?: ""
                val matchId = data["match_id"] ?: return
                NotificationManager.getInstance().showMessageNotification(senderName, message, matchId)
            }
            "like" -> {
                val likerName = data["liker_name"] ?: "Someone"
                val userId = data["user_id"] ?: return
                NotificationManager.getInstance().showLikeNotification(likerName, userId)
            }
        }
    }

    private fun handleNotification(title: String?, body: String?, data: Map<String, String>) {
        // Handle notification payload when app is in background
    }

    private fun saveTokenToPreferences(token: String) {
        // Save FCM token to send to backend
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val tokenManager = startKoin().get<TokenManager>()
                tokenManager.saveFcmToken(token)
                stopKoin()
            } catch (e: Exception) {
                Log.e(TAG, "Failed to save FCM token", e)
            }
        }
    }
}