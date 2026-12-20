/**
 * gemini-converse.ts — hội thoại + function calling native của Gemini.
 *
 * Gemini khai báo công cụ qua `tools[0].functionDeclarations` và trả lời bằng
 * part `functionCall`; kết quả phải gửi lại bằng part `functionResponse` với
 * `response` là object. Schema tham số dùng tập con OpenAPI với `type` VIẾT HOA.
 */
import type { ChatMessage, ConverseResult, ToolChoice, ToolSpec } from './converse.js';

/** Gemini chỉ nhận type viết hoa; bỏ các khoá nó không hiểu. */
function toGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema' || key === 'additionalProperties') continue;
    if (key === 'type' && typeof value === 'string') {
      out.type = value.toUpperCase();
      continue;
    }
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, sub]) => [name, toGeminiSchema(sub as Record<string, unknown>)]),
      );
      continue;
    }
    if (key === 'items' && value && typeof value === 'object') {
      out.items = toGeminiSchema(value as Record<string, unknown>);
      continue;
    }
    out[key] = value;
  }
  return out;
}

type GeminiPart =
  | { text: string }
  | { functionCall: { name: string; args: Record<string, unknown> } }
  | { functionResponse: { name: string; response: { content: string } } };

export async function converseGemini(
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
  const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90_000);
  try {
    const isGemini25 = /^gemini-2\.5/i.test(model);
    const generationConfig: Record<string, unknown> = {
      temperature: temperature ?? 0.4,
      maxOutputTokens: maxTokens,
    };
    /* gemini-2.5 bật thinking mặc định và ăn hết maxOutputTokens trước khi trả lời. */
    if (isGemini25) generationConfig.thinkingConfig = { thinkingBudget: 0 };

    /* Gemini yêu cầu lượt đầu là 'user' và không cho hai lượt cùng vai liền nhau,
     * nên gộp các kết quả công cụ liền nhau vào một lượt. */
    const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];
    for (const message of messages) {
      if (message.role === 'user') {
        /* Gemini bắt các lượt xen kẽ user/model: lượt nhắc "hết lượt tra" đến sau
         * một lượt user chứa functionResponse phải nối vào chính lượt đó. */
        const previous = contents[contents.length - 1];
        if (previous?.role === 'user') previous.parts.push({ text: message.text });
        else contents.push({ role: 'user', parts: [{ text: message.text }] });
        continue;
      }
      if (message.role === 'assistant') {
        const parts: GeminiPart[] = [];
        if (message.text.trim()) parts.push({ text: message.text });
        for (const call of message.toolCalls) parts.push({ functionCall: { name: call.name, args: call.args } });
        if (parts.length > 0) contents.push({ role: 'model', parts });
        continue;
      }
      const part: GeminiPart = { functionResponse: { name: message.name, response: { content: message.text } } };
      const last = contents[contents.length - 1];
      if (last?.role === 'user' && last.parts.every((existing) => 'functionResponse' in existing)) {
        last.parts.push(part);
      } else {
        contents.push({ role: 'user', parts: [part] });
      }
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(system.trim() ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents,
        generationConfig,
        ...(tools.length > 0
          ? {
              tools: [{ functionDeclarations: tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: toGeminiSchema(tool.parameters) })) }],
              ...(toolChoice === 'none' ? { toolConfig: { functionCallingConfig: { mode: 'NONE' } } } : {}),
            }
          : {}),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Gemini request failed (${response.status}): ${body.slice(0, 200)}`);
    }

    const data = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }> };
        finishReason?: string;
      }>;
      usageMetadata?: Record<string, unknown>;
    };
    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const text = parts.map((part) => part.text ?? '').join('').trim();
    const toolCalls = parts
      .filter((part) => typeof part.functionCall?.name === 'string' && part.functionCall.name)
      .map((part, index) => ({
        id: `g${index}`,
        name: String(part.functionCall?.name),
        args: part.functionCall?.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {},
      }));

    if (text || toolCalls.length > 0) return { text, toolCalls };

    const finishReason = candidate?.finishReason || '';
    throw new Error(`Gemini returned empty content (finishReason=${finishReason}, usage=${JSON.stringify(data.usageMetadata ?? {})})`);
  } finally {
    clearTimeout(timeout);
  }
}
