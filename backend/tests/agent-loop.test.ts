/**
 * agent-loop.test.ts — khoá hành vi của vòng lặp agent gợi ý.
 *
 * Model được giả lập bằng một hàm trả lời theo kịch bản, nên test chạy tất định
 * và không cần provider hay DB thật. Vòng lặp chỉ nói chuyện qua `converse`
 * nên test không phân biệt provider native hay giao thức JSON.
 */
import { describe, expect, it } from 'vitest';
import { runAgent, MAX_TOOL_ROUNDS } from '../src/modules/ai/agent/loop.js';
import { parseAgentTurn } from '../src/modules/ai/agent/json-protocol.js';
import type { ChatMessage, ConverseResult, ToolChoice, ToolSpec } from '../src/modules/ai/providers/converse.js';
import type { AgentTool, ToolOutcome } from '../src/modules/ai/agent/tools.js';

function makeTools(calls: string[]): AgentTool[] {
  return [
    {
      name: 'search_products',
      description: 'tra bảng giá',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run: async (args): Promise<ToolOutcome> => {
        calls.push(String(args.query));
        return {
          text: 'Máy ghi âm Remin X1 — 2.990.000đ',
          hits: 1,
          products: [{ id: 'p1', name: 'Máy ghi âm Remin X1', price: 2990000, priceNote: null, description: null, category: null } as never],
        };
      },
    },
    {
      name: 'search_playbook',
      description: 'tra kịch bản',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run: async () => ({ text: 'Xử lý chê giá', hits: 1, playbook: [{ title: 'Xử lý chê giá', category: null, content: 'nhấn bảo hành' }] }),
    },
  ];
}

/** Model giả: trả lần lượt các lượt trong kịch bản, ghi lại mọi lần được gọi. */
function scriptedConverse(script: ConverseResult[]) {
  const turns: Array<{ messages: ChatMessage[]; tools: ToolSpec[]; toolChoice?: ToolChoice }> = [];
  const converse = async (messages: ChatMessage[], tools: ToolSpec[], toolChoice?: ToolChoice): Promise<ConverseResult> => {
    turns.push({ messages, tools, toolChoice });
    return script[Math.min(turns.length - 1, script.length - 1)] ?? { text: '', toolCalls: [] };
  };
  return { converse, turns };
}

const SYSTEM = 'system';

describe('parseAgentTurn (giao thức JSON cho Claude CLI)', () => {
  it('đọc lệnh gọi công cụ và bỏ khối suy nghĩ', () => {
    const raw = ' thinkingcần tra giá</think>\n{"tool": "search_products", "args": {"query": "trụ cổng"}}';
    expect(parseAgentTurn(raw)).toEqual({ kind: 'tool', tool: 'search_products', args: { query: 'trụ cổng' } });
  });

  it('đọc khối final có hàng rào code', () => {
    const raw = '```json\n{"final": true, "reply": "Dạ 2.990.000đ ạ", "productsUsed": ["Máy ghi âm Remin X1"]}\n```';
    const turn = parseAgentTurn(raw);
    expect(turn).toMatchObject({ kind: 'final', reply: 'Dạ 2.990.000đ ạ', productsUsed: ['Máy ghi âm Remin X1'] });
  });

  it('trả null khi output không phải JSON', () => {
    expect(parseAgentTurn('Dạ em chào anh')).toBeNull();
  });
});

