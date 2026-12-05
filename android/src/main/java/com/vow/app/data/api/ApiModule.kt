package com.vow.app.data.api

import com.vow.app.util.Constants
import com.vow.app.util.TokenManager
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.logging.HttpLoggingInterceptor
import org.koin.dsl.module
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.util.concurrent.TimeUnit

val ApiModule = module {

    single<OkHttpClient> {
        val loggingInterceptor = HttpLoggingInterceptor().apply {
            level = if (BuildConfig.DEBUG) HttpLoggingInterceptor.Level.BODY else HttpLoggingInterceptor.Level.NONE
        }

        val authInterceptor = Interceptor { chain ->
            val tokenManager = get<TokenManager>()
            val accessToken = tokenManager.getAccessToken()

            val originalRequest = chain.request()
            val newRequest = if (accessToken != null) {
                originalRequest.newBuilder()
                    .header("Authorization", "Bearer $accessToken")
                    .build()
            } else {
                originalRequest
            }

            var response = chain.proceed(newRequest)

            if (response.code == 401 && accessToken != null) {
                val refreshToken = tokenManager.getRefreshToken()
                if (refreshToken != null) {
                    // Try to refresh token
                    val newAccessToken = tokenManager.refreshAccessToken(refreshToken)
                    if (newAccessToken != null) {
                        val retryRequest = originalRequest.newBuilder()
                            .header("Authorization", "Bearer $newAccessToken")
                            .build()
                        response = chain.proceed(retryRequest)
                    } else {
                        // Refresh failed, clear tokens
                        tokenManager.clearTokens()
                    }
                }
            }

            response
        }

        OkHttpClient.Builder()
            .addInterceptor(loggingInterceptor)
            .addInterceptor(authInterceptor)
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }

    single<Retrofit> {
        Retrofit.Builder()
            .baseUrl(Constants.API_BASE_URL)
            .client(get())
            .addConverterFactory(MoshiConverterFactory.create())
            .build()
    }

    single<ApiService> { get<Retrofit>().create(ApiService::class.java) }
}