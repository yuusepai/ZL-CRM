/**
 * json-protocol.ts — giao thức JSON cho provider không nhận schema công cụ.
 *
 * Chỉ Claude Code CLI ở đây: `claude -p` chạy tool của chính nó, không cho đăng
 * ký công cụ tuỳ ý, nên muốn giữ công cụ trong tiến trình (để còn kiểm số tiền
 * và giới hạn số lượt) thì phải mô tả công cụ bằng prompt và bắt model trả JSON.
 *
 * Ba provider HTTP đi đường native (`providers/*-converse.ts`) và không dùng file này.
 */
import type { ChatMessage, ToolChoice, ToolSpec } from '../providers/converse.js';

export type JsonTurn =
  | { kind: 'tool'; tool: string; args: Record<string, unknown> }
  | { kind: 'final'; reply: string; rationale: string; productsUsed: string[] };

/** Bóc ` Thinking…</think>`, hàng rào code, rồi lấy khối JSON ngoài cùng. */
export function parseAgentTurn(raw: string): JsonTurn | null {
  const withoutThinking = raw.replace(/<think[\s\S]*?<\/think>/gi, '').trim();
  const fenced = withoutThinking.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(fenced.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  if (obj.final === true || typeof obj.reply === 'string') {
    const reply = typeof obj.reply === 'string' ? obj.reply.trim() : '';
    if (!reply) return null;
    const productsUsed = Array.isArray(obj.productsUsed)
      ? obj.productsUsed.filter((name): name is string => typeof name === 'string').map((name) => name.trim()).filter(Boolean)
      : [];
    return {
      kind: 'final',
      reply,
      rationale: typeof obj.rationale === 'string' ? obj.rationale.trim() : '',
      productsUsed,
    };
  }

  if (typeof obj.tool === 'string' && obj.tool.trim()) {
    const args = obj.args && typeof obj.args === 'object' && !Array.isArray(obj.args) ? (obj.args as Record<string, unknown>) : {};
    return { kind: 'tool', tool: obj.tool.trim(), args };
  }

  return null;
}

const ENTRY_CHARS = 1200;
const TRANSCRIPT_CHARS = 6000;

function clipEntry(text: string): string {
  return text.length > ENTRY_CHARS ? `${text.slice(0, ENTRY_CHARS)}…` : text;
}

/** Bỏ dần kết quả cũ nhất để tổng transcript không phình theo số lượt. */
function trimEntries(entries: string[]): void {
  let total = entries.reduce((sum, entry) => sum + entry.length + 2, 0);
  let dropped = 0;
  while (total > TRANSCRIPT_CHARS && entries.length > 1) {
    const removed = entries.shift() ?? '';
    total -= removed.length + 2;
    dropped += 1;
  }
  if (dropped > 0) entries.unshift(`(đã lược ${dropped} kết quả cũ)`);
}

/**
 * Dựng prompt một lượt từ lịch sử hội thoại: phần hội thoại gốc + nhật ký tra
 * cứu, kèm chỉ thị cuối về việc còn được tra hay phải trả lời.
 */
export function renderJsonProtocolPrompt(messages: ChatMessage[], tools: ToolSpec[], toolChoice: ToolChoice = 'auto'): string {
  const conversation = messages[0]?.role === 'user' ? messages[0].text : '';
  const entries: string[] = [];
  /* Lượt trợ lý mang danh sách lời gọi; các lượt `tool` ngay sau nó là kết quả
   * của đúng những lời gọi đó, theo thứ tự. */
  let headers: string[] = [];
  let round = 0;

  for (const message of messages.slice(1)) {
    if (message.role === 'assistant') {
      headers = message.toolCalls.map((call) => `#${(round += 1)} ${JSON.stringify({ tool: call.name, args: call.args })}`);
      continue;
    }
    if (message.role !== 'tool') continue;
    const header = headers.shift() ?? `#${round} ${message.name}`;
    entries.push(`${header}\n${clipEntry(message.text)}`);
  }
  trimEntries(entries);

  const blocks = ['<hoi_thoai>', conversation, '</hoi_thoai>'];
  if (entries.length > 0) blocks.push('', '<ket_qua_tra_cuu>', entries.join('\n\n'), '</ket_qua_tra_cuu>');
  blocks.push('');
  if (tools.length === 0 || toolChoice === 'none') {
    blocks.push('Không được gọi công cụ ở lượt này. Trả về final ngay.');
  } else {
    blocks.push('Trả về một khối JSON: gọi công cụ nếu cần tra thêm, hoặc final nếu đã đủ dữ kiện trả lời.');
  }
  return blocks.join('\n');
}

