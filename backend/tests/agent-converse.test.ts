/**
 * agent-converse.test.ts — khoá giao thức gọi công cụ native của ba provider HTTP.
 *
 * Không có khoá thật để gọi live, nên test chặn `fetch` và kiểm hai chiều:
 * request gửi đi đúng hình dạng mà API yêu cầu (schema công cụ, cách ghép lượt
 * trợ lý + kết quả công cụ), và phản hồi của API được đọc đúng thành `ToolCall`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { converseAnthropic } from '../src/modules/ai/providers/anthropic-converse.js';
import { converseOpenaiCompat } from '../src/modules/ai/providers/openai-converse.js';
import { converseGemini } from '../src/modules/ai/providers/gemini-converse.js';
import { renderJsonProtocolPrompt } from '../src/modules/ai/agent/json-protocol.js';
import type { ChatMessage, ToolSpec } from '../src/modules/ai/providers/converse.js';

const TOOLS: ToolSpec[] = [
  {
    name: 'search_products',
    description: 'tra bảng giá',
    parameters: { type: 'object', properties: { query: { type: 'string' }, topK: { type: 'integer' } }, required: ['query'] },
  },
];

const HISTORY: ChatMessage[] = [
  { role: 'user', text: 'Khách: máy ghi âm giá sao em' },
  { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'search_products', args: { query: 'máy ghi âm' } }] },
  { role: 'tool', toolCallId: 'c1', name: 'search_products', text: 'Máy ghi âm Remin X1 — 2.990.000đ' },
];

type Captured = { url: string; body: Record<string, unknown> };

function stubFetch(reply: unknown): Captured {
  const captured: Captured = { url: '', body: {} };
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    captured.url = String(url);
    captured.body = JSON.parse(init.body) as Record<string, unknown>;
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  return captured;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('converseAnthropic', () => {
  it('khai báo input_schema và gộp kết quả công cụ vào một lượt user', async () => {
    const captured = stubFetch({
      content: [
        { type: 'text', text: 'Dạ ' },
        { type: 'tool_use', id: 'tu_1', name: 'search_products', input: { query: 'đèn trụ cổng' } },
      ],
      stop_reason: 'tool_use',
    });

    const result = await converseAnthropic('https://api.anthropic.test', 'k', 'claude-x', 'system', HISTORY, TOOLS, 600);

    expect(captured.url).toBe('https://api.anthropic.test/v1/messages');
    const tools = captured.body.tools as Array<{ name: string; input_schema: unknown }>;
    expect(tools[0].name).toBe('search_products');
    expect(tools[0].input_schema).toMatchObject({ type: 'object', required: ['query'] });

    const messages = captured.body.messages as Array<{ role: string; content: unknown }>;
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[2].content).toEqual([
      { type: 'tool_result', tool_use_id: 'c1', content: 'Máy ghi âm Remin X1 — 2.990.000đ' },
    ]);

    expect(result.text).toBe('Dạ');
    expect(result.toolCalls).toEqual([{ id: 'tu_1', name: 'search_products', args: { query: 'đèn trụ cổng' } }]);
  });
});

describe('lượt nhắc cuối (hết lượt tra cứu)', () => {
  const withNudge: ChatMessage[] = [...HISTORY, { role: 'user', text: 'Đã hết lượt tra cứu. Trả lời ngay.' }];

  it('Anthropic không nhận hai lượt user liền nhau', async () => {
    const captured = stubFetch({ content: [{ type: 'text', text: 'Dạ 2.990.000đ' }] });
    await converseAnthropic('https://api.anthropic.test', 'k', 'claude-x', 'system', withNudge, TOOLS);
    const messages = captured.body.messages as Array<{ role: string; content: unknown }>;
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    const lastBlocks = messages[2].content as Array<{ type: string }>;
    expect(lastBlocks.map((b) => b.type)).toEqual(['tool_result', 'text']);
  });

  it('Gemini cũng vậy: lời nhắc nối vào lượt chứa functionResponse', async () => {
    const captured = stubFetch({ candidates: [{ content: { parts: [{ text: 'Dạ 2.990.000đ' }] }, finishReason: 'STOP' }] });
    await converseGemini('https://gemini.test', 'k', 'gemini-2.5-flash', 'system', withNudge, TOOLS);
    const contents = captured.body.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(contents[2].parts).toHaveLength(2);
    expect(contents[2].parts[0]).toMatchObject({ functionResponse: { name: 'search_products' } });
    expect(contents[2].parts[1]).toMatchObject({ text: 'Đã hết lượt tra cứu. Trả lời ngay.' });
  });
});

describe('converseOpenaiCompat', () => {
  it('gửi tools theo schema function và đọc tool_calls', async () => {
    const captured = stubFetch({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: null,
            tool_calls: [{ id: 'call_9', function: { name: 'search_products', arguments: '{"query":"trụ cổng"}' } }],
          },
        },
      ],
    });

    const result = await converseOpenaiCompat('https://gw.test/v1/chat/completions', 'k', 'm', 'system', HISTORY, TOOLS, 600);

    const tools = captured.body.tools as Array<{ type: string; function: { name: string; parameters: unknown } }>;
    expect(tools[0].type).toBe('function');
    expect(tools[0].function.name).toBe('search_products');
    expect(tools[0].function.parameters).toMatchObject({ type: 'object' });

    const messages = captured.body.messages as Array<Record<string, unknown>>;
    expect(messages[0]).toMatchObject({ role: 'system' });
    expect(messages[2]).toMatchObject({ role: 'assistant', content: null });
    expect((messages[2].tool_calls as Array<{ function: { arguments: string } }>)[0].function.arguments).toBe('{"query":"máy ghi âm"}');
    expect(messages[3]).toMatchObject({ role: 'tool', tool_call_id: 'c1' });

    expect(result.toolCalls).toEqual([{ id: 'call_9', name: 'search_products', args: { query: 'trụ cổng' } }]);
  });

  it('content rỗng không kèm tool_calls thì ném lỗi kèm số liệu', async () => {
    stubFetch({ model: 'm', choices: [{ finish_reason: 'length', message: { content: '' } }], usage: { completion_tokens: 1200, completion_tokens_details: { reasoning_tokens: 1200 } } });

    await expect(converseOpenaiCompat('https://gw.test/v1/chat/completions', 'k', 'm', 'system', HISTORY, TOOLS)).rejects.toThrow(
      /finish=length.*reasoning=1200/,
    );
  });
});

describe('converseGemini', () => {
  it('khai báo functionDeclarations với type viết hoa và đọc functionCall', async () => {
    const captured = stubFetch({
      candidates: [
        {
          content: { parts: [{ functionCall: { name: 'search_products', args: { query: 'cà phê' } } }] },
          finishReason: 'STOP',
        },
      ],
    });

    const result = await converseGemini('https://gemini.test', 'k', 'gemini-2.5-flash', 'system', HISTORY, TOOLS, 600);

    const tools = captured.body.tools as Array<{ functionDeclarations: Array<{ name: string; parameters: { type: string } }> }>;
    expect(tools[0].functionDeclarations[0].name).toBe('search_products');
    expect(tools[0].functionDeclarations[0].parameters.type).toBe('OBJECT');

    const contents = captured.body.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(contents[2].parts[0]).toMatchObject({ functionResponse: { name: 'search_products' } });

    expect(result.toolCalls).toEqual([{ id: 'g0', name: 'search_products', args: { query: 'cà phê' } }]);
  });
});

describe('renderJsonProtocolPrompt (Claude CLI)', () => {
  it('dựng hội thoại + nhật ký tra cứu và chỉ thị trả lời khi không còn công cụ', () => {
    const prompt = renderJsonProtocolPrompt(HISTORY, []);
    expect(prompt).toContain('<hoi_thoai>\nKhách: máy ghi âm giá sao em\n</hoi_thoai>');
    expect(prompt).toContain('#1 {"tool":"search_products","args":{"query":"máy ghi âm"}}');
    expect(prompt).toContain('Máy ghi âm Remin X1 — 2.990.000đ');
    expect(prompt).toContain('Trả về final ngay');
  });
});

describe('lượt buộc trả lời: giữ khai báo công cụ, chỉ khoá quyền gọi', () => {
  const noneReply = { content: [{ type: 'text', text: 'Dạ 2.990.000đ ạ' }], stop_reason: 'end_turn' };

  it('Anthropic gửi tool_choice none cùng tools, vì lịch sử đã có khối tool_use/tool_result', async () => {
    const captured = stubFetch(noneReply);
    await converseAnthropic('http://stub', 'k', 'm', 'sys', HISTORY, TOOLS, 'none', 600);
    expect(captured.body.tools).toHaveLength(1);
    expect(captured.body.tool_choice).toEqual({ type: 'none' });
  });

  it('OpenAI-compat gửi tool_choice none cùng tools', async () => {
    const captured = stubFetch({ choices: [{ message: { content: 'Dạ 2.990.000đ ạ' } }] });
    await converseOpenaiCompat('http://stub', 'k', 'm', 'sys', HISTORY, TOOLS, 'none', 600, {}, {});
    expect(captured.body.tools).toHaveLength(1);
    expect(captured.body.tool_choice).toBe('none');
  });

  it('Gemini gửi functionCallingConfig NONE cùng functionDeclarations', async () => {
    const captured = stubFetch({ candidates: [{ content: { parts: [{ text: 'Dạ 2.990.000đ ạ' }] } }] });
    await converseGemini('http://stub', 'k', 'm', 'sys', HISTORY, TOOLS, 'none', 600);
    expect(captured.body.tools).toHaveLength(1);
    expect(captured.body.toolConfig).toEqual({ functionCallingConfig: { mode: 'NONE' } });
  });

  it('lượt thường không gửi khoá quyền gọi', async () => {
    const captured = stubFetch(noneReply);
    await converseAnthropic('http://stub', 'k', 'm', 'sys', HISTORY, TOOLS, 'auto', 600);
    expect(captured.body.tool_choice).toBeUndefined();
  });
});
