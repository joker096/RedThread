package com.vow.app.data.local.entity

import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey
import com.vow.app.data.model.Message
import com.vow.app.data.model.User
import kotlinx.serialization.Serializable

@Entity(
    tableName = "matches",
    foreignKeys = [
        ForeignKey(entity = UserEntity::class, parentColumns = ["id"], childColumns = ["user_id"], onDelete = ForeignKey.CASCADE)
    ],
    indices = [Index("user_id"), Index("created_at")]
)
@Serializable
data class MatchEntity(
    @PrimaryKey val id: String,
    val userId: String,
    val createdAt: String,
    val lastMessage: String?, // JSON string
    val unreadCount: Int
) {
    companion object {
        fun fromMatch(match: Match): MatchEntity {
            import kotlinx.serialization.json.Json
            val json = Json { ignoreUnknownKeys = true }
            return MatchEntity(
                id = match.id,
                userId = match.user.id,
                createdAt = match.createdAt,
                lastMessage = match.lastMessage?.let { json.encodeToString(it) },
                unreadCount = match.unreadCount
            )
        }

        fun toMatch(entity: MatchEntity, user: User): Match {
            import kotlinx.serialization.json.Json
            val json = Json { ignoreUnknownKeys = true }
            return Match(
                id = entity.id,
                user = user,
                createdAt = entity.createdAt,
                lastMessage = entity.lastMessage?.let { json.decodeFromString(it) },
                unreadCount = entity.unreadCount
            )
        }
    }
}