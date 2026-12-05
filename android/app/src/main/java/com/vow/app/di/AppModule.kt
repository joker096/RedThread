package com.vow.app.di

import com.vow.app.data.repository.MatchRepository
import com.vow.app.data.repository.MatchRepositoryImpl
import com.vow.app.data.repository.MessageRepository
import com.vow.app.data.repository.MessageRepositoryImpl
import com.vow.app.data.repository.UserRepository
import com.vow.app.data.repository.UserRepositoryImpl
import com.vow.app.push.NotificationManager
import com.vow.app.ui.navigation.AppNavigator
import com.vow.app.util.TokenManager
import org.koin.dsl.module

val AppModule = module {
    single<TokenManager> { TokenManager(androidContext()) }
    single<UserRepository> { UserRepositoryImpl(get(), get()) }
    single<MatchRepository> { MatchRepositoryImpl(get(), get()) }
    single<MessageRepository> { MessageRepositoryImpl(get()) }
    single<NotificationManager> { NotificationManager(androidContext()) }
    single<AppNavigator> { AppNavigator() }
}