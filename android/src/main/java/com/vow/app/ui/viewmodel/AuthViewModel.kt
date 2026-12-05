package com.vow.app.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.vow.app.data.api.ApiService
import com.vow.app.data.model.AuthResponse
import com.vow.app.data.model.LoginRequest
import com.vow.app.data.model.RegisterRequest
import com.vow.app.data.model.VerifyEmailRequest
import com.vow.app.data.model.ForgotPasswordRequest
import com.vow.app.data.model.ResetPasswordRequest
import com.vow.app.util.TokenManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.koin.androidx.viewmodel.ext.viewModel
import org.koin.core.parameter.parametersOf
import retrofit2.Response

sealed interface AuthState {
    data class Authenticated(val user: com.vow.app.data.model.User) : AuthState
    object Unauthenticated : AuthState
    object Loading : AuthState
    data class Error(val message: String) : AuthState
}

class AuthViewModel(
    private val apiService: ApiService,
    private val tokenManager: TokenManager,
    private val userRepository: com.vow.app.data.repository.UserRepository
) : ViewModel() {

    private val _authState = MutableStateFlow<AuthState>(AuthState.Loading)
    val authState = _authState.asStateFlow()

    init {
        checkAuthStatus()
    }

    private fun checkAuthStatus() {
        viewModelScope.launch {
            val hasTokens = tokenManager.hasValidTokens()
            if (hasTokens) {
                fetchCurrentUser()
            } else {
                _authState.value = AuthState.Unauthenticated
            }
        }
    }

    private fun fetchCurrentUser() {
        viewModelScope.launch {
            val response = apiService.getCurrentUser("Bearer ${tokenManager.getAccessToken().await()}")
            if (response.isSuccessful) {
                response.body()?.let { user ->
                    userRepository.saveUser(user)
                    _authState.value = AuthState.Authenticated(user)
                }
            } else {
                tokenManager.clearTokens()
                _authState.value = AuthState.Unauthenticated
            }
        }
    }

    fun login(email: String, password: String, rememberMe: Boolean = true) {
        viewModelScope.launch {
            _authState.value = AuthState.Loading
            val response = apiService.login(LoginRequest(email, password, rememberMe))
            if (response.isSuccessful) {
                response.body()?.let { authResponse ->
                    tokenManager.saveTokens(authResponse)
                    userRepository.saveUser(authResponse.user)
                    _authState.value = AuthState.Authenticated(authResponse.user)
                }
            } else {
                _authState.value = AuthState.Error(response.body()?.message ?: "Login failed")
            }
        }
    }

    fun register(request: RegisterRequest) {
        viewModelScope.launch {
            _authState.value = AuthState.Loading
            val response = apiService.register(request)
            if (response.isSuccessful) {
                _authState.value = AuthState.Authenticated(com.vow.app.data.model.User(
                    id = response.body()?.id ?: "",
                    email = request.email,
                    name = request.name,
                    gender = com.vow.app.data.model.Gender.fromString(request.gender),
                    birthDate = request.birthDate,
                    lookingFor = com.vow.app.data.model.LookingFor.fromString(request.lookingFor),
                    bio = null,
                    photos = emptyList(),
                    interests = emptyList(),
                    values = emptyList(),
                    familyGoals = com.vow.app.data.model.FamilyGoals.SERIOUS,
                    wantChildren = com.vow.app.data.model.WantChildren.NOT_SURE,
                    relationshipType = com.vow.app.data.model.RelationshipType.SERIOUS,
                    location = null,
                    distanceKm = null,
                    isVerified = false,
                    isPremium = false,
                    isOnline = true,
                    lastActive = null,
                    matchPercentage = null,
                    createdAt = java.time.Instant.now().toString(),
                    updatedAt = java.time.Instant.now().toString()
                ))
            } else {
                _authState.value = AuthState.Error(response.body()?.message ?: "Registration failed")
            }
        }
    }

    fun verifyEmail(token: String) {
        viewModelScope.launch {
            _authState.value = AuthState.Loading
            val response = apiService.verifyEmail(VerifyEmailRequest(token))
            if (response.isSuccessful) {
                fetchCurrentUser()
            } else {
                _authState.value = AuthState.Error(response.body()?.message ?: "Verification failed")
            }
        }
    }

    fun resendVerification() {
        viewModelScope.launch {
            val email = userRepository.getCurrentUser()?.email ?: return@launch
            val response = apiService.resendVerification(mapOf("email" to email))
            if (!response.isSuccessful) {
                _authState.value = AuthState.Error(response.body()?.message ?: "Failed to resend verification")
            }
        }
    }

    fun forgotPassword(email: String) {
        viewModelScope.launch {
            val response = apiService.forgotPassword(ForgotPasswordRequest(email))
            if (!response.isSuccessful) {
                _authState.value = AuthState.Error(response.body()?.message ?: "Failed to send reset email")
            }
        }
    }

    fun resetPassword(token: String, password: String) {
        viewModelScope.launch {
            _authState.value = AuthState.Loading
            val response = apiService.resetPassword(ResetPasswordRequest(token, password))
            if (response.isSuccessful) {
                _authState.value = AuthState.Unauthenticated
            } else {
                _authState.value = AuthState.Error(response.body()?.message ?: "Password reset failed")
            }
        }
    }

    fun logout() {
        viewModelScope.launch {
            tokenManager.clearTokens()
            userRepository.clearUser()
            _authState.value = AuthState.Unauthenticated
        }
    }
}