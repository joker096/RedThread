package com.vow.app.data.repository

import com.vow.app.data.local.dao.UserDao
import com.vow.app.data.local.entity.UserEntity
import com.vow.app.data.model.User
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

class UserRepositoryImpl(
    private val userDao: UserDao,
    private val tokenManager: com.vow.app.util.TokenManager
) : UserRepository {

    private val CURRENT_USER_ID_KEY = "current_user_id"

    override suspend fun getCurrentUser(): User? {
        val userId = tokenManager.getCurrentUserId()
        return userId?.let { userDao.getById(it)?.let { UserEntity.toUser(it) } }
    }

    override suspend fun saveUser(user: User) {
        userDao.insert(UserEntity.fromUser(user))
        tokenManager.setCurrentUserId(user.id)
    }

    override suspend fun updateUser(user: User) {
        userDao.insert(UserEntity.fromUser(user))
    }

    override suspend fun clearUser() {
        val userId = tokenManager.getCurrentUserId()
        userId?.let { userDao.delete(it) }
        tokenManager.clearCurrentUserId()
    }

    override fun observeCurrentUser(): Flow<User?> {
        val userId = tokenManager.getCurrentUserId()
        return if (userId != null) {
            userDao.getByIdFlow(userId).map { it?.let { UserEntity.toUser(it) } }
        } else {
            kotlinx.coroutines.flow.flowOf(null)
        }
    }
}