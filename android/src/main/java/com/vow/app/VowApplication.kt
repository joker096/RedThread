package com.vow.app

import android.app.Application
import android.content.Context
import androidx.lifecycle.ProcessLifecycleOwner
import com.vow.app.data.api.ApiModule
import com.vow.app.data.local.LocalModule
import com.vow.app.di.AppModule
import com.vow.app.push.NotificationManager
import com.vow.app.ui.theme.Theme
import org.koin.android.ext.koin.androidContext
import org.koin.androidx.compose.ext.android.composeViewLifecycleOwner
import org.koin.core.context.startKoin
import org.koin.core.logger.Level
import org.koin.core.logger.Logger

class VowApplication : Application() {

    override fun onCreate() {
        super.onCreate()

        startKoin {
            androidLogger(Level.INFO)
            androidContext(this@VowApplication)
            modules(listOf(AppModule, ApiModule, LocalModule))
        }

        // Initialize notification manager
        NotificationManager.init(this)
    }
}