describe('runAgent', () => {
  it('model tra một lần rồi trả lời: trace ghi đúng công cụ, sản phẩm được giữ để kiểm tiền', async () => {
    const calls: string[] = [];
    const { converse } = scriptedConverse([
      { text: '', toolCalls: [{ id: 'c1', name: 'search_products', args: { query: 'máy ghi âm' } }] },
      { text: 'Dạ máy ghi âm Remin X1 giá 2.990.000đ ạ', toolCalls: [] },
    ]);

    const result = await runAgent({ conversation: 'Khách: máy ghi âm giá sao em', system: SYSTEM, tools: makeTools(calls), converse });

    expect(calls).toEqual(['máy ghi âm']);
    expect(result.reply).toBe('Dạ máy ghi âm Remin X1 giá 2.990.000đ ạ');
    expect(result.parsed).toBe(true);
    expect(result.rounds).toBe(2);
    expect(result.products.map((p) => p.name)).toEqual(['Máy ghi âm Remin X1']);
    expect(result.productsUsed).toEqual(['Máy ghi âm Remin X1']);
    expect(result.trace).toHaveLength(1);
    expect(result.trace[0]).toMatchObject({ tool: 'search_products', hits: 1 });
  });

  it('kết quả công cụ gửi lại đúng tool_call_id của lời gọi', async () => {
    const { converse, turns } = scriptedConverse([
      { text: '', toolCalls: [{ id: 'call_abc', name: 'search_products', args: { query: 'x' } }] },
      { text: 'Dạ 2.990.000đ', toolCalls: [] },
    ]);

    await runAgent({ conversation: 'Khách: giá sao', system: SYSTEM, tools: makeTools([]), converse });

    const lastMessages = turns[1].messages;
    const toolMessage = lastMessages.find((message) => message.role === 'tool');
    expect(toolMessage).toMatchObject({ role: 'tool', toolCallId: 'call_abc', name: 'search_products' });
  });

  it('hai công cụ trong một lượt: chạy cả hai, mỗi kết quả một id', async () => {
    const calls: string[] = [];
    const { converse, turns } = scriptedConverse([
      {
        text: '',
        toolCalls: [
          { id: 'a', name: 'search_products', args: { query: 'máy ghi âm' } },
          { id: 'b', name: 'search_playbook', args: { query: 'chê đắt' } },
        ],
      },
      { text: 'Dạ 2.990.000đ ạ', toolCalls: [] },
    ]);

    const result = await runAgent({ conversation: 'Khách: giá sao', system: SYSTEM, tools: makeTools(calls), converse });

    expect(result.trace.map((entry) => entry.tool)).toEqual(['search_products', 'search_playbook']);
    expect(result.playbook.map((entry) => entry.title)).toEqual(['Xử lý chê giá']);
    const ids = turns[1].messages.filter((message) => message.role === 'tool').map((message) => (message.role === 'tool' ? message.toolCallId : ''));
    expect(ids).toEqual(['a', 'b']);
  });

  it('gọi lại y nguyên một truy vấn thì lấy kết quả cũ, không tra lại', async () => {
    const calls: string[] = [];
    const { converse } = scriptedConverse([
      { text: '', toolCalls: [{ id: 'c1', name: 'search_products', args: { query: 'máy ghi âm' } }] },
      { text: '', toolCalls: [{ id: 'c2', name: 'search_products', args: { query: 'máy ghi âm' } }] },
      { text: 'Dạ 2.990.000đ', toolCalls: [] },
    ]);

    const result = await runAgent({ conversation: 'Khách: giá sao', system: SYSTEM, tools: makeTools(calls), converse });

    expect(calls).toEqual(['máy ghi âm']);
    expect(result.trace.map((t) => t.repeated)).toEqual([undefined, true]);
  });

  it('tên công cụ sai thì báo lỗi cho model và vẫn đi tiếp được tới final', async () => {
    const { converse, turns } = scriptedConverse([
      { text: '', toolCalls: [{ id: 'c1', name: 'search_web', args: { query: 'abc' } }] },
      { text: 'Dạ em chào anh', toolCalls: [] },
    ]);

    const result = await runAgent({ conversation: 'Khách: chào em', system: SYSTEM, tools: makeTools([]), converse });

    expect(result.trace[0]).toMatchObject({ tool: 'search_web', error: 'unknown-tool' });
    const toolMessage = turns[1].messages.find((message) => message.role === 'tool');
    expect(toolMessage?.role === 'tool' ? toolMessage.text : '').toContain('Công cụ hợp lệ: search_products, search_playbook');
    expect(result.reply).toBe('Dạ em chào anh');
  });

  it('công cụ ném lỗi thì ghi vào trace và nhắc model thử từ khoá khác', async () => {
    const tools: AgentTool[] = [{
      name: 'search_products',
      description: 'tra',
      parameters: { type: 'object', properties: {} },
      run: async () => { throw new Error('db down'); },
    }];
    const { converse, turns } = scriptedConverse([
      { text: '', toolCalls: [{ id: 'c1', name: 'search_products', args: { query: 'x' } }] },
      { text: 'Dạ để em kiểm tra lại ạ', toolCalls: [] },
    ]);

    const result = await runAgent({ conversation: 'Khách: giá sao', system: SYSTEM, tools, converse });

    expect(result.trace[0].error).toContain('db down');
    const toolMessage = turns[1].messages.find((message) => message.role === 'tool');
    expect(toolMessage?.role === 'tool' ? toolMessage.text : '').toContain('Thử lại với từ khoá khác');
    expect(result.reply).toBe('Dạ để em kiểm tra lại ạ');
  });

  it('model đòi tra mãi: dừng ở maxRounds, lượt cuối bị buộc trả lời và khoá quyền gọi công cụ', async () => {
    const calls: string[] = [];
    let modelCalls = 0;
    const turns: Array<{ messages: ChatMessage[]; tools: ToolSpec[]; toolChoice?: ToolChoice }> = [];
    const alwaysTool = async (messages: ChatMessage[], tools: ToolSpec[], toolChoice?: ToolChoice): Promise<ConverseResult> => {
      turns.push({ messages, tools, toolChoice });
      modelCalls += 1;
      return { text: '', toolCalls: [{ id: `c${modelCalls}`, name: 'search_products', args: { query: `q${modelCalls}` } }] };
    };

    const result = await runAgent({ conversation: 'Khách: giá sao', system: SYSTEM, tools: makeTools(calls), converse: alwaysTool });

    expect(modelCalls).toBe(MAX_TOOL_ROUNDS + 1);
    /* Lượt buộc trả lời vẫn mang khai báo công cụ (lịch sử đã có khối công cụ nên
     * bỏ đi sẽ bị API từ chối); quyền gọi bị khoá bằng toolChoice=none. */
    expect(turns.at(-1)?.tools.map((spec) => spec.name)).toEqual(['search_products', 'search_playbook']);
    expect(turns.at(-1)?.toolChoice).toBe('none');
    expect(turns.at(-1)?.messages.at(-1)).toMatchObject({ role: 'user' });
    expect(result.trace.length).toBe(MAX_TOOL_ROUNDS);
    expect(result.reply).toBe('');
    expect(result.parsed).toBe(false);
  });

  it('không bật công cụ nào thì chỉ gọi model một lượt, không gửi schema', async () => {
    const { converse, turns } = scriptedConverse([{ text: 'Dạ em chào anh', toolCalls: [] }]);

    const result = await runAgent({ conversation: 'Khách: chào em', system: SYSTEM, tools: [], converse });

    expect(turns).toHaveLength(1);
    expect(turns[0].tools).toEqual([]);
    expect(result.reply).toBe('Dạ em chào anh');
    expect(result.rounds).toBe(1);
  });

  it('model trả chữ thẳng (không gọi công cụ) thì dùng nguyên văn', async () => {
    const { converse } = scriptedConverse([{ text: '  Dạ em nghe ạ  ', toolCalls: [] }]);

    const result = await runAgent({ conversation: 'Khách: alo', system: SYSTEM, tools: makeTools([]), converse });

    expect(result.reply).toBe('Dạ em nghe ạ');
    expect(result.parsed).toBe(true);
  });

  it('model trả rỗng và không gọi công cụ thì báo chưa có câu trả lời', async () => {
    const { converse } = scriptedConverse([{ text: '   ', toolCalls: [] }]);

    const result = await runAgent({ conversation: 'Khách: alo', system: SYSTEM, tools: makeTools([]), converse });

    expect(result.reply).toBe('');
    expect(result.parsed).toBe(false);
  });
});

