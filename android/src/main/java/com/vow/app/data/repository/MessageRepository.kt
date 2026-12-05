package com.vow.app.data.repository

import com.vow.app.data.model.Message
import kotlinx.coroutines.flow.Flow

interface MessageRepository {
    suspend fun getMessages(matchId: String, limit: Int): List<Message>
    suspend fun getMessagesBefore(matchId: String, before: String, limit: Int): List<Message>
    suspend fun saveMessages(matchId: String, messages: List<Message>)
    suspend fun saveMessage(message: Message)
    suspend fun markAllRead(matchId: String)
    suspend fun deleteByMatchId(matchId: String)
    suspend fun getUnreadCount(matchId: String, currentUserId: String): Int
    fun observeMessages(matchId: String, limit: Int): Flow<List<Message>>
}