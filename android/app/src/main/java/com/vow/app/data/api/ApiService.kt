package com.vow.app.data.api

import com.vow.app.data.model.*
import retrofit2.Response
import retrofit2.http.*

interface ApiService {

    @POST("auth/login")
    suspend fun login(@Body request: LoginRequest): Response<AuthResponse>

    @POST("auth/register")
    suspend fun register(@Body request: RegisterRequest): Response<RegisterResponse>

    @POST("auth/verify-email")
    suspend fun verifyEmail(@Body request: VerifyEmailRequest): Response<Unit>

    @POST("auth/resend-verification")
    suspend fun resendVerification(@Body email: Map<String, String>): Response<Unit>

    @POST("auth/forgot-password")
    suspend fun forgotPassword(@Body request: ForgotPasswordRequest): Response<Unit>

    @POST("auth/reset-password")
    suspend fun resetPassword(@Body request: ResetPasswordRequest): Response<Unit>

    @POST("auth/refresh")
    suspend fun refreshToken(@Header("Authorization") authHeader: String): Response<AuthResponse>

    @GET("auth/me")
    suspend fun getCurrentUser(@Header("Authorization") authHeader: String): Response<User>

    @PATCH("users/me")
    suspend fun updateProfile(
        @Header("Authorization") authHeader: String,
        @Body request: ProfileUpdateRequest
    ): Response<User>

    @DELETE("users/me")
    suspend fun deleteAccount(@Header("Authorization") authHeader: String): Response<Unit>

    @GET("discover")
    suspend fun discover(
        @Header("Authorization") authHeader: String,
        @Query("limit") limit: Int = 20,
        @Query("offset") offset: Int = 0,
        @Query("age_min") ageMin: Int? = null,
        @Query("age_max") ageMax: Int? = null,
        @Query("distance_km") distanceKm: Int? = null,
        @Query("gender") gender: String? = null
    ): Response<DiscoverResponse>

    @POST("likes")
    suspend fun sendLike(
        @Header("Authorization") authHeader: String,
        @Body request: LikeRequest
    ): Response<LikeResponse>

    @GET("matches")
    suspend fun getMatches(
        @Header("Authorization") authHeader: String,
        @Query("limit") limit: Int = 50,
        @Query("offset") offset: Int = 0
    ): Response<MatchesResponse>

    @GET("matches/{matchId}")
    suspend fun getMatch(
        @Header("Authorization") authHeader: String,
        @Path("matchId") matchId: String
    ): Response<Match>

    @DELETE("matches/{matchId}")
    suspend fun unmatch(
        @Header("Authorization") authHeader: String,
        @Path("matchId") matchId: String
    ): Response<Unit>

    @GET("matches/{matchId}/messages")
    suspend fun getMessages(
        @Header("Authorization") authHeader: String,
        @Path("matchId") matchId: String,
        @Query("limit") limit: Int = 50,
        @Query("before") before: String? = null
    ): Response<MessagesResponse>

    @POST("matches/{matchId}/messages")
    suspend fun sendMessage(
        @Header("Authorization") authHeader: String,
        @Path("matchId") matchId: String,
        @Body request: SendMessageRequest
    ): Response<Message>

    @PATCH("matches/{matchId}/messages/read")
    suspend fun markMessagesRead(
        @Header("Authorization") authHeader: String,
        @Path("matchId") matchId: String
    ): Response<Unit>

    @GET("health")
    suspend fun health(): Response<HealthResponse>

    @GET("verification/status")
    suspend fun getVerificationStatus(
        @Header("Authorization") authHeader: String
    ): Response<VerificationStatusResponse>

    @POST("verification/start")
    suspend fun startVerification(
        @Header("Authorization") authHeader: String
    ): Response<Unit>

    @GET("premium/status")
    suspend fun getPremiumStatus(
        @Header("Authorization") authHeader: String
    ): Response<PremiumStatusResponse>

    @POST("premium/checkout")
    suspend fun createCheckout(
        @Header("Authorization") authHeader: String,
        @Body plan: Map<String, String>
    ): Response<PaddleCheckoutResponse>

    @POST("users/{userId}/report")
    suspend fun reportUser(
        @Header("Authorization") authHeader: String,
        @Path("userId") userId: String,
        @Body request: Map<String, String>
    ): Response<Unit>

    @POST("users/{userId}/block")
    suspend fun blockUser(
        @Header("Authorization") authHeader: String,
        @Path("userId") userId: String
    ): Response<Unit>

    @DELETE("users/{userId}/block")
    suspend fun unblockUser(
        @Header("Authorization") authHeader: String,
        @Path("userId") userId: String
    ): Response<Unit>

    @GET("users/blocked")
    suspend fun getBlockedUsers(
        @Header("Authorization") authHeader: String
    ): Response<List<User>>
}