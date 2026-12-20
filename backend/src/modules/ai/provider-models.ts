/**
 * provider-models.ts — lấy danh sách model bằng API của chính provider.
 *
 * Registry chỉ biết các id cấu hình sẵn trong env, nên khi org đã có key thì hỏi
 * thẳng provider để người dùng chọn được model mà tài khoản đó thực sự dùng được.
 * Kết quả giữ 5 phút; cache khoá theo provider + 8 ký tự cuối của key + baseUrl,
 * nên hai org dùng key khác nhau (hoặc cùng key trỏ hai proxy khác nhau) không lẫn nhau.
 */
import { logger } from '../../shared/utils/logger.js';

export type ProviderModelOption = { title: string; value: string };

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; models: ProviderModelOption[] }>();

type ModelListing = {
  url: string;
  headers: Record<string, string>;
  pick: (payload: unknown) => ProviderModelOption[];
};

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function listOf(value: unknown, key: string): unknown[] {
  const items = field(value, key);
  return Array.isArray(items) ? items : [];
}

function textOf(value: unknown, key: string): string | null {
  const raw = field(value, key);
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/** Kiểu trả về của OpenAI/Qwen/Kimi/Anthropic: { data: [{ id }] } */
function fromIdList(payload: unknown): ProviderModelOption[] {
  return listOf(payload, 'data')
    .map((item) => textOf(item, 'id'))
    .filter((id): id is string => id !== null)
    .sort((a, b) => a.localeCompare(b))
    .map((id) => ({ title: id, value: id }));
}

/** Kiểu trả về của Gemini: { models: [{ name: 'models/gemini-…', supportedGenerationMethods }] } */
function fromGeminiList(payload: unknown): ProviderModelOption[] {
  return listOf(payload, 'models')
    .filter((item) => {
      const methods = field(item, 'supportedGenerationMethods');
      return !Array.isArray(methods) || methods.includes('generateContent');
    })
    .map((item) => textOf(item, 'name')?.replace(/^models\//, '') ?? null)
    .filter((id): id is string => id !== null)
    .sort((a, b) => a.localeCompare(b))
    .map((id) => ({ title: id, value: id }));
}

/** OpenRouter: đẩy model giá 0 lên trước, còn lại xếp theo id. */
function fromOpenRouterList(payload: unknown): ProviderModelOption[] {
  const models = listOf(payload, 'data')
    .map((item) => {
      const id = textOf(item, 'id');
      if (!id) return null;
      const isFree = id.endsWith(':free') || id === 'openrouter/free';
      return { title: isFree ? `${id.replace(':free', '')} (miễn phí)` : id, value: id, isFree };
    })
    .filter((item): item is ProviderModelOption & { isFree: boolean } => item !== null);
  return models
    .sort((a, b) => {
      if (a.isFree !== b.isFree) return a.isFree ? -1 : 1;
      if (a.value === 'openrouter/free') return -1;
      if (b.value === 'openrouter/free') return 1;
      return a.value.localeCompare(b.value);
    })
    .map(({ title, value }) => ({ title, value }));
}

/** Provider không có endpoint liệt kê model, hoặc không cần gọi mạng. */
function buildListing(provider: string, apiKey: string, baseUrl: string): ModelListing | null {
  switch (provider) {
    case 'anthropic':
      /* Gửi cùng bộ header như lượt gọi tạo văn bản (`providers/anthropic.ts`):
       * token có thể là khoá proxy nên chỉ `x-api-key` là chưa đủ. */
      return {
        url: `${baseUrl}/v1/models?limit=100`,
        headers: { 'x-api-key': apiKey, authorization: `Bearer ${apiKey}`, 'anthropic-version': '2023-06-01' },
        pick: fromIdList,
      };
    case 'openai':
      return { url: `${baseUrl}/v1/models`, headers: { authorization: `Bearer ${apiKey}` }, pick: fromIdList };
    case 'qwen':
      return { url: `${baseUrl}/compatible-mode/v1/models`, headers: { authorization: `Bearer ${apiKey}` }, pick: fromIdList };
    case 'kimi':
      return { url: `${baseUrl}/v1/models`, headers: { authorization: `Bearer ${apiKey}` }, pick: fromIdList };
    case 'openrouter':
      /* Catalogue của OpenRouter đọc công khai, không cần key. */
      return {
        url: `${baseUrl}/models`,
        headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
        pick: fromOpenRouterList,
      };
    case 'gemini':
      return { url: `${baseUrl}/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=200`, headers: {}, pick: fromGeminiList };
    default:
      return null;
  }
}

/**
 * Danh sách model provider báo về cho key này. Ném lỗi khi provider từ chối key
 * hoặc mạng hỏng — nơi gọi quyết định cách báo cho người dùng.
 */
export async function listProviderModels(provider: string, apiKey: string, baseUrl: string): Promise<ProviderModelOption[]> {
  const listing = buildListing(provider, apiKey, baseUrl);
  if (!listing) return [];

  const cacheKey = `${provider}:${apiKey.slice(-8) || 'public'}:${baseUrl}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.models;

  const response = await fetch(listing.url, { headers: listing.headers, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) {
    logger.warn(`[ai] Liệt kê model ${provider} thất bại: HTTP ${response.status}`);
    throw new Error(`Provider trả về HTTP ${response.status} khi liệt kê model`);
  }
  const models = listing.pick(await response.json());
  cache.set(cacheKey, { at: Date.now(), models });
  return models;
}

/** Xoá cache sau khi org đổi key, để danh sách model được lấy lại bằng key mới. */
export function invalidateProviderModelCache(provider: string) {
  for (const key of [...cache.keys()]) {
    if (key.startsWith(`${provider}:`)) cache.delete(key);
  }
}
