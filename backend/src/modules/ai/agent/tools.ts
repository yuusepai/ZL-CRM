/**
 * tools.ts — bộ công cụ tra cứu cho agent gợi ý trả lời.
 *
 * Agent KHÔNG nhận sẵn kịch bản/bảng giá. Mỗi lượt nó tự quyết định gọi công cụ
 * nào với từ khoá nào, đọc kết quả, rồi gọi tiếp hoặc trả lời. Nhờ vậy câu hỏi
 * nối tiếp ("cái đó bao nhiêu") vẫn tra đúng dù từ khoá nằm ở tin nhắn cũ, và
 * câu hỏi lạc đề không kéo về bảng giá như khi ghép tin nhắn thành một truy vấn.
 */
import {
  retrievePlaybook,
  retrieveProducts,
  retrieveTemplates,
  renderPlaybookForPrompt,
  renderProductsForPrompt,
  renderTemplatesForPrompt,
  type PlaybookSnippet,
  type ProductHit,
  type TemplateSnippet,
} from '../retrieval.js';

/** Số kết quả mặc định khi model không tự xin `topK`. Model có thể xin tới 20. */
const DEFAULT_TOP_K = { products: 6, playbook: 6, templates: 8 } as const;

export type ToolOutcome = {
  /** Nội dung hiển thị cho model đọc (đã cắt ngắn). */
  text: string;
  hits: number;
  products?: ProductHit[];
  playbook?: PlaybookSnippet[];
  templates?: TemplateSnippet[];
};

export type AgentTool = {
  name: string;
  /** Mô tả một dòng, model dùng để chọn công cụ. */
  description: string;
  /** JSON Schema tham số — cũng là ví dụ cho provider chỉ đọc được prompt. */
  parameters: Record<string, unknown>;
  run: (args: Record<string, unknown>) => Promise<ToolOutcome>;
};

const QUERY_MAX = 300;

/** Hai công cụ tra cứu dùng chung một bộ tham số. */
const QUERY_PARAMS: Record<string, unknown> = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'Từ khoá tiếng Việt; danh từ nghề của thứ khách hỏi, không phải cả câu.' },
    topK: { type: 'integer', description: 'Số kết quả tối đa (1–20).', minimum: 1, maximum: 20 },
  },
  required: ['query'],
};

function readQuery(args: Record<string, unknown>) {
  return String(args.query ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, QUERY_MAX);
}

function readTopK(args: Record<string, unknown>, fallback: number) {
  const raw = Number(args.topK ?? args.limit ?? fallback);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(20, Math.max(1, Math.round(raw)));
}

/**
 * Bộ công cụ của Agent. Agent tự quyết khi nào gọi công cụ nào; công tắc duy nhất
 * là `allowPrices`: tắt thì không có công cụ tra giá, nên Agent không có nguồn
 * nào để nêu con số tiền.
 */
export function buildRetrievalTools(orgId: string, options: { allowPrices: boolean }): AgentTool[] {
  const tools: AgentTool[] = [];

  if (options.allowPrices) {
    tools.push({
      name: 'search_products',
      description: 'Tra bảng giá sản phẩm của công ty. Dùng khi khách hỏi giá, cấu hình, báo giá, hoặc cần con số tiền cụ thể.',
      parameters: QUERY_PARAMS,
      run: async (args) => {
        const query = readQuery(args);
        if (!query) return { text: 'Lỗi: thiếu "query".', hits: 0 };
        const products = await retrieveProducts(orgId, query, readTopK(args, DEFAULT_TOP_K.products));
        return {
          text: products.length ? renderProductsForPrompt(products) : 'Không tìm thấy sản phẩm nào khớp. Thử từ khoá khác.',
          hits: products.length,
          products,
        };
      },
    });
  }

  tools.push(
    {
      name: 'search_playbook',
      description: 'Tra kịch bản xử lý tình huống do công ty soạn (chê giá, đòi giảm giá, so sánh đối thủ, chốt đơn…).',
      parameters: QUERY_PARAMS,
      run: async (args) => {
        const query = readQuery(args);
        if (!query) return { text: 'Lỗi: thiếu "query".', hits: 0 };
        const playbook = await retrievePlaybook(orgId, query, readTopK(args, DEFAULT_TOP_K.playbook));
        return {
          text: playbook.length ? renderPlaybookForPrompt(playbook) : 'Không có kịch bản nào khớp tình huống này.',
          hits: playbook.length,
          playbook,
        };
      },
    },
    {
      name: 'search_templates',
      description: 'Tra mẫu tin nhắn có sẵn trong phần mềm (chào hàng, xin thông tin, hẹn gọi lại…).',
      parameters: QUERY_PARAMS,
      run: async (args) => {
        const query = readQuery(args);
        if (!query) return { text: 'Lỗi: thiếu "query".', hits: 0 };
        const templates = await retrieveTemplates(orgId, query, readTopK(args, DEFAULT_TOP_K.templates));
        return {
          text: templates.length ? renderTemplatesForPrompt(templates) : 'Không có mẫu tin nào khớp.',
          hits: templates.length,
          templates,
        };
      },
    },
  );

  return tools;
}
