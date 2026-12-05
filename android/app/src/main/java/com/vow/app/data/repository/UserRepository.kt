package com.vow.app.data.repository

import com.vow.app.data.model.User

interface UserRepository {
    suspend fun getCurrentUser(): User?
    suspend fun saveUser(user: User)
    suspend fun updateUser(user: User)
    suspend fun clearUser()
    fun observeCurrentUser(): kotlinx.coroutines.flow.Flow<User?>
}