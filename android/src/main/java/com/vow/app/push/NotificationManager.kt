package com.vow.app.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.vow.app.util.Constants

class NotificationManager private constructor(private val context: Context) {

    private val notificationManager = NotificationManagerCompat.from(context)

    companion object {
        @Volatile private var INSTANCE: NotificationManager? = null

        fun init(context: Context) {
            INSTANCE = NotificationManager(context.applicationContext)
            INSTANCE?.createNotificationChannel()
        }

        fun getInstance(): NotificationManager {
            return INSTANCE ?: throw IllegalStateException("NotificationManager not initialized. Call init() first.")
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                Constants.NOTIFICATION_CHANNEL_ID,
                Constants.NOTIFICATION_CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Vow app notifications"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 250, 250, 250)
            }
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(channel)
        }
    }

    fun showMatchNotification(matchName: String, matchId: String) {
        val intent = com.vow.app.ui.MainActivity.getMatchIntent(context, matchId)
        val pendingIntent = android.app.PendingIntent.getActivity(
            context, 0, intent,
            android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT
        )

        val notification = NotificationCompat.Builder(context, Constants.NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("New Match! 💕")
            .setContentText("You matched with $matchName")
            .setStyle(NotificationCompat.BigTextStyle().bigText("You matched with $matchName! Start a conversation now."))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_SOCIAL)
            .build()

        notificationManager.notify(matchId.hashCode(), notification)
    }

    fun showMessageNotification(senderName: String, message: String, matchId: String) {
        val intent = com.vow.app.ui.MainActivity.getMatchIntent(context, matchId)
        val pendingIntent = android.app.PendingIntent.getActivity(
            context, 0, intent,
            android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT
        )

        val notification = NotificationCompat.Builder(context, Constants.NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(senderName)
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .build()

        notificationManager.notify("$matchId-message".hashCode(), notification)
    }

    fun showLikeNotification(likerName: String, userId: String) {
        val intent = com.vow.app.ui.MainActivity.getProfileIntent(context, userId)
        val pendingIntent = android.app.PendingIntent.getActivity(
            context, 0, intent,
            android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT
        )

        val notification = NotificationCompat.Builder(context, Constants.NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("New Like! ❤️")
            .setContentText("$likerName liked your profile")
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_SOCIAL)
            .build()

        notificationManager.notify("like-$userId".hashCode(), notification)
    }

    fun cancelNotification(tag: String) {
        notificationManager.cancel(tag.hashCode())
    }

    fun cancelAllNotifications() {
        notificationManager.cancelAll()
    }
}