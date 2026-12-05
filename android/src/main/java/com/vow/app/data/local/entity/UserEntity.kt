package com.vow.app.data.local.entity

import androidx.room.Entity
import androidx.room.PrimaryKey
import com.vow.app.data.model.Gender
import com.vow.app.data.model.Location
import com.vow.app.data.model.Photo
import kotlinx.serialization.Serializable

@Entity(tableName = "users")
@Serializable
data class UserEntity(
    @PrimaryKey val id: String,
    val email: String,
    val name: String,
    val gender: Gender,
    val birthDate: String,
    val lookingFor: String,
    val bio: String?,
    val interests: String, // JSON string
    val values: String, // JSON string
    val familyGoals: String,
    val wantChildren: String,
    val relationshipType: String,
    val location: String?, // JSON string
    val distanceKm: Int?,
    val isVerified: Boolean,
    val isPremium: Boolean,
    val isOnline: Boolean,
    val lastActive: String?,
    val matchPercentage: Int?,
    val photos: String, // JSON string
    val createdAt: String,
    val updatedAt: String
) {
    companion object {
        fun fromUser(user: User): UserEntity {
            import kotlinx.serialization.json.Json
            val json = Json { ignoreUnknownKeys = true }
            return UserEntity(
                id = user.id,
                email = user.email,
                name = user.name,
                gender = user.gender,
                birthDate = user.birthDate,
                lookingFor = user.lookingFor.value,
                bio = user.bio,
                interests = json.encodeToString(user.interests),
                values = json.encodeToString(user.values),
                familyGoals = user.familyGoals.value,
                wantChildren = user.wantChildren.value,
                relationshipType = user.relationshipType.value,
                location = user.location?.let { json.encodeToString(it) },
                distanceKm = user.distanceKm,
                isVerified = user.isVerified,
                isPremium = user.isPremium,
                isOnline = user.isOnline,
                lastActive = user.lastActive,
                matchPercentage = user.matchPercentage,
                photos = json.encodeToString(user.photos),
                createdAt = user.createdAt,
                updatedAt = user.updatedAt
            )
        }

        fun toUser(entity: UserEntity): User {
            import kotlinx.serialization.json.Json
            val json = Json { ignoreUnknownKeys = true }
            return User(
                id = entity.id,
                email = entity.email,
                name = entity.name,
                gender = entity.gender,
                birthDate = entity.birthDate,
                lookingFor = com.vow.app.data.model.LookingFor.fromString(entity.lookingFor),
                bio = entity.bio,
                interests = json.decodeFromString(entity.interests),
                values = json.decodeFromString(entity.values),
                familyGoals = com.vow.app.data.model.FamilyGoals.fromString(entity.familyGoals),
                wantChildren = com.vow.app.data.model.WantChildren.fromString(entity.wantChildren),
                relationshipType = com.vow.app.data.model.RelationshipType.fromString(entity.relationshipType),
                location = entity.location?.let { json.decodeFromString(it) },
                distanceKm = entity.distanceKm,
                isVerified = entity.isVerified,
                isPremium = entity.isPremium,
                isOnline = entity.isOnline,
                lastActive = entity.lastActive,
                matchPercentage = entity.matchPercentage,
                photos = json.decodeFromString(entity.photos),
                createdAt = entity.createdAt,
                updatedAt = entity.updatedAt
            )
        }
    }
}