import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateProviderModelCache, listProviderModels } from '../src/modules/ai/provider-models.js';

/** Bắt request mà module gửi đi, trả về payload của provider. */
function stubFetch(payload: unknown) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  vi.stubGlobal('fetch', async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    return { ok: true, json: async () => payload } as Response;
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  invalidateProviderModelCache('anthropic');
  invalidateProviderModelCache('openai');
  invalidateProviderModelCache('gemini');
});

describe('listProviderModels — hình dạng dữ liệu provider trả về', () => {
  it('đọc danh sách kiểu Anthropic/OpenAI { data: [{ id }] } và xếp theo id', async () => {
    const calls = stubFetch({
      data: [{ id: 'claude-sonnet-4-6', type: 'model' }, { id: 'claude-haiku-4-5', type: 'model' }],
      has_more: false,
    });

    const models = await listProviderModels('anthropic', 'sk-ant-key-12345678', 'https://api.anthropic.com');

    expect(models).toEqual([
      { title: 'claude-haiku-4-5', value: 'claude-haiku-4-5' },
      { title: 'claude-sonnet-4-6', value: 'claude-sonnet-4-6' },
    ]);
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/models?limit=100');
    /* Phải gửi đủ header như lượt gọi tạo văn bản, nếu không token proxy sẽ bị 401. */
    expect(calls[0].headers).toMatchObject({
      'x-api-key': 'sk-ant-key-12345678',
      authorization: 'Bearer sk-ant-key-12345678',
      'anthropic-version': '2023-06-01',
    });
  });

  it('bỏ qua phần tử thiếu id thay vì đẩy chuỗi rỗng vào combobox', async () => {
    stubFetch({ data: [{ id: 'gpt-4o' }, { id: null }, { name: 'không có id' }, 'rác'] });

    const models = await listProviderModels('openai', 'sk-openai-key-1234', 'https://api.openai.com');

    expect(models).toEqual([{ title: 'gpt-4o', value: 'gpt-4o' }]);
  });

  it('đọc danh sách kiểu Gemini, bỏ tiền tố models/ và lọc model không sinh văn bản', async () => {
    const calls = stubFetch({
      models: [
        { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent', 'countTokens'] },
        { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/aqa', supportedGenerationMethods: ['generateAnswer'] },
      ],
    });

    const models = await listProviderModels('gemini', 'AIza-key-123456', 'https://generativelanguage.googleapis.com');

    expect(models).toEqual([
      { title: 'gemini-2.5-flash', value: 'gemini-2.5-flash' },
      { title: 'gemini-2.5-pro', value: 'gemini-2.5-pro' },
    ]);
    expect(calls[0].url).toContain('/v1beta/models?key=AIza-key-123456');
  });

  it('giữ model không khai supportedGenerationMethods (một số proxy bỏ trường này)', async () => {
    stubFetch({ models: [{ name: 'models/gemini-pro' }] });

    const models = await listProviderModels('gemini', 'AIza-key-abcdef12', 'https://proxy.example.com');

    expect(models).toEqual([{ title: 'gemini-pro', value: 'gemini-pro' }]);
  });

  it('cache theo provider nên lần gọi thứ hai không đụng mạng', async () => {
    const calls = stubFetch({ data: [{ id: 'gpt-4o-mini' }] });

    await listProviderModels('openai', 'sk-cache-key-9999', 'https://api.openai.com');
    await listProviderModels('openai', 'sk-cache-key-9999', 'https://api.openai.com');

    expect(calls).toHaveLength(1);
  });
});
