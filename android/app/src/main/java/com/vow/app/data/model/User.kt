package com.vow.app.data.model

import com.squareup.moshi.Json
import kotlinx.serialization.Serializable

@Serializable
data class User(
    @Json(name = "id") val id: String,
    @Json(name = "email") val email: String,
    @Json(name = "name") val name: String,
    @Json(name = "gender") val gender: Gender,
    @Json(name = "birth_date") val birthDate: String,
    @Json(name = "looking_for") val lookingFor: LookingFor,
    @Json(name = "bio") val bio: String?,
    @Json(name = "photos") val photos: List<Photo>,
    @Json(name = "interests") val interests: List<String>,
    @Json(name = "values") val values: List<String>,
    @Json(name = "family_goals") val familyGoals: FamilyGoals,
    @Json(name = "want_children") val wantChildren: WantChildren,
    @Json(name = "relationship_type") val relationshipType: RelationshipType,
    @Json(name = "location") val location: Location?,
    @Json(name = "distance_km") val distanceKm: Int?,
    @Json(name = "is_verified") val isVerified: Boolean,
    @Json(name = "is_premium") val isPremium: Boolean,
    @Json(name = "is_online") val isOnline: Boolean,
    @Json(name = "last_active") val lastActive: String?,
    @Json(name = "match_percentage") val matchPercentage: Int?,
    @Json(name = "created_at") val createdAt: String,
    @Json(name = "updated_at") val updatedAt: String
) {
    fun getAge(): Int {
        return try {
            val birthYear = birthDate.substring(0, 4).toInt()
            val currentYear = java.util.Calendar.getInstance().get(java.util.Calendar.YEAR)
            currentYear - birthYear
        } catch (e: Exception) {
            0
        }
    }

    fun getMainPhotoUrl(): String? {
        return photos.firstOrNull { it.isMain }?.url ?? photos.firstOrNull()?.url
    }
}

@Serializable
enum class Gender(val value: String) {
    @Json(name = "male") MALE("male"),
    @Json(name = "female") FEMALE("female"),
    @Json(name = "non_binary") NON_BINARY("non_binary");

    companion object {
        fun fromString(value: String): Gender = values().firstOrNull { it.value == value } ?: MALE
    }
}

@Serializable
enum class LookingFor(val value: String) {
    @Json(name = "women") WOMEN("women"),
    @Json(name = "men") MEN("men"),
    @Json(name = "everyone") EVERYONE("everyone");

    companion object {
        fun fromString(value: String): LookingFor = values().firstOrNull { it.value == value } ?: EVERYONE
    }
}

@Serializable
enum class FamilyGoals(val value: String) {
    @Json(name = "serious") SERIOUS("serious"),
    @Json(name = "marriage") MARRIAGE("marriage"),
    @Json(name = "open") OPEN("open");

    companion object {
        fun fromString(value: String): FamilyGoals = values().firstOrNull { it.value == value } ?: SERIOUS
    }
}

@Serializable
enum class WantChildren(val value: String) {
    @Json(name = "yes") YES("yes"),
    @Json(name = "maybe") MAYBE("maybe"),
    @Json(name = "not_sure") NOT_SURE("not_sure"),
    @Json(name = "no") NO("no");

    companion object {
        fun fromString(value: String): WantChildren = values().firstOrNull { it.value == value } ?: NOT_SURE
    }
}

@Serializable
enum class RelationshipType(val value: String) {
    @Json(name = "serious") SERIOUS("serious"),
    @Json(name = "marriage") MARRIAGE("marriage"),
    @Json(name = "open") OPEN("open");

    companion object {
        fun fromString(value: String): RelationshipType = values().firstOrNull { it.value == value } ?: SERIOUS
    }
}

@Serializable
data class Location(
    @Json(name = "lat") val lat: Double,
    @Json(name = "lng") val lng: Double,
    @Json(name = "city") val city: String?,
    @Json(name = "country") val country: String?
)

@Serializable
data class Photo(
    @Json(name = "id") val id: String,
    @Json(name = "url") val url: String,
    @Json(name = "thumbnail_url") val thumbnailUrl: String?,
    @Json(name = "is_main") val isMain: Boolean,
    @Json(name = "is_private") val isPrivate: Boolean,
    @Json(name = "moderation_status") val moderationStatus: String,
    @Json(name = "order") val order: Int
)