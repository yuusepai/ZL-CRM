/**
 * openai-converse.ts — hội thoại + function calling native của API OpenAI-compat.
 *
 * Dùng cho openai / qwen / kimi / openrouter. Công cụ gửi theo `tools` +
 * `tool_choice: 'auto'`, model trả `tool_calls` với tham số là chuỗi JSON.
 *
 * Model reasoning của OpenRouter vẫn có thể tiêu hết ngân sách token vào phần
 * suy nghĩ rồi trả `content` rỗng: khi đó, và chỉ khi đó, gọi lại một lần với
 * `reasoning.enabled = false` và ngân sách lớn hơn — y như `generateText`.
 */
import { readToolArgs, type ChatMessage, type ConverseResult, type ToolChoice, type ToolSpec } from './converse.js';

type OpenAiMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> }
  | { role: 'tool'; tool_call_id: string; content: string };

export async function converseOpenaiCompat(
  url: string,
  apiKey: string,
  model: string,
  system: string,
  messages: ChatMessage[],
  tools: ToolSpec[],
  toolChoice: ToolChoice = 'auto',
  maxTokens = 600,
  extraHeaders: Record<string, string> = {},
  extraBody: Record<string, unknown> = {},
  temperature?: number,
): Promise<ConverseResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90_000);
  try {
    const payload: OpenAiMessage[] = [];
    if (system.trim()) payload.push({ role: 'system', content: system });
    for (const message of messages) {
      if (message.role === 'user') payload.push({ role: 'user', content: message.text });
      else if (message.role === 'tool') payload.push({ role: 'tool', tool_call_id: message.toolCallId, content: message.text });
      else if (message.toolCalls.length > 0) {
        payload.push({
          role: 'assistant',
          content: message.text.trim() ? message.text : null,
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: 'function' as const,
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        });
      } else if (message.text.trim()) {
        payload.push({ role: 'assistant', content: message.text });
      }
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
        ...extraHeaders,
      },
      body: JSON.stringify({
        model,
        messages: payload,
        max_tokens: maxTokens,
        ...(temperature === undefined ? {} : { temperature }),
        ...(tools.length > 0
          ? {
              tools: tools.map((tool) => ({
                type: 'function',
                function: { name: tool.name, description: tool.description, parameters: tool.parameters },
              })),
              tool_choice: toolChoice,
            }
          : {}),
        ...extraBody,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`OpenAI-compat request failed with status ${response.status}${body ? `: ${body.slice(0, 300)}` : ''}`);
    }

    const data = (await response.json()) as {
      model?: string;
      choices?: Array<{
        finish_reason?: string;
        message?: {
          content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }>;
      usage?: { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
    };
    const choice = data.choices?.[0];
    const text = choice?.message?.content?.trim() ?? '';
    const toolCalls = (choice?.message?.tool_calls ?? [])
      .filter((call) => typeof call.function?.name === 'string' && call.function.name)
      .map((call, index) => ({
        id: call.id || `call_${index}`,
        name: String(call.function?.name),
        args: readToolArgs(call.function?.arguments),
      }));

    if (text || toolCalls.length > 0) return { text, toolCalls };

    /* Rỗng cả hai: báo kèm số liệu để biết tăng max_tokens hay đổi model. */
    const reasoningTokens = data.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
    const detail = [
      data.model ? `model=${data.model}` : '',
      choice?.finish_reason ? `finish=${choice.finish_reason}` : '',
      `max_tokens=${maxTokens}`,
      data.usage?.completion_tokens !== undefined ? `completion=${data.usage.completion_tokens}` : '',
      reasoningTokens ? `reasoning=${reasoningTokens}` : '',
      choice?.message?.reasoning ? 'có reasoning nhưng bị ẩn' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    throw new Error(`OpenAI-compat returned empty content (${detail})`);
  } finally {
    clearTimeout(timeout);
  }
}
