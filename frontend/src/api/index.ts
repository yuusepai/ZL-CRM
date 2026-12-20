import axios from 'axios';
import { router } from '@/router/index';

const api = axios.create({
  baseURL: '/api/v1',
  timeout: 30000,
});

/**
 * Gọi AI phải chờ lâu hơn 30 giây: model free của OpenRouter đo được 10–30 giây,
 * có lượt chạm 60 giây rồi phải gọi lại. Trước đây axios cắt ở 30 giây nên UI
 * báo "Không thể tạo gợi ý AI" trong khi backend vẫn đang chạy.
 */
const AI_TIMEOUT_MS = 180_000;
for (const path of ['/ai/suggest', '/ai/summarize', '/ai/sentiment', '/ai/daily-brief/ask', '/ai/test', '/ai/format-rich']) {
  api.interceptors.request.use((config) => {
    if ((config.url ?? '').startsWith(path)) config.timeout = AI_TIMEOUT_MS;
    return config;
  });
}

// Token có thể nằm ở localStorage (ghi nhớ) hoặc sessionStorage (phiên tạm).
function readToken(): string | null {
  return localStorage.getItem('token') || sessionStorage.getItem('token');
}

// JWT interceptor
api.interceptors.request.use((config) => {
  const token = readToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Response interceptor — handle 401
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      localStorage.removeItem('token');
      sessionStorage.removeItem('token');
      // Use Vue Router instead of hard reload to prevent redirect loops
      const currentPath = router.currentRoute.value.path;
      if (currentPath !== '/login' && currentPath !== '/setup') {
        router.replace('/login');
      }
    }
    return Promise.reject(error);
  },
);

export { api };
