package com.vow.app.data.local

import android.content.Context
import androidx.room.Room
import com.vow.app.data.local.dao.MatchDao
import com.vow.app.data.local.dao.MessageDao
import com.vow.app.data.local.dao.UserDao
import com.vow.app.data.local.entity.MatchEntity
import com.vow.app.data.local.entity.MessageEntity
import com.vow.app.data.local.entity.UserEntity
import com.vow.app.data.model.User
import org.koin.dsl.module

val LocalModule = module {

    single<AppDatabase> {
        Room.databaseBuilder(
            androidContext(),
            AppDatabase::class.java, "vow_database"
        ).fallbackToDestructiveMigration().build()
    }

    single<UserDao> { get<AppDatabase>().userDao() }
    single<MatchDao> { get<AppDatabase>().matchDao() }
    single<MessageDao> { get<AppDatabase>().messageDao() }

    single<UserRepository> { UserRepositoryImpl(get(), get()) }
    single<MatchRepository> { MatchRepositoryImpl(get(), get()) }
    single<MessageRepository> { MessageRepositoryImpl(get(), get()) }
}