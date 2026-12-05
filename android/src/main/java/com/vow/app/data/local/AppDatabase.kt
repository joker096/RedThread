package com.vow.app.data.local

import android.content.Context
import androidx.room.Database
import androidx.room.RoomDatabase
import com.vow.app.data.local.dao.MatchDao
import com.vow.app.data.local.dao.MessageDao
import com.vow.app.data.local.dao.UserDao
import com.vow.app.data.local.entity.MatchEntity
import com.vow.app.data.local.entity.MessageEntity
import com.vow.app.data.local.entity.UserEntity

@Database(
    entities = [UserEntity::class, MatchEntity::class, MessageEntity::class],
    version = 1,
    exportSchema = false
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun userDao(): UserDao
    abstract fun matchDao(): MatchDao
    abstract fun messageDao(): MessageDao

    companion object {
        @Volatile private var INSTANCE: AppDatabase? = null

        fun getInstance(context: Context): AppDatabase {
            return INSTANCE ?: synchronized(this) {
                val instance = Room.databaseBuilder(
                    context.applicationContext,
                    AppDatabase::class.java,
                    "vow_database"
                ).fallbackToDestructiveMigration().build()
                INSTANCE = instance
                instance
            }
        }
    }
}