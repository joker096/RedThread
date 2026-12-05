package com.vow.app.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import com.vow.app.data.local.entity.MatchEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface MatchDao {

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(match: MatchEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAll(matches: List<MatchEntity>)

    @Query("SELECT * FROM matches WHERE id = :id")
    suspend fun getById(id: String): MatchEntity?

    @Query("SELECT * FROM matches WHERE id = :id")
    fun getByIdFlow(id: String): Flow<MatchEntity?>

    @Query("SELECT * FROM matches ORDER BY created_at DESC LIMIT :limit OFFSET :offset")
    suspend fun getAll(limit: Int, offset: Int): List<MatchEntity>

    @Query("SELECT * FROM matches ORDER BY created_at DESC LIMIT :limit OFFSET :offset")
    fun getAllFlow(limit: Int, offset: Int): Flow<List<MatchEntity>>

    @Query("SELECT * FROM matches WHERE unread_count > 0")
    fun getUnreadMatchesFlow(): Flow<List<MatchEntity>>

    @Query("UPDATE matches SET unread_count = :count WHERE id = :id")
    suspend fun updateUnreadCount(id: String, count: Int)

    @Query("DELETE FROM matches WHERE id = :id")
    suspend fun delete(id: String)

    @Query("DELETE FROM matches")
    suspend fun clearAll()

    @Transaction
    @Query("SELECT * FROM matches WHERE id IN (:ids)")
    suspend fun getByIds(ids: List<String>): List<MatchEntity>

    @Query("SELECT COUNT(*) FROM matches WHERE unread_count > 0")
    suspend fun getTotalUnreadCount(): Int
}