import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateWithGemini } from '../src/modules/ai/providers/gemini.js';

type CapturedBody = Record<string, unknown>;

/** Chặn fetch, trả về body mà provider sẽ nhận. */
function stubGemini() {
  const bodies: CapturedBody[] = [];
  vi.stubGlobal('fetch', async (_url: string, init?: { body?: string }) => {
    bodies.push(JSON.parse(init?.body ?? '{}') as CapturedBody);
    return {
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }),
    } as Response;
  });
  return bodies;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('generateWithGemini — system prompt rỗng', () => {
  it('không gửi systemInstruction khi system rỗng (Gemini trả 400 "empty text parameter")', async () => {
    const bodies = stubGemini();

    const reply = await generateWithGemini('https://generativelanguage.googleapis.com', 'key', 'gemini-2.5-flash', '', 'Trả lời đúng một chữ: OK');

    expect(reply).toBe('OK');
    expect(bodies[0]).not.toHaveProperty('systemInstruction');
    expect(bodies[0]).toHaveProperty('contents');
  });

  it('vẫn gửi systemInstruction khi có system prompt thật', async () => {
    const bodies = stubGemini();

    await generateWithGemini('https://generativelanguage.googleapis.com', 'key', 'gemini-2.5-flash', 'Bạn là trợ lý kiểm tra.', 'xin chào');

    expect(bodies[0].systemInstruction).toEqual({ parts: [{ text: 'Bạn là trợ lý kiểm tra.' }] });
  });
});
