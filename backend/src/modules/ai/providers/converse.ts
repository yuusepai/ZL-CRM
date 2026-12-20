/**
 * converse.ts — kiểu dùng chung cho hội thoại có gọi công cụ (function calling).
 *
 * Ba provider HTTP (Anthropic, OpenAI-compat, Gemini) khai báo công cụ bằng
 * schema riêng của họ nên mỗi bên có hàm `converse*` riêng; file này chỉ định
 * nghĩa dạng trung gian mà vòng lặp agent dùng, để vòng lặp không biết provider.
 *
 * Claude Code CLI không nhận schema công cụ tuỳ ý (xem `claude-cli.ts`), nên
 * provider đó nói cùng giao diện qua bộ chuyển JSON-protocol.
 */

/** Khai báo công cụ, dạng JSON Schema con của object. */
export type ToolSpec = {
  name: string;
  description: string;
  /** JSON Schema cho tham số: { type: 'object', properties, required }. */
  parameters: Record<string, unknown>;
};

/** Một lời gọi công cụ do model phát ra. */
export type ToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
};

export type ChatMessage =
  | { role: 'user'; text: string }
  /** Câu của model, kèm các công cụ nó xin gọi trong cùng lượt (có thể rỗng). */
  | { role: 'assistant'; text: string; toolCalls: ToolCall[] }
  /** Kết quả trả cho model, phải khớp `toolCallId` của lời gọi tương ứng. */
  | { role: 'tool'; toolCallId: string; name: string; text: string };

export type ConverseResult = {
  /** Chữ model viết trong lượt này; rỗng khi nó chỉ xin gọi công cụ. */
  text: string;
  /** Rỗng nghĩa là model đã trả lời xong. */
  toolCalls: ToolCall[];
};

/**
 * Quyền gọi công cụ của lượt này.
 *
 * `'none'` vẫn phải gửi kèm khai báo công cụ: lịch sử đã có khối tool_use /
 * tool_result (Anthropic) hoặc functionCall / functionResponse (Gemini), và cả
 * hai API đều từ chối request mang khối công cụ mà không khai báo công cụ.
 * Vì vậy lượt buộc trả lời khoá quyền gọi, không bỏ khai báo.
 */
export type ToolChoice = 'auto' | 'none';

/** Hội thoại một lượt: đưa lịch sử + công cụ, nhận chữ và/hoặc lời gọi công cụ. */
export type ConverseFn = (messages: ChatMessage[], tools: ToolSpec[], toolChoice?: ToolChoice) => Promise<ConverseResult>;

/** Tham số model trả về có thể là chuỗi JSON hoặc object đã parse. */
export function readToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

/** Lượt đã gộp: các kết quả công cụ liền nhau nằm chung một nhóm. */
export type GroupedMessage =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; toolCalls: ToolCall[] }
  | { kind: 'toolGroup'; results: Array<{ toolCallId: string; name: string; text: string }> };

/**
 * Gộp các lượt liên tiếp thành một mảng nội dung của Anthropic/Gemini: hai công
 * cụ gọi trong cùng một lượt phải nằm chung một message của người dùng, không
 * được tách thành hai lượt.
 */
export function groupToolResults(messages: ChatMessage[]): GroupedMessage[] {
  const grouped: GroupedMessage[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      const last = grouped[grouped.length - 1];
      if (last?.kind === 'toolGroup') {
        last.results.push({ toolCallId: message.toolCallId, name: message.name, text: message.text });
      } else {
        grouped.push({ kind: 'toolGroup', results: [{ toolCallId: message.toolCallId, name: message.name, text: message.text }] });
      }
      continue;
    }
    if (message.role === 'assistant') {
      grouped.push({ kind: 'assistant', text: message.text, toolCalls: message.toolCalls });
      continue;
    }
    grouped.push({ kind: 'user', text: message.text });
  }
  return grouped;
}
