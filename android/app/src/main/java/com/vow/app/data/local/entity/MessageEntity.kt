package com.vow.app.data.local.entity

import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey
import kotlinx.serialization.Serializable

@Entity(
    tableName = "messages",
    foreignKeys = [
        ForeignKey(entity = MatchEntity::class, parentColumns = ["id"], childColumns = ["match_id"], onDelete = ForeignKey.CASCADE)
    ],
    indices = [Index("match_id"), Index("created_at")]
)
@Serializable
data class MessageEntity(
    @PrimaryKey val id: String,
    val matchId: String,
    val senderId: String,
    val content: String,
    val type: String,
    val mediaUrl: String?,
    val isRead: Boolean,
    val createdAt: String
) {
    companion object {
        fun fromMessage(message: Message): MessageEntity {
            return MessageEntity(
                id = message.id,
                matchId = message.matchId,
                senderId = message.senderId,
                content = message.content,
                type = message.type.value,
                mediaUrl = message.mediaUrl,
                isRead = message.isRead,
                createdAt = message.createdAt
            )
        }

        fun toMessage(entity: MessageEntity): Message {
            return Message(
                id = entity.id,
                matchId = entity.matchId,
                senderId = entity.senderId,
                content = entity.content,
                type = com.vow.app.data.model.MessageType.values().first { it.value == entity.type },
                mediaUrl = entity.mediaUrl,
                isRead = entity.isRead,
                createdAt = entity.createdAt
            )
        }
    }
}