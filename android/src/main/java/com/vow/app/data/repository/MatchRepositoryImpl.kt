package com.vow.app.data.repository

import com.vow.app.data.local.dao.MatchDao
import com.vow.app.data.local.dao.UserDao
import com.vow.app.data.local.entity.MatchEntity
import com.vow.app.data.local.entity.UserEntity
import com.vow.app.data.model.Match
import com.vow.app.data.model.User
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map

class MatchRepositoryImpl(
    private val matchDao: MatchDao,
    private val userDao: UserDao
) : MatchRepository {

    override suspend fun getMatches(): List<Match> {
        val matchEntities = matchDao.getAll(50, 0)
        val userEntities = userDao.getByIds(matchEntities.map { it.userId })
        val userMap = userEntities.associateBy({ it.id }, { UserEntity.toUser(it) })
        return matchEntities.mapNotNull { entity ->
            userMap[entity.userId]?.let { MatchEntity.toMatch(entity, it) }
        }
    }

    override suspend fun saveMatches(matches: List<Match>) {
        matchDao.insertAll(matches.map { MatchEntity.fromMatch(it) })
        // Also save users
        val users = matches.map { it.user }
        userDao.insertAll(users.map { UserEntity.fromUser(it) })
    }

    override suspend fun saveMatch(match: Match) {
        matchDao.insert(MatchEntity.fromMatch(match))
        userDao.insert(UserEntity.fromUser(match.user))
    }

    override suspend fun deleteMatch(matchId: String) {
        matchDao.delete(matchId)
    }

    override suspend fun updateUnreadCount(matchId: String, count: Int) {
        matchDao.updateUnreadCount(matchId, count)
    }

    override suspend fun clearAll() {
        matchDao.clearAll()
    }

    override fun observeMatches(): Flow<List<Match>> {
        return matchDao.getAllFlow(50, 0).map { matchEntities ->
            val userIds = matchEntities.map { it.userId }
            val userEntities = userDao.getByIds(userIds)
            val userMap = userEntities.associateBy({ it.id }, { UserEntity.toUser(it) })
            matchEntities.mapNotNull { entity ->
                userMap[entity.userId]?.let { MatchEntity.toMatch(entity, it) }
            }
        }
    }

    override fun observeUnreadMatches(): Flow<List<Match>> {
        return matchDao.getUnreadMatchesFlow().map { matchEntities ->
            val userIds = matchEntities.map { it.userId }
            val userEntities = userDao.getByIds(userIds)
            val userMap = userEntities.associateBy({ it.id }, { UserEntity.toUser(it) })
            matchEntities.mapNotNull { entity ->
                userMap[entity.userId]?.let { MatchEntity.toMatch(entity, it) }
            }
        }
    }

    override suspend fun getTotalUnreadCount(): Int {
        return matchDao.getTotalUnreadCount()
    }
}