/**
 * anthropic-converse.ts — hội thoại + function calling native của Anthropic.
 *
 * Khác `generateWithAnthropic` (một lượt, không công cụ), hàm ở đây gửi cả
 * `tools` theo đúng schema Anthropic và đọc các block `tool_use` trả về, nên
 * model không phải nhớ một hợp đồng JSON tự phát minh.
 */
import { groupToolResults, readToolArgs, type ChatMessage, type ConverseResult, type ToolChoice, type ToolSpec } from './converse.js';

type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

export async function converseAnthropic(
  baseUrl: string,
  apiKey: string,
  model: string,
  system: string,
  messages: ChatMessage[],
  tools: ToolSpec[],
  toolChoice: ToolChoice = 'auto',
  maxTokens = 600,
  temperature?: number,
): Promise<ConverseResult> {
  const url = `${baseUrl}/v1/messages`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90_000);
  try {
    const mapped = groupToolResults(messages).map((message) => {
      if (message.kind === 'user') return { role: 'user' as const, content: message.text };
      if (message.kind === 'assistant') {
        const blocks: AnthropicBlock[] = [];
        if (message.text.trim()) blocks.push({ type: 'text', text: message.text });
        for (const call of message.toolCalls) blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
        /* Lượt trợ lý rỗng (vừa không nói gì vừa không gọi công cụ) không hợp lệ. */
        if (blocks.length === 0) blocks.push({ type: 'text', text: '...' });
        return { role: 'assistant' as const, content: blocks };
      }
      return {
        role: 'user' as const,
        content: message.results.map<AnthropicBlock>((result) => ({
          type: 'tool_result',
          tool_use_id: result.toolCallId,
          content: result.text,
        })),
      };
    });

    /* Lượt nhắc "hết lượt tra" được thêm như một message user nữa, mà lịch sử
     * vừa kết thúc bằng kết quả công cụ (cũng là user) → phải gộp, vì Anthropic
     * chỉ nhận các lượt xen kẽ user/assistant. */
    const grouped: Array<{ role: 'user' | 'assistant'; content: AnthropicBlock[] | string }> = [];
    for (const message of mapped) {
      const last = grouped[grouped.length - 1];
      if (last && last.role === message.role) {
        const lastBlocks = typeof last.content === 'string' ? [{ type: 'text' as const, text: last.content }] : last.content;
        const nextBlocks = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content;
        last.content = [...lastBlocks, ...nextBlocks] as AnthropicBlock[];
        continue;
      }
      grouped.push(message);
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        authorization: `Bearer ${apiKey}`,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        ...(temperature === undefined ? {} : { temperature }),
        ...(system.trim() ? { system } : {}),
        messages: grouped,
        ...(tools.length > 0
          ? {
              tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })),
              ...(toolChoice === 'none' ? { tool_choice: { type: 'none' } } : {}),
            }
          : {}),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Anthropic request failed (${response.status}): ${body.slice(0, 300)}`);
    }

    const data = (await response.json()) as { content?: AnthropicBlock[]; stop_reason?: string };
    const blocks = data.content ?? [];
    const text = blocks
      .filter((block): block is Extract<AnthropicBlock, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('')
      .trim();
    const toolCalls = blocks
      .filter((block): block is Extract<AnthropicBlock, { type: 'tool_use' }> => block.type === 'tool_use')
      .map((block) => ({ id: block.id, name: block.name, args: readToolArgs(block.input) }));

    if (!text && toolCalls.length === 0) {
      throw new Error(`Anthropic returned no text and no tool calls (stop_reason=${data.stop_reason ?? 'unknown'})`);
    }
    return { text, toolCalls };
  } finally {
    clearTimeout(timeout);
  }
}
