package com.vow.app.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.google.firebase.messaging.FirebaseMessaging

class NotificationBootReceiver : BroadcastReceiver() {

    private val TAG = "BootReceiver"

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            Log.d(TAG, "Boot completed, initializing notifications")
            NotificationManager.init(context)
            // Re-register FCM token
            FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                Log.d(TAG, "FCM token refreshed on boot: $token")
            }
        }
    }
}