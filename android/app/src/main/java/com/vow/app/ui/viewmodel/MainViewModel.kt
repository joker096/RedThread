package com.vow.app.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.vow.app.data.api.ApiService
import com.vow.app.data.model.DiscoverResponse
import com.vow.app.data.model.LikeRequest
import com.vow.app.data.model.LikeResponse
import com.vow.app.data.model.LikeType
import com.vow.app.data.model.Match
import com.vow.app.data.model.MatchesResponse
import com.vow.app.data.model.Message
import com.vow.app.data.model.MessagesResponse
import com.vow.app.data.model.SendMessageRequest
import com.vow.app.data.model.MessageType
import com.vow.app.data.model.User
import com.vow.app.data.repository.MatchRepository
import com.vow.app.data.repository.MessageRepository
import com.vow.app.data.repository.UserRepository
import com.vow.app.util.TokenManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import retrofit2.Response

class MainViewModel(
    private val apiService: ApiService,
    private val tokenManager: TokenManager,
    private val userRepository: UserRepository,
    private val matchRepository: MatchRepository,
    private val messageRepository: MessageRepository
) : ViewModel() {

    private val _discoverUsers = MutableStateFlow<List<User>>(emptyList())
    val discoverUsers = _discoverUsers.asStateFlow()

    private val _matches = MutableStateFlow<List<Match>>(emptyList())
    val matches = _matches.asStateFlow()

    private val _currentMatchMessages = MutableStateFlow<List<Message>>(emptyList())
    val currentMatchMessages = _currentMatchMessages.asStateFlow()

    private val _isLoading = MutableStateFlow(false)
    val isLoading = _isLoading.asStateFlow()

    private val _error = MutableStateFlow<String?>(null)
    val error = _error.asStateFlow()

    private var currentMatchId: String? = null

    fun loadDiscover(refresh: Boolean = false) {
        viewModelScope.launch {
            if (refresh) _isLoading.value = true
            _error.value = null

            val response = apiService.discover("Bearer ${tokenManager.getAccessToken().await()}")
            if (response.isSuccessful) {
                response.body()?.let { discoverResponse ->
                    val users = discoverResponse.users
                    if (refresh) {
                        _discoverUsers.value = users
                    } else {
                        _discoverUsers.value = _discoverUsers.value + users
                    }
                }
            } else {
                _error.value = response.body()?.message ?: "Failed to load profiles"
            }
            _isLoading.value = false
        }
    }

    fun sendLike(targetUserId: String, type: LikeType = LikeType.LIKE) {
        viewModelScope.launch {
            val response = apiService.sendLike(
                "Bearer ${tokenManager.getAccessToken().await()}",
                LikeRequest(targetUserId, type)
            )
            if (response.isSuccessful) {
                response.body()?.let { likeResponse ->
                    if (likeResponse.matched) {
                        likeResponse.matchId?.let { matchId ->
                            loadMatches()
                        }
                    }
                    // Remove from discover
                    _discoverUsers.value = _discoverUsers.value.filter { it.id != targetUserId }
                }
            }
        }
    }

    fun loadMatches() {
        viewModelScope.launch {
            _isLoading.value = true
            val response = apiService.getMatches("Bearer ${tokenManager.getAccessToken().await()}")
            if (response.isSuccessful) {
                response.body()?.let { matchesResponse ->
                    _matches.value = matchesResponse.matches
                    matchRepository.saveMatches(matchesResponse.matches)
                }
            }
            _isLoading.value = false
        }
    }

    fun loadMessages(matchId: String, refresh: Boolean = false) {
        currentMatchId = matchId
        viewModelScope.launch {
            if (refresh) _isLoading.value = true
            val response = apiService.getMessages(
                "Bearer ${tokenManager.getAccessToken().await()}",
                matchId
            )
            if (response.isSuccessful) {
                response.body()?.let { messagesResponse ->
                    _currentMatchMessages.value = messagesResponse.messages
                    messageRepository.saveMessages(matchId, messagesResponse.messages)
                }
            }
            _isLoading.value = false
        }
    }

    fun sendMessage(content: String, type: MessageType = MessageType.TEXT) {
        val matchId = currentMatchId ?: return
        viewModelScope.launch {
            val response = apiService.sendMessage(
                "Bearer ${tokenManager.getAccessToken().await()}",
                matchId,
                SendMessageRequest(content, type)
            )
            if (response.isSuccessful) {
                response.body()?.let { message ->
                    _currentMatchMessages.value = _currentMatchMessages.value + message
                    messageRepository.saveMessage(message)
                }
            }
        }
    }

    fun markMessagesRead(matchId: String) {
        viewModelScope.launch {
            val response = apiService.markMessagesRead(
                "Bearer ${tokenManager.getAccessToken().await()}",
                matchId
            )
            if (response.isSuccessful) {
                matchRepository.updateUnreadCount(matchId, 0)
                messageRepository.markAllRead(matchId)
            }
        }
    }

    fun unmatch(matchId: String) {
        viewModelScope.launch {
            val response = apiService.unmatch(
                "Bearer ${tokenManager.getAccessToken().await()}",
                matchId
            )
            if (response.isSuccessful) {
                _matches.value = _matches.value.filter { it.id != matchId }
                matchRepository.deleteMatch(matchId)
                messageRepository.deleteByMatchId(matchId)
            }
        }
    }

    fun clearError() {
        _error.value = null
    }
}