describe('lượt buộc trả lời vẫn gửi khai báo công cụ', () => {
  it('mọi lượt đều mang specs; lượt cuối khoá quyền gọi bằng toolChoice=none', async () => {
    const calls: string[] = [];
    /* Model tiêu hết lượt tra: mỗi lượt xin gọi một công cụ khác tham số. */
    const script: ConverseResult[] = Array.from({ length: MAX_TOOL_ROUNDS }, (_, i) => ({
      text: '',
      toolCalls: [{ id: `c${i}`, name: 'search_products', args: { query: `truy vấn ${i}` } }],
    }));
    script.push({ text: 'Dạ em xin trả lời ạ', toolCalls: [] });
    const { converse, turns } = scriptedConverse(script);

    const result = await runAgent({ conversation: 'Khách: hỏi nhiều', system: SYSTEM, tools: makeTools(calls), converse });

    expect(result.parsed).toBe(true);
    expect(turns).toHaveLength(MAX_TOOL_ROUNDS + 1);
    /* Bỏ khai báo công cụ ở lượt cuối sẽ bị Anthropic/Gemini trả 400 vì lịch sử
     * đã có khối công cụ — nên specs phải còn, chỉ quyền gọi bị khoá. */
    for (const turn of turns) expect(turn.tools.map((spec) => spec.name)).toEqual(['search_products', 'search_playbook']);
    expect(turns.slice(0, MAX_TOOL_ROUNDS).map((turn) => turn.toolChoice)).toEqual(Array(MAX_TOOL_ROUNDS).fill('auto'));
    expect(turns[MAX_TOOL_ROUNDS].toolChoice).toBe('none');
  });
});
