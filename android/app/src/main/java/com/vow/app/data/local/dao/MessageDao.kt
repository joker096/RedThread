package com.vow.app.data.local.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.vow.app.data.local.entity.MessageEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface MessageDao {

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(message: MessageEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAll(messages: List<MessageEntity>)

    @Query("SELECT * FROM messages WHERE match_id = :matchId ORDER BY created_at DESC LIMIT :limit")
    suspend fun getByMatchId(matchId: String, limit: Int): List<MessageEntity>

    @Query("SELECT * FROM messages WHERE match_id = :matchId AND created_at < :before ORDER BY created_at DESC LIMIT :limit")
    suspend fun getByMatchIdBefore(matchId: String, before: String, limit: Int): List<MessageEntity>

    @Query("SELECT * FROM messages WHERE match_id = :matchId ORDER BY created_at DESC LIMIT :limit")
    fun getByMatchIdFlow(matchId: String, limit: Int): Flow<List<MessageEntity>>

    @Query("SELECT * FROM messages WHERE id = :id")
    suspend fun getById(id: String): MessageEntity?

    @Query("UPDATE messages SET is_read = 1 WHERE match_id = :matchId")
    suspend fun markAllRead(matchId: String)

    @Query("DELETE FROM messages WHERE match_id = :matchId")
    suspend fun deleteByMatchId(matchId: String)

    @Query("DELETE FROM messages WHERE id = :id")
    suspend fun delete(id: String)

    @Query("SELECT COUNT(*) FROM messages WHERE match_id = :matchId AND is_read = 0 AND sender_id != :currentUserId")
    suspend fun getUnreadCount(matchId: String, currentUserId: String): Int
}