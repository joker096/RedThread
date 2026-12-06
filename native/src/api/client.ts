import axios, { AxiosInstance, AxiosError, InternalAxiosRequestConfig } from 'axios';
import { useAuthStore } from '../store/appStore';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const API_BASE_URL = __DEV__ ? 'http://10.0.2.2:3001' : 'https://api.vow.app';

class ApiClient {
  private client: AxiosInstance;
  private refreshPromise: Promise<string> | null = null;

  constructor() {
    this.client = axios.create({
      baseURL: API_BASE_URL,
      timeout: 15000,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      withCredentials: true,
    });

    this.client.interceptors.request.use(
      async (config: InternalAxiosRequestConfig) => {
        const token = await this.getSessionToken();
        if (token) {
          config.headers = config.headers || {};
          config.headers.Cookie = `nit_session=${token}`;
        }
        config.headers['X-Requested-With'] = 'XMLHttpRequest';
        if (Platform.OS !== 'web') {
          config.headers['Origin'] = 'vow://app';
        }
        return config;
      },
      (error) => Promise.reject(error)
    );

    this.client.interceptors.response.use(
      (response) => response,
      async (error: AxiosError) => {
        const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

        if (error.response?.status === 401 && !originalRequest._retry) {
          originalRequest._retry = true;

          try {
            const newToken = await this.refreshSession();
            if (newToken && originalRequest.headers) {
              originalRequest.headers.Cookie = `nit_session=${newToken}`;
              return this.client(originalRequest);
            }
          } catch {
            useAuthStore.getState().clearAuth();
          }
        }

        return Promise.reject(error);
      }
    );
  }

  private async getSessionToken(): Promise<string | null> {
    if (Platform.OS === 'web') {
      return useAuthStore.getState().sessionToken;
    }
    return SecureStore.getItemAsync('nit_session');
  }

  private async setSessionToken(token: string): Promise<void> {
    if (Platform.OS === 'web') {
      useAuthStore.getState().setAuth(useAuthStore.getState().user!, token);
    } else {
      await SecureStore.setItemAsync('nit_session', token);
    }
  }

  private async clearSessionToken(): Promise<void> {
    if (Platform.OS === 'web') {
      useAuthStore.getState().clearAuth();
    } else {
      await SecureStore.deleteItemAsync('nit_session');
    }
  }

  private async refreshSession(): Promise<string> {
    if (this.refreshPromise) return this.refreshPromise;

    this.refreshPromise = (async () => {
      try {
        const response = await this.client.post('/api/auth/refresh');
        const token = this.extractSessionCookie(response);
        if (token) {
          await this.setSessionToken(token);
          return token;
        }
        throw new Error('No session token in refresh response');
      } catch (e) {
        throw e;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  private extractSessionCookie(response: any): string | null {
    const setCookie = response.headers?.['set-cookie'];
    if (!setCookie) return null;
    const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
    const sessionCookie = cookies.find(c => c.startsWith('nit_session='));
    return sessionCookie?.split(';')[0]?.replace('nit_session=', '') || null;
  }

  async get<T>(url: string, params?: Record<string, any>): Promise<T> {
    const response = await this.client.get<T>(url, { params });
    return response.data;
  }

  async post<T>(url: string, data?: any): Promise<T> {
    const response = await this.client.post<T>(url, data);
    return response.data;
  }

  async patch<T>(url: string, data?: any): Promise<T> {
    const response = await this.client.patch<T>(url, data);
    return response.data;
  }

  async delete<T>(url: string): Promise<T> {
    const response = await this.client.delete<T>(url);
    return response.data;
  }

  async uploadPhoto(uri: string, fileName: string, mimeType: string): Promise<{ url: string }> {
    const formData = new FormData();
    formData.append('photo', {
      uri,
      name: fileName,
      type: mimeType,
    } as any);

    const response = await this.client.post<{ url: string }>('/api/photos', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 60000,
    });
    return response.data;
  }

  getClient(): AxiosInstance {
    return this.client;
  }
}

export const api = new ApiClient();