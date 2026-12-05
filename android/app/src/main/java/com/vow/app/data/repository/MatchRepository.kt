package com.vow.app.data.repository

import com.vow.app.data.model.Match
import kotlinx.coroutines.flow.Flow

interface MatchRepository {
    suspend fun getMatches(): List<Match>
    suspend fun saveMatches(matches: List<Match>)
    suspend fun saveMatch(match: Match)
    suspend fun deleteMatch(matchId: String)
    suspend fun updateUnreadCount(matchId: String, count: Int)
    suspend fun clearAll()
    fun observeMatches(): Flow<List<Match>>
    fun observeUnreadMatches(): Flow<List<Match>>
    suspend fun getTotalUnreadCount(): Int
}