/**
 * loop.ts — vòng lặp agent cho nút "AI gợi ý".
 *
 * Model đọc hội thoại, tự chọn công cụ tra cứu, đọc kết quả rồi hoặc tra tiếp,
 * hoặc trả lời. Không có bước truy vấn nào chạy trước khi model nói gì — đó là
 * điểm khác căn bản so với bản cũ (ghép N tin nhắn cuối thành một truy vấn BM25
 * rồi bơm kết quả vào prompt).
 *
 * Module này không biết provider nào: nó nhận `converse()` — ba provider HTTP
 * gọi công cụ native (schema `tools`), Claude CLI dùng bộ chuyển JSON-protocol.
 * Nhờ vậy vòng lặp kiểm số lượt và giữ danh sách sản phẩm để kiểm tiền như nhau
 * trên mọi provider.
 */
import type { ChatMessage, ConverseFn, ToolCall, ToolSpec } from '../providers/converse.js';
import type { PlaybookSnippet, ProductHit, TemplateSnippet } from '../retrieval.js';
import type { AgentTool, ToolOutcome } from './tools.js';
import { fold } from '../text-search.js';

/** Số lượt tra cứu tối đa. Sau đó còn đúng một lượt buộc trả lời. */
export const MAX_TOOL_ROUNDS = 4;

export type AgentTraceEntry = {
  round: number;
  tool: string;
  args: Record<string, unknown>;
  hits: number;
  ms: number;
  /** Cùng công cụ + cùng tham số với lượt trước → lấy lại kết quả, không tra lại. */
  repeated?: boolean;
  error?: string;
};

export type AgentResult = {
  reply: string;
  productsUsed: string[];
  /** Toàn bộ sản phẩm đã tra được — nguồn duy nhất để kiểm số tiền. */
  products: ProductHit[];
  playbook: PlaybookSnippet[];
  templates: TemplateSnippet[];
  trace: AgentTraceEntry[];
  /** false = model không trả lời được (rỗng, hoặc gọi công cụ ở lượt bị buộc trả lời). */
  parsed: boolean;
  /** Số lượt gọi model. */
  rounds: number;
};

const FORCE_FINAL =
  'Đã hết lượt tra cứu. Viết câu trả lời cuối cùng ngay bây giờ, chỉ dùng dữ kiện đã tra được; không gọi thêm công cụ.';

export async function runAgent(input: {
  conversation: string;
  system: string;
  tools: AgentTool[];
  converse: ConverseFn;
  maxRounds?: number;
}): Promise<AgentResult> {
  const maxRounds = Math.max(1, input.maxRounds ?? MAX_TOOL_ROUNDS);
  const toolByName = new Map(input.tools.map((tool) => [tool.name, tool]));
  const specs: ToolSpec[] = input.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));

  const messages: ChatMessage[] = [{ role: 'user', text: input.conversation }];
  const cache = new Map<string, ToolOutcome>();
  const trace: AgentTraceEntry[] = [];
  const products = new Map<string, ProductHit>();
  const playbook = new Map<string, PlaybookSnippet>();
  const templates = new Map<string, TemplateSnippet>();

  const absorb = (outcome: ToolOutcome) => {
    for (const product of outcome.products ?? []) products.set(product.name, product);
    for (const entry of outcome.playbook ?? []) playbook.set(entry.title, entry);
    for (const entry of outcome.templates ?? []) templates.set(entry.name, entry);
  };

  const finish = (reply: string, rounds: number, parsed: boolean): AgentResult => {
    /* Tên sản phẩm đã dùng suy ra từ câu trả lời (model hay viết thường, có khi bỏ
     * dấu): số tiền đã kiểm riêng bằng bảng giá, còn đây là để đối chiếu tên. */
    const foldedReply = fold(reply);
    return {
      reply,
      productsUsed: [...products.values()].filter((item) => item.name && foldedReply.includes(fold(item.name))).map((item) => item.name),
      products: [...products.values()],
      playbook: [...playbook.values()],
      templates: [...templates.values()],
      trace,
      parsed,
      rounds,
    };
  };

  /* Không bật công cụ nào: một lượt, không schema, model trả lời luôn. */
  const totalRounds = input.tools.length === 0 ? 1 : maxRounds + 1;

  for (let round = 1; round <= totalRounds; round += 1) {
    const hasTools = input.tools.length > 0;
    const forceFinal = !hasTools || round > maxRounds;
    const turnMessages: ChatMessage[] = forceFinal ? [...messages, { role: 'user', text: FORCE_FINAL }] : messages;
    /* Lượt buộc trả lời vẫn gửi kèm khai báo công cụ, chỉ khoá quyền gọi: lịch sử
     * đã có khối công cụ nên bỏ khai báo sẽ bị Anthropic/Gemini từ chối. */
    const result = await input.converse(turnMessages, specs, forceFinal ? 'none' : 'auto');

    if (result.toolCalls.length === 0) {
      const reply = result.text.trim();
      if (!reply) return finish('', round, false);
      return finish(reply, round, true);
    }

    messages.push({ role: 'assistant', text: result.text, toolCalls: result.toolCalls });

    for (const call of result.toolCalls) {
      const toolText = await executeTool(call, round, toolByName, cache, trace, absorb, forceFinal);
      messages.push({ role: 'tool', toolCallId: call.id, name: call.name, text: toolText });
    }
  }

  return finish('', totalRounds, false);
}

/** Chạy một công cụ và trả về nội dung đưa lại cho model. */
async function executeTool(
  call: ToolCall,
  round: number,
  toolByName: Map<string, AgentTool>,
  cache: Map<string, ToolOutcome>,
  trace: AgentTraceEntry[],
  absorb: (outcome: ToolOutcome) => void,
  forceFinal: boolean,
): Promise<string> {
  if (forceFinal) return 'Đã hết lượt tra cứu, không chạy công cụ này. Viết câu trả lời cuối cùng.';

  const tool = toolByName.get(call.name);
  if (!tool) {
    trace.push({ round, tool: call.name, args: call.args, hits: 0, ms: 0, error: 'unknown-tool' });
    return `Lỗi: không có công cụ tên này. Công cụ hợp lệ: ${[...toolByName.keys()].join(', ')}`;
  }

  const started = Date.now();
  const key = `${call.name}:${JSON.stringify(call.args)}`;
  const cached = cache.get(key);
  if (cached) {
    trace.push({ round, tool: call.name, args: call.args, hits: cached.hits, ms: Date.now() - started, repeated: true });
    return `(đã tra ở lượt trước, không tra lại)\n${cached.text}`;
  }

  try {
    const outcome = await tool.run(call.args);
    cache.set(key, outcome);
    absorb(outcome);
    trace.push({ round, tool: call.name, args: call.args, hits: outcome.hits, ms: Date.now() - started });
    return outcome.text;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    trace.push({ round, tool: call.name, args: call.args, hits: 0, ms: Date.now() - started, error: message.slice(0, 200) });
    return `Lỗi khi tra: ${message.slice(0, 200)}. Thử lại với từ khoá khác.`;
  }
}
