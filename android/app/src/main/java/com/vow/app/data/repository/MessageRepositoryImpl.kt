package com.vow.app.data.repository

import com.vow.app.data.local.dao.MessageDao
import com.vow.app.data.local.entity.MessageEntity
import com.vow.app.data.model.Message
import kotlinx.coroutines.flow.Flow

class MessageRepositoryImpl(
    private val messageDao: MessageDao
) : MessageRepository {

    override suspend fun getMessages(matchId: String, limit: Int): List<Message> {
        return messageDao.getByMatchId(matchId, limit).map { MessageEntity.toMessage(it) }
    }

    override suspend fun getMessagesBefore(matchId: String, before: String, limit: Int): List<Message> {
        return messageDao.getByMatchIdBefore(matchId, before, limit).map { MessageEntity.toMessage(it) }
    }

    override suspend fun saveMessages(matchId: String, messages: List<Message>) {
        messageDao.insertAll(messages.map { MessageEntity.fromMessage(it) })
    }

    override suspend fun saveMessage(message: Message) {
        messageDao.insert(MessageEntity.fromMessage(message))
    }

    override suspend fun markAllRead(matchId: String) {
        messageDao.markAllRead(matchId)
    }

    override suspend fun deleteByMatchId(matchId: String) {
        messageDao.deleteByMatchId(matchId)
    }

    override suspend fun getUnreadCount(matchId: String, currentUserId: String): Int {
        return messageDao.getUnreadCount(matchId, currentUserId)
    }

    override fun observeMessages(matchId: String, limit: Int): Flow<List<Message>> {
        return messageDao.getByMatchIdFlow(matchId, limit).map { entities ->
            entities.map { MessageEntity.toMessage(it) }
        }
    }
}