package com.vow.app.data.model

import com.squareup.moshi.Json
import kotlinx.serialization.Serializable

@Serializable
data class AuthResponse(
    @Json(name = "access_token") val accessToken: String,
    @Json(name = "refresh_token") val refreshToken: String,
    @Json(name = "token_type") val tokenType: String,
    @Json(name = "expires_in") val expiresIn: Long,
    @Json(name = "user") val user: User
)

@Serializable
data class LoginRequest(
    @Json(name = "email") val email: String,
    @Json(name = "password") val password: String,
    @Json(name = "remember_me") val rememberMe: Boolean = true
)

@Serializable
data class RegisterRequest(
    @Json(name = "email") val email: String,
    @Json(name = "password") val password: String,
    @Json(name = "name") val name: String,
    @Json(name = "gender") val gender: String,
    @Json(name = "birth_date") val birthDate: String,
    @Json(name = "looking_for") val lookingFor: String
)

@Serializable
data class RegisterResponse(
    @Json(name = "id") val id: String,
    @Json(name = "email") val email: String,
    @Json(name = "verification_required") val verificationRequired: Boolean,
    @Json(name = "message") val message: String
)

@Serializable
data class VerifyEmailRequest(
    @Json(name = "token") val token: String
)

@Serializable
data class ForgotPasswordRequest(
    @Json(name = "email") val email: String
)

@Serializable
data class ResetPasswordRequest(
    @Json(name = "token") val token: String,
    @Json(name = "password") val password
)

@Serializable
data class ProfileUpdateRequest(
    @Json(name = "name") val name: String?,
    @Json(name = "bio") val bio: String?,
    @Json(name = "interests") val interests: List<String>?,
    @Json(name = "values") val values: List<String>?,
    @Json(name = "family_goals") val familyGoals: String?,
    @Json(name = "want_children") val wantChildren: String?,
    @Json(name = "relationship_type") val relationshipType: String?,
    @Json(name = "location") val location: Location?,
    @Json(name = "photos") val photos: List<PhotoUpload>?
)

@Serializable
data class PhotoUpload(
    @Json(name = "id") val id: String?,
    @Json(name = "url") val url: String,
    @Json(name = "is_main") val isMain: Boolean,
    @Json(name = "is_private") val isPrivate: Boolean,
    @Json(name = "order") val order: Int
)

@Serializable
data class DiscoverRequest(
    @Json(name = "limit") val limit: Int = 20,
    @Json(name = "offset") val offset: Int = 0,
    @Json(name = "age_min") val ageMin: Int?,
    @Json(name = "age_max") val ageMax: Int?,
    @Json(name = "distance_km") val distanceKm: Int?,
    @Json(name = "gender") val gender: String?
)

@Serializable
data class DiscoverResponse(
    @Json(name = "users") val users: List<User>,
    @Json(name = "total") val total: Int,
    @Json(name = "has_more") val hasMore: Boolean
)

@Serializable
data class LikeRequest(
    @Json(name = "target_user_id") val targetUserId: String,
    @Json(name = "type") val type: LikeType = LikeType.LIKE
)

@Serializable
enum class LikeType(val value: String) {
    @Json(name = "like") LIKE("like"),
    @Json(name = "super_like") SUPER_LIKE("super_like"),
    @Json(name = "pass") PASS("pass")
}

@Serializable
data class LikeResponse(
    @Json(name = "matched") val matched: Boolean,
    @Json(name = "match_id") val matchId: String?,
    @Json(name = "message") val message: String?
)

@Serializable
data class Match(
    @Json(name = "id") val id: String,
    @Json(name = "user") val user: User,
    @Json(name = "created_at") val createdAt: String,
    @Json(name = "last_message") val lastMessage: Message?,
    @Json(name = "unread_count") val unreadCount: Int
)

@Serializable
data class MatchesResponse(
    @Json(name = "matches") val matches: List<Match>,
    @Json(name = "total") val total: Int
)

@Serializable
data class Message(
    @Json(name = "id") val id: String,
    @Json(name = "match_id") val matchId: String,
    @Json(name = "sender_id") val senderId: String,
    @Json(name = "content") val content: String,
    @Json(name = "type") val type: MessageType = MessageType.TEXT,
    @Json(name = "media_url") val mediaUrl: String?,
    @Json(name = "is_read") val isRead: Boolean,
    @Json(name = "created_at") val createdAt: String
)

@Serializable
enum class MessageType(val value: String) {
    @Json(name = "text") TEXT("text"),
    @Json(name = "image") IMAGE("image"),
    @Json(name = "voice") VOICE("voice"),
    @Json(name = "system") SYSTEM("system")
}

@Serializable
data class MessagesResponse(
    @Json(name = "messages") val messages: List<Message>,
    @Json(name = "has_more") val hasMore: Boolean
)

@Serializable
data class SendMessageRequest(
    @Json(name = "content") val content: String,
    @Json(name = "type") val type: MessageType = MessageType.TEXT,
    @Json(name = "media_url") val mediaUrl: String?
)

@Serializable
data class HealthResponse(
    @Json(name = "status") val status: String,
    @Json(name = "service") val service: String
)

@Serializable
data class ErrorResponse(
    @Json(name = "error") val error: String,
    @Json(name = "message") val message: String,
    @Json(name = "details") val details: Map<String, List<String>>?
)

@Serializable
data class VerificationStatusResponse(
    @Json(name = "is_verified") val isVerified: Boolean,
    @Json(name = "verification_level") val verificationLevel: Int,
    @Json(name = "can_request") val canRequest: Boolean
)

@Serializable
data class PremiumStatusResponse(
    @Json(name = "is_premium") val isPremium: Boolean,
    @Json(name = "plan") val plan: String?,
    @Json(name = "expires_at") val expiresAt: String?,
    @Json(name = "features") val features: List<String>
)

@Serializable
data class PaddleCheckoutResponse(
    @Json(name = "checkout_url") val checkoutUrl: String,
    @Json(name = "session_id") val sessionId: String
)