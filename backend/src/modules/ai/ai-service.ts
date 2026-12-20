// Đã sửa bởi TAKI Academy (09/2026): thêm tính năng AI trả lời tự động. Xem NGUON-GOC.md.
import { prisma } from '../../shared/database/prisma-client.js';
import { config } from '../../config/index.js';
import { logger } from '../../shared/utils/logger.js';
import { getAllProviders, getAvailableProviders, getProviderConfig } from './provider-registry.js';
import { generateWithAnthropic } from './providers/anthropic.js';
import { generateWithGemini } from './providers/gemini.js';
import { generateWithOpenaiCompat } from './providers/openai-compat.js';
import { generateWithClaudeCli } from './providers/claude-cli.js';
import { converseAnthropic } from './providers/anthropic-converse.js';
import { converseGemini } from './providers/gemini-converse.js';
import { converseOpenaiCompat } from './providers/openai-converse.js';
import type { ChatMessage, ConverseResult, ToolChoice, ToolSpec } from './providers/converse.js';
import { buildAgentSystemPrompt } from './agent/prompt.js';
import { runAgent } from './agent/loop.js';
import { parseAgentTurn, renderJsonProtocolPrompt } from './agent/json-protocol.js';
import { buildRetrievalTools } from './agent/tools.js';
import {
  renderPlaybookForPrompt,
  type ProductHit,
} from './retrieval.js';
import { extractMoneyValues, hasMoneyRange } from './text-search.js';
import { buildSummaryPrompt } from './prompts/summary.js';
import { buildSentimentPrompt } from './prompts/sentiment.js';
import { parseAppointmentRuleBased } from './appointment-fallback-parser.js';
import { pickTaskModel, type AiTaskType } from './task-model.js';

export type { AiTaskType } from './task-model.js';

type MessageContext = { senderType: string; senderName: string | null; content: string | null; sentAt: Date };
type SentimentResult = { label: 'positive' | 'neutral' | 'negative'; confidence: number; reason: string };

function detectLanguage(text: string): 'vi' | 'en' {
  if (/[ăâđêôơưáàảãạấầẩẫậắằẳẵặéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]/i.test(text)) return 'vi';
  const vietnameseHints = [' khách ', ' chào ', ' tư vấn ', ' báo giá ', ' sản phẩm ', ' giúp ', ' nhé ', ' không '];
  return vietnameseHints.some((hint) => (` ${text.toLowerCase()} `).includes(hint)) ? 'vi' : 'en';
}

function escapeXmlBoundary(text: string): string {
  return text.replace(/<\/?conversation_context>/gi, '');
}

function buildConversationContext(messages: MessageContext[]) {
  return messages
    .map((msg) => {
      const author = msg.senderType === 'self' ? 'staff' : (msg.senderName || 'customer');
      const content = escapeXmlBoundary(msg.content || '(empty)');
      return `[${msg.sentAt.toISOString()}] ${author}: ${content}`;
    })
    .join('\n');
}

/**
 * Đánh dấu đúng lượt khách cần trả lời lúc bấm ✨: các tin khách liên tiếp sau
 * tin cuối của nhân viên. Không có khối này, model đọc 25 tin rồi tự đoán nên
 * trả lời câu nào và dễ tra/trả lời lại chủ đề cũ đã xử lý xong.
 */
function buildReplyTarget(messages: MessageContext[]) {
  const lastStaff = messages.map((msg) => msg.senderType).lastIndexOf('self');
  const pending = messages.slice(lastStaff + 1);
  if (!pending.length) {
    return 'TIN KHÁCH CẦN TRẢ LỜI: (không có — tin cuối là của nhân viên, khách chưa nhắn thêm. Soạn tin nối tiếp hợp lý, không lặp lại ý nhân viên vừa gửi.)';
  }
  return `TIN KHÁCH CẦN TRẢ LỜI (mới nhất, chưa ai trả lời):\n${buildConversationContext(pending)}`;
}

export async function getProviderApiKey(orgId: string, provider: string) {
  /* claude-cli chạy bằng gói cước đã đăng nhập trên máy chủ, không có API key.
   * Chỉ nhận sentinel từ env: nếu lấy key org ở đây thì bất kỳ chuỗi nào dán vào
   * cũng mở đường spawn `claude -p` mà không cần CLAUDE_CLI_ENABLED. */
  if (provider === 'claude-cli') return getProviderConfig(provider)?.authToken || '';

  /* 1. Key tổ chức dán trong UI — ưu tiên, vì đây là cấu hình tường minh của org. */
  const setting = await prisma.appSetting.findFirst({
    where: { orgId, settingKey: `ai_${provider}_api_key` },
    select: { valuePlain: true },
  });
  if (setting?.valuePlain) return setting.valuePlain;

  /* 2. Fallback: key trong env của máy chủ (dùng chung mọi org). */
  return getProviderConfig(provider)?.authToken || '';
}

/** Che key khi trả về UI: chỉ giữ 4 ký tự cuối. */
function maskKey(key: string) {
  return key.length <= 8 ? '••••' : `••••${key.slice(-4)}`;
}

/**
 * Danh sách provider cho UI cấu hình: tất cả provider đã khai báo, kèm nguồn key
 * ('org' nếu org đã dán key, 'env' nếu máy chủ có key, null nếu chưa có gì).
 * Trả tất cả chứ không lọc sẵn — người dùng cần thấy provider chưa có key để dán vào.
 */
export async function listProvidersForOrg(orgId: string) {
  const rows = await prisma.appSetting.findMany({
    where: { orgId, settingKey: { startsWith: 'ai_' } },
    select: { settingKey: true, valuePlain: true },
  });
  const orgKeys = new Map(rows.filter((row) => row.valuePlain).map((row) => [row.settingKey, row.valuePlain as string]));

  return getAllProviders().map((provider) => {
    /* claude-cli không bao giờ báo key org: dòng cấu hình cũ (nếu có) là vô hiệu. */
    const orgKey = provider.id === 'claude-cli' ? undefined : orgKeys.get(`ai_${provider.id}_api_key`);
    return {
      id: provider.id,
      name: provider.name,
      models: provider.models,
      keySource: orgKey ? 'org' : provider.authToken ? 'env' : null,
      keyMasked: orgKey ? maskKey(orgKey) : null,
    };
  });
}

/** Lưu/xoá key của một provider cho org. Trả về true khi đã xoá. */
export async function setProviderApiKey(orgId: string, provider: string, apiKey: string | null) {
  const key = `ai_${provider}_api_key`;
  if (apiKey === null) {
    await prisma.appSetting.deleteMany({ where: { orgId, settingKey: key } });
    return true;
  }
  await prisma.appSetting.upsert({
    where: { orgId_settingKey: { orgId, settingKey: key } },
    create: { orgId, settingKey: key, valuePlain: apiKey },
    update: { valuePlain: apiKey },
  });
  return false;
}

export async function getAiConfig(orgId: string) {
  let aiConfig = await prisma.aiConfig.findUnique({ where: { orgId } });
  if (!aiConfig) {
    aiConfig = await prisma.aiConfig.create({
      data: {
        orgId,
        provider: config.aiDefaultProvider,
        model: config.aiDefaultModel,
        /* Tổ chức mới dùng claude-cli: gợi ý chạy Haiku cho nhanh, đường gửi khách giữ model chung. */
        suggestModel: config.aiDefaultProvider === 'claude-cli' ? config.claudeCliSuggestModel : null,
        maxDaily: 500,
        enabled: true,
      },
    });
  }
  const availableProviders = getAvailableProviders();
  const hasKey = async (p: string) => !!(await getProviderApiKey(orgId, p));
  const [hasAnthropicKey, hasGeminiKey] = await Promise.all([hasKey('anthropic'), hasKey('gemini')]);
  return { ...aiConfig, hasAnthropicKey, hasGeminiKey, availableProviders };
}

export async function updateAiConfig(orgId: string, input: { provider?: string; model?: string; suggestModel?: string | null; maxDaily?: number; enabled?: boolean }) {
  const suggestModel = input.suggestModel === undefined ? undefined : input.suggestModel?.trim() || null;
  return prisma.aiConfig.upsert({
    where: { orgId },
    create: {
      orgId,
      provider: input.provider || config.aiDefaultProvider,
      model: input.model || config.aiDefaultModel,
      suggestModel: suggestModel ?? null,
      maxDaily: input.maxDaily ?? 500,
      enabled: input.enabled ?? true,
    },
    update: {
      provider: input.provider,
      model: input.model,
      suggestModel,
      maxDaily: input.maxDaily,
      enabled: input.enabled,
    },
  });
}

/** Tuỳ chỉnh Agent gợi ý: lời dặn riêng + công tắc cho phép nêu giá. Còn lại Agent tự quyết. */
export type AgentConfigFields = {
  agentInstructions: string | null;
  allowPrices: boolean;
};

/* Cố định trong code: claude-cli bỏ qua temperature/maxTokens, còn lượng tra cứu
 * thì Agent tự quyết qua công cụ. */
const AGENT_CONTEXT_MESSAGES = 25;
const AGENT_MAX_TOKENS = 900;
const AGENT_TEMPERATURE = 0.4;

function pickAgentFields(cfg: AgentConfigFields): AgentConfigFields {
  return { agentInstructions: cfg.agentInstructions, allowPrices: cfg.allowPrices };
}

export async function getAgentConfig(orgId: string) {
  return pickAgentFields(await getAiConfig(orgId));
}

export async function updateAgentConfig(orgId: string, input: Partial<AgentConfigFields>) {
  await getAiConfig(orgId);
  const instructions =
    input.agentInstructions === undefined
      ? undefined
      : (typeof input.agentInstructions === 'string' ? input.agentInstructions.trim().slice(0, 4000) : null) || null;

  const updated = await prisma.aiConfig.update({
    where: { orgId },
    data: {
      agentInstructions: instructions,
      allowPrices: typeof input.allowPrices === 'boolean' ? input.allowPrices : undefined,
    },
  });
  return pickAgentFields(updated);
}

export async function getAiUsage(orgId: string) {
  const currentConfig = await getAiConfig(orgId);
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const usedToday = await prisma.aiSuggestion.count({ where: { orgId, createdAt: { gte: startOfDay } } });
  return {
    usedToday,
    maxDaily: currentConfig.maxDaily,
    remaining: Math.max(0, currentConfig.maxDaily - usedToday),
    enabled: currentConfig.enabled,
  };
}

async function loadConversation(conversationId: string, orgId: string, take = 40) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, orgId },
    include: {
      contact: { select: { fullName: true } },
      messages: {
        where: { isDeleted: false },
        orderBy: { sentAt: 'desc' },
        take,
        select: { senderType: true, senderName: true, content: true, sentAt: true },
      },
    },
  });
  if (!conversation) throw new Error('Conversation not found');
  return { ...conversation, messages: [...conversation.messages].reverse() };
}

export async function generateText(
  provider: string,
  apiKey: string,
  model: string,
  system: string,
  prompt: string,
  maxTokens?: number,
  temperature?: number,
) {
  const providerDef = getProviderConfig(provider);
  const baseUrl = providerDef?.baseUrl || '';

  if (provider === 'anthropic') return generateWithAnthropic(baseUrl, apiKey, model, system, prompt, maxTokens, temperature);
  if (provider === 'claude-cli') return generateWithClaudeCli(config.claudeCliBin, model, system, prompt, maxTokens);
  if (provider === 'gemini') return generateWithGemini(baseUrl, apiKey, model, system, prompt, maxTokens, temperature);

  /* OpenAI, Qwen, Kimi all use OpenAI-compatible chat/completions API */
  if (provider === 'openai') return generateWithOpenaiCompat(`${baseUrl}/v1/chat/completions`, apiKey, model, system, prompt, maxTokens, {}, {}, temperature);
  if (provider === 'qwen') return generateWithOpenaiCompat(`${baseUrl}/compatible-mode/v1/chat/completions`, apiKey, model, system, prompt, maxTokens, {}, {}, temperature);
  if (provider === 'kimi') return generateWithOpenaiCompat(`${baseUrl}/v1/chat/completions`, apiKey, model, system, prompt, maxTokens, {}, {}, temperature);
  if (provider === 'openrouter') {
    /* Model free của OpenRouter thường là reasoning model. `exclude: true` chỉ ẩn
     * phần suy nghĩ chứ KHÔNG chặn nó tiêu token: đo thật cho thấy có lượt
     * `finish=length · completion=1500 · reasoning=1500` và content rỗng. Vì vậy
     * lượt đầu giữ ngân sách bình thường, nếu rỗng thì gọi lại một lần với
     * `reasoning.enabled=false` và ngân sách gấp ba — chỉ một lần, không lặp. */
    const url = `${baseUrl}/chat/completions`;
    const headers = { 'HTTP-Referer': config.appUrl, 'X-Title': 'Zalo CRM' };
    const firstBudget = Math.max(maxTokens ?? 900, 1200);
    try {
      return await generateWithOpenaiCompat(url, apiKey, model, system, prompt, firstBudget, headers, { reasoning: { exclude: true } }, temperature);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      const spentAllOnReasoning = message.includes('empty content') && message.includes('finish=length');
      if (!spentAllOnReasoning) throw err;
      logger.warn(`[ai] ${model} tiêu hết ${firstBudget} token vào reasoning — gọi lại với reasoning.enabled=false và ${firstBudget * 3} token`);
      return generateWithOpenaiCompat(
        url,
        apiKey,
        model,
        system,
        prompt,
        firstBudget * 3,
        headers,
        { reasoning: { enabled: false, exclude: true } },
        temperature,
      );
    }
  }

  throw new Error(`Unsupported AI provider: ${provider}`);
}

/**
 * Hội thoại có gọi công cụ. Ba provider HTTP gọi native (schema `tools`), Claude
 * CLI không nhận schema công cụ nên đi giao thức JSON rồi trả cùng kiểu.
 */
export async function converse(
  provider: string,
  apiKey: string,
  model: string,
  system: string,
  messages: ChatMessage[],
  tools: ToolSpec[],
  toolChoice: ToolChoice = 'auto',
  maxTokens?: number,
  temperature?: number,
): Promise<ConverseResult> {
  const baseUrl = getProviderConfig(provider)?.baseUrl || '';

  if (provider === 'claude-cli') {
    const raw = await generateWithClaudeCli(config.claudeCliBin, model, system, renderJsonProtocolPrompt(messages, tools, toolChoice), maxTokens);
    const turn = parseAgentTurn(raw);
    if (!turn) return { text: raw, toolCalls: [] };
    if (turn.kind === 'final') return { text: turn.reply, toolCalls: [] };
    /* Id chỉ cần khớp giữa lời gọi và kết quả trong cùng một lượt. */
    return { text: '', toolCalls: [{ id: `cli-${messages.length}`, name: turn.tool, args: turn.args }] };
  }

  if (provider === 'anthropic') return converseAnthropic(baseUrl, apiKey, model, system, messages, tools, toolChoice, maxTokens, temperature);
  if (provider === 'gemini') return converseGemini(baseUrl, apiKey, model, system, messages, tools, toolChoice, maxTokens, temperature);

  const headers: Record<string, string> =
    provider === 'openrouter' ? { 'HTTP-Referer': config.appUrl, 'X-Title': 'Zalo CRM' } : {};

  if (provider === 'qwen') {
    return converseOpenaiCompat(`${baseUrl}/compatible-mode/v1/chat/completions`, apiKey, model, system, messages, tools, toolChoice, maxTokens, headers, {}, temperature);
  }
  if (provider === 'openrouter') {
    /* `exclude: true` chỉ ẩn phần suy nghĩ, không chặn nó tiêu token — đo thật cho
     * thấy có lượt finish=length và content rỗng. Lượt đầu giữ ngân sách thường,
     * rỗng thì gọi lại một lần với reasoning tắt hẳn và ngân sách gấp ba. */
    const url = `${baseUrl}/chat/completions`;
    const firstBudget = Math.max(maxTokens ?? 900, 1200);
    try {
      return await converseOpenaiCompat(url, apiKey, model, system, messages, tools, toolChoice, firstBudget, headers, { reasoning: { exclude: true } }, temperature);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      const spentAllOnReasoning = message.includes('empty content') && message.includes('finish=length');
      if (!spentAllOnReasoning) throw err;
      logger.warn(`[ai] ${model} tiêu hết ${firstBudget} token vào reasoning — gọi lại với reasoning tắt hẳn và ${firstBudget * 3} token`);
      return converseOpenaiCompat(url, apiKey, model, system, messages, tools, toolChoice, firstBudget * 3, headers, { reasoning: { enabled: false, exclude: true } }, temperature);
    }
  }
  if (provider === 'openai' || provider === 'kimi') {
    return converseOpenaiCompat(`${baseUrl}/v1/chat/completions`, apiKey, model, system, messages, tools, toolChoice, maxTokens, headers, {}, temperature);
  }

  throw new Error(`Unsupported AI provider: ${provider}`);
}

export type AiConnectionTest = {
  ok: boolean;
  provider: string;
  model: string;
  latencyMs: number;
  reply: string;
  keySource: 'org' | 'env' | null;
  keyInfo?: { label: string | null; usage: number | null; isFreeTier: boolean | null; limit: number | null };
};

/**
 * Gọi một lượt thật với provider đang cấu hình để biết key có dùng được và
 * model có trả lời không. Prompt cố định, ngắn, không đụng dữ liệu khách hàng.
 */
export async function testAiConnection(orgId: string, provider: string, model: string): Promise<AiConnectionTest> {
  const def = getProviderConfig(provider);
  if (!def) throw new Error('Provider không tồn tại');
  if (!model) throw new Error('Chưa chọn model');

  const apiKey = await getProviderApiKey(orgId, provider);
  if (!apiKey) throw new Error('Chưa có API key cho provider này');

  const rows = await prisma.appSetting.findMany({
    where: { orgId, settingKey: { startsWith: 'ai_' } },
    select: { settingKey: true, valuePlain: true },
  });
  const keySource = rows.some((row) => row.settingKey === `ai_${provider}_api_key` && row.valuePlain) ? 'org' : def.authToken ? 'env' : null;

  /* OpenRouter có endpoint riêng cho biết key còn hiệu lực và đã tiêu bao nhiêu. */
  let keyInfo: AiConnectionTest['keyInfo'];
  if (provider === 'openrouter') {
    try {
      const response = await fetch(`${def.baseUrl}/key`, {
        headers: { authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 401) throw new Error('OpenRouter từ chối key (401) — key sai hoặc đã bị xoá');
      if (response.ok) {
        const payload = (await response.json()) as {
          data?: { label?: string | null; usage?: number; is_free_tier?: boolean; limit?: number | null };
        };
        keyInfo = {
          label: payload.data?.label ?? null,
          usage: payload.data?.usage ?? null,
          isFreeTier: payload.data?.is_free_tier ?? null,
          limit: payload.data?.limit ?? null,
        };
      }
    } catch (err) {
      /* Mất mạng khi hỏi /key không nên chặn lượt thử model: giữ nguyên để bước sau quyết định. */
      if (err instanceof Error && err.message.includes('401')) throw err;
    }
  }

  /* System prompt phải không rỗng: Gemini trả 400 "empty text parameter" nếu gửi
   * part rỗng, và Anthropic cũng từ chối `system: ''` — sẽ báo key đúng thành lỗi. */
  const startedAt = Date.now();
  const reply = await generateText(
    provider,
    apiKey,
    model,
    'Bạn là trợ lý kiểm tra kết nối. Chỉ trả lời đúng một chữ được yêu cầu.',
    'Trả lời đúng một chữ: OK',
    1200,
    0,
  );
  const latencyMs = Date.now() - startedAt;

  return {
    ok: true,
    provider,
    model,
    latencyMs,
    reply: reply.trim().slice(0, 200),
    keySource,
    ...(keyInfo ? { keyInfo } : {}),
  };
}

async function saveSuggestion(input: { orgId: string; conversationId: string; messageId?: string; type: AiTaskType; content: string; confidence: number }) {
  return prisma.aiSuggestion.create({
    data: {
      orgId: input.orgId,
      conversationId: input.conversationId,
      messageId: input.messageId,
      type: input.type,
      content: input.content,
      confidence: input.confidence,
    },
  });
}

export async function generateAiOutput(input: { orgId: string; conversationId: string; type: AiTaskType; messageId?: string }) {
  const currentConfig = await getAiConfig(input.orgId);
  /* Agent gợi ý đọc 25 tin; tóm tắt/cảm xúc giữ mặc định 40 như trước. */
  const conversation = await loadConversation(
    input.conversationId,
    input.orgId,
    input.type === 'reply_draft' ? AGENT_CONTEXT_MESSAGES : undefined,
  );

  if (!currentConfig.enabled) throw new Error('AI is disabled for this organization');

  // Atomic quota check — count inside transaction to prevent TOCTOU race
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const withinQuota = await prisma.$transaction(async (tx) => {
    const usedToday = await tx.aiSuggestion.count({ where: { orgId: input.orgId, createdAt: { gte: startOfDay } } });
    return usedToday < currentConfig.maxDaily;
  });
  if (!withinQuota) throw new Error('AI daily quota exceeded');

  const apiKey = await getProviderApiKey(input.orgId, currentConfig.provider);
  if (!apiKey) throw new Error('AI provider key is not configured');

  const contextText = buildConversationContext(conversation.messages);
  const language = detectLanguage(contextText);
  const customerName = conversation.contact?.fullName || 'customer';

  /* ── Gợi ý trả lời: agent tự gọi công cụ tra cứu ─────────────────────
   * Không truy vấn trước. Model đọc hội thoại, tự chọn từ khoá và gọi
   * search_products / search_playbook / search_templates, đọc kết quả rồi mới
   * viết tin. Nhờ vậy câu nối tiếp và câu hỏi nhiều vòng không phụ thuộc vào
   * việc ghép sẵn N tin nhắn thành một truy vấn duy nhất. */
  if (input.type === 'reply_draft') {
    const tools = buildRetrievalTools(input.orgId, { allowPrices: currentConfig.allowPrices });

    const system = buildAgentSystemPrompt(language, tools, {
      instructions: currentConfig.agentInstructions,
      customerName,
      protocol: currentConfig.provider === 'claude-cli' ? 'json' : 'native',
    });
    const model = pickTaskModel(currentConfig, input.type);
    const agent = await runAgent({
      conversation: `Khách: ${customerName}\nLịch sử hội thoại (chỉ để hiểu ngữ cảnh):\n${contextText}\n\n${buildReplyTarget(conversation.messages)}`,
      system,
      tools,
      converse: (messages, specs, choice) =>
        converse(currentConfig.provider, apiKey, model, system, messages, specs, choice, AGENT_MAX_TOKENS, AGENT_TEMPERATURE),
    });

    if (!agent.reply.trim()) throw new Error('AI không trả lời sau khi tra cứu — thử lại');

    const content = agent.reply.trim();
    const warnings = checkMoney(
      content,
      agent.products,
      agent.productsUsed,
      renderPlaybookForPrompt(agent.playbook),
    );

    await saveSuggestion({
      orgId: input.orgId,
      conversationId: input.conversationId,
      messageId: input.messageId,
      type: 'reply_draft',
      content,
      confidence: 0.8,
    });

    return {
      content,
      confidence: 0.8,
      products: agent.products.map((item) => ({ id: item.id, name: item.name, price: item.price })),
      warnings,
      trace: agent.trace.map((entry) => ({
        tool: entry.tool,
        query: typeof entry.args.query === 'string' ? entry.args.query : '',
        hits: entry.hits,
        ms: entry.ms,
        repeated: !!entry.repeated,
        error: entry.error,
      })),
    };
  }

  const userPrompt = [
    `<conversation_context>`,
    `Customer: ${customerName}`,
    contextText,
    `</conversation_context>`,
  ].join('\n');

  const system = input.type === 'summary' ? buildSummaryPrompt(language) : buildSentimentPrompt(language);

  const raw = await generateText(currentConfig.provider, apiKey, currentConfig.model, system, userPrompt);

  if (input.type === 'sentiment') {
    let parsed: SentimentResult;
    try {
      parsed = JSON.parse(raw) as SentimentResult;
    } catch {
      parsed = { label: 'neutral', confidence: 0.4, reason: raw };
    }
    const normalized = {
      label: ['positive', 'negative', 'neutral'].includes(parsed.label) ? parsed.label : 'neutral',
      confidence: Number.isFinite(parsed.confidence) ? Math.max(0, Math.min(1, parsed.confidence)) : 0.4,
      reason: parsed.reason || raw,
    };
    await saveSuggestion({
      orgId: input.orgId,
      conversationId: input.conversationId,
      messageId: input.messageId,
      type: 'sentiment',
      content: JSON.stringify(normalized),
      confidence: normalized.confidence,
    });
    return normalized;
  }

  const text = raw.trim();
  await saveSuggestion({
    orgId: input.orgId,
    conversationId: input.conversationId,
    messageId: input.messageId,
    type: input.type,
    content: text,
    confidence: 0.8,
  });
  return { content: text, confidence: 0.8 };
}

/**
 * Kiểm số tiền tất định: mọi con số trong câu trả lời phải khớp `Product.price`
 * của đúng các sản phẩm đã chọn cho lượt này. Không khớp thì cảnh báo để người
 * duyệt thấy trước khi gửi — đây là đường gợi ý, không tự gửi.
 */
function checkMoney(content: string, products: ProductHit[], productsUsed: string[], playbookText = ''): string[] {
  const warnings: string[] = [];
  const allowed = new Set<number>();
  for (const product of products) {
    if (product.price != null) allowed.add(product.price);
    for (const value of extractMoneyValues(`${product.priceNote ?? ''} ${product.description ?? ''}`)) allowed.add(value);
  }
  /* Kịch bản bán hàng có sẵn khoảng giá ("900.000–2.200.000đ/cái"). Đó là nguồn
   * nội bộ chứ không phải model bịa, nên phải nằm trong danh sách được phép —
   * nếu không, mọi câu trả lời dùng kịch bản đều bị cảnh báo oan. */
  for (const value of extractMoneyValues(playbookText)) allowed.add(value);

  const invented = extractMoneyValues(content).filter((value) => !allowed.has(value));
  if (invented.length > 0) {
    warnings.push(`Số tiền không có trong bảng giá: ${invented.map((v) => `${v.toLocaleString('vi-VN')}đ`).join(', ')}`);
  }
  if (hasMoneyRange(content)) warnings.push('Đang báo khoảng giá — nên hỏi khách chọn mẫu rồi báo đúng giá mẫu đó');

  const known = new Set(products.map((product) => product.name));
  const unknown = productsUsed.filter((name) => !known.has(name));
  if (unknown.length > 0) warnings.push(`Tên sản phẩm không có trong bảng giá: ${unknown.join(', ')}`);

  return warnings;
}

/* ──────────────────────────────────────────────────────────────────────────
 * Parse a free-form note ("Thứ 6 gọi lại khách", "3 ngày nữa nhắn tin chốt giá")
 * into a structured appointment proposal. Returns null if AI can't find a clear
 * date/time intent — caller falls back to manual create.
 * ────────────────────────────────────────────────────────────────────────── */
export type ParsedAppointment = {
  date: string | null;       // YYYY-MM-DD
  time: string | null;       // HH:MM (24h)
  type: string | null;       // 'call' | 'message' | 'meeting' | 'follow_up' | null
  location: string | null;   // địa điểm gặp (nếu detect)
  summary: string;           // tiêu đề ngắn cho lịch hẹn
  hasIntent: boolean;        // true nếu phát hiện ý định lập lịch (kể cả thông tin chưa đủ)
  missingFields: string[];   // ['date','time','location'] — field nào AI thiếu, FE prompt user điền
  confidence: number;        // 0..1
  source?: 'ai' | 'fallback'; // 'ai'=Gemini OK, 'fallback'=rule-based (AI fail/quota)
};

export async function parseAppointmentFromText(input: { orgId: string; text: string; now?: Date }): Promise<ParsedAppointment & { source?: 'ai' | 'fallback' } | null> {
  const now = input.now || new Date();
  const currentConfig = await getAiConfig(input.orgId);

  // ── Fallback rule-based parser luôn chạy trước/song song để có kết quả nếu AI fail.
  //    Result được trả nếu AI throw (429 quota, timeout, network). source='fallback'
  //    để FE hiển thị hint "AI hết quota — đã dùng rule-based".
  const fallback = parseAppointmentRuleBased(input.text, now);

  if (!currentConfig.enabled) {
    // AI tắt → chỉ trả fallback nếu có intent
    return fallback.hasIntent ? { ...fallback, source: 'fallback' } : null;
  }
  const apiKey = await getProviderApiKey(input.orgId, currentConfig.provider);
  if (!apiKey) {
    logger.warn('[ai-parse] No API key — using rule-based fallback');
    return fallback.hasIntent ? { ...fallback, source: 'fallback' } : null;
  }
  const today = now.toISOString().slice(0, 10);
  const weekday = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'][now.getDay()];

  const system = [
    'You parse a Vietnamese CRM note into an appointment proposal. Return STRICT JSON ONLY, no prose.',
    'Output schema:',
    '{ "date": "YYYY-MM-DD"|null, "time": "HH:MM"|null, "type": "call"|"message"|"meeting"|"follow_up"|null, "location": string|null, "summary": string, "hasIntent": boolean, "missingFields": string[], "confidence": number_0_to_1 }',
    '',
    'PHÁT HIỆN Ý ĐỊNH RỘNG (hasIntent=true):',
    '- BẤT KỲ từ khoá thời gian: "thứ X", "ngày N", "DD/MM", "mai", "kia", "tuần sau", "tháng sau", "N ngày nữa", "sáng/chiều/tối", "lúc HH giờ", "trước/sau Tết", "đầu/giữa/cuối tháng", "đầu/cuối tuần"',
    '- HOẶC từ khoá hành động hẹn: "gọi lại", "nhắn lại", "gặp", "ghé", "đến", "chốt", "ký", "xem nhà", "qua văn phòng", "tới chỗ"',
    '- HOẶC từ khoá địa điểm: "tại [địa điểm]", "ở [địa điểm]", "[tên building/đường/quận]", "VP", "showroom", "căn hộ", "dự án [name]"',
    '- HOẶC từ khoá quan tâm cần theo dõi: "follow up", "theo dõi", "check lại", "phải gọi"',
    '→ Có 1 trong các nhóm trên → hasIntent=true. Trả các field detect được, field nào không có → null + thêm vào missingFields.',
    '',
    `Hôm nay là ${today} (${weekday}). Tính ngày tuyệt đối cho "thứ X" (sang tuần tới nếu thứ đã qua), "N ngày nữa", "mai"=ngày mai, "kia"=ngày kia.`,
    '"sáng"=09:00, "chiều"=14:00, "tối"=19:00. "trưa"=12:00.',
    'type rules: "gọi"/"call"→call, "nhắn"→message, "gặp"/"ghé"/"đến"/"xem nhà"→meeting, fallback→follow_up.',
    'location: trích nguyên văn cụm địa điểm nếu có. KHÔNG có → null + thêm "location" vào missingFields.',
    'summary: 1 câu ≤120 ký tự mô tả việc cần làm.',
    '',
    'missingFields: liệt kê field thiếu trong ["date","time","location"] để FE prompt user điền tiếp.',
    'confidence: > 0.7 khi date+time+intent rõ, 0.4-0.7 khi 1-2 field có, < 0.4 khi mơ hồ.',
    '',
    'CHỈ trả hasIntent=false khi note hoàn toàn KHÔNG liên quan hẹn (vd "khách thích nhà 3pn", "đã gửi báo giá").',
    'Khi hasIntent=false → tất cả field null/empty array, confidence=0.',
  ].join('\n');

  const userPrompt = `<note>\n${escapeXmlBoundary(input.text)}\n</note>\nReturn JSON only.`;

  let raw: string;
  try {
    raw = await generateText(currentConfig.provider, apiKey, currentConfig.model, system, userPrompt);
  } catch (err: unknown) {
    // AI fail (429 quota, timeout, network) → fallback to rule-based parser
    const msg = err instanceof Error ? err.message : String(err);
    const is429 = msg.includes('429');
    if (fallback.hasIntent) {
      logger.warn(`[ai-parse] AI failed (${is429 ? 'quota/rate-limit 429' : msg}) — using rule-based fallback`);
      return { ...fallback, source: 'fallback' };
    }
    // Không fallback được nữa → rethrow để FE biết là AI fail
    throw new Error(is429 ? 'AI hết quota (429) — vui lòng đợi reset hoặc đổi provider' : msg);
  }

  // Strip code fences if model wrapped JSON in ```json ... ```
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  let parsed: Partial<ParsedAppointment> & { hasIntent?: boolean; missingFields?: string[]; location?: string | null };
  try {
    parsed = JSON.parse(cleaned) as typeof parsed;
  } catch {
    // AI trả response không parse được → fallback
    if (fallback.hasIntent) {
      logger.warn('[ai-parse] AI returned unparseable JSON — using rule-based fallback');
      return { ...fallback, source: 'fallback' };
    }
    return null;
  }

  const hasIntent = !!parsed.hasIntent;
  if (!hasIntent) {
    // AI says no intent — nhưng rule-based có thể detect ra → ưu tiên fallback nếu nó tự tin
    if (fallback.hasIntent && fallback.confidence >= 0.5) {
      logger.info('[ai-parse] AI says no intent but rule-based detected → using fallback');
      return { ...fallback, source: 'fallback' };
    }
    return {
      date: null, time: null, type: null, location: null,
      summary: '', hasIntent: false, missingFields: [], confidence: 0,
    };
  }

  const confidence = Number.isFinite(parsed.confidence) ? Math.max(0, Math.min(1, parsed.confidence as number)) : 0.4;
  const validType = parsed.type && ['call', 'message', 'meeting', 'follow_up'].includes(parsed.type) ? parsed.type : null;
  const dateOk = parsed.date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date);
  const timeOk = parsed.time && /^\d{2}:\d{2}$/.test(parsed.time);
  const location = parsed.location ? String(parsed.location).slice(0, 200) : null;

  const missing: string[] = Array.isArray(parsed.missingFields) ? parsed.missingFields.filter((f: string) => ['date', 'time', 'location'].includes(f)) : [];
  // Sanity: đảm bảo missing đúng với data
  if (!dateOk && !missing.includes('date')) missing.push('date');
  if (!timeOk && !missing.includes('time')) missing.push('time');
  if (!location && !missing.includes('location')) missing.push('location');

  return {
    date: dateOk ? parsed.date! : null,
    time: timeOk ? parsed.time! : null,
    type: validType,
    location,
    summary: (parsed.summary || '').slice(0, 200),
    hasIntent: true,
    missingFields: missing,
    confidence,
    source: 'ai',
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * AI Format Rich Text (2026-05-21) — anh paste 1 đoạn raw text (vd giới thiệu
 * dự án bất động sản) → AI return {text, styles[]} format Zalo (bold/italic/
 * color/size). Sale chỉ việc bấm gửi → KH nhận tin sinh động.
 * ────────────────────────────────────────────────────────────────────────── */
export interface ZaloRichStyle { st: string; start: number; len: number }
export interface AiFormatResult { text: string; styles: ZaloRichStyle[]; source: 'ai' | 'fallback' }

// 2026-05-21 v4 fix: switch từ offset-based sang phrase-based. AI bị off-by-one khi
// đếm character với tiếng Việt diacritics + bullets. Format mới: AI trả chuỗi cần
// highlight, BE tự indexOf để tính offset chính xác → robust 100%.
const AI_FORMAT_SYSTEM_PROMPT = `Bạn là chuyên gia format tin nhắn bán hàng tiếng Việt cho Zalo. Nhận 1 đoạn text → trả JSON {"ranges": [...]} liệt kê các chuỗi cần highlight.

OUTPUT SCHEMA:
{
  "ranges": [
    {"phrase": "chuỗi cần highlight", "styles": ["b", "c_db342e"]},
    ...
  ]
}

QUY TẮC:
1. "phrase" PHẢI là chuỗi GIỐNG NGUYÊN VĂN xuất hiện trong input (case-sensitive, đầy đủ dấu tiếng Việt). KHÔNG sửa, KHÔNG bỏ ký tự, KHÔNG thêm khoảng trắng thừa.
2. "styles" là array các style code áp cho phrase đó.
3. Mỗi phrase chỉ apply 1 lần (lần xuất hiện đầu tiên trong text). Nếu cần highlight 2 chỗ giống nhau → list 2 lần.
4. KHÔNG wrap JSON trong markdown. Output JSON thuần.

STYLE CODES:
- "b" = đậm | "i" = nghiêng | "u" = gạch chân | "s" = gạch ngang
- "c_db342e" = đỏ | "c_f27806" = cam | "c_15a85f" = xanh lá | "c_2962ff" = xanh dương

NGUYÊN TẮC FORMAT (chọn lọc, không bôi quá nhiều):
- Tên sản phẩm / dòng đầu nổi bật → ["b", "c_db342e"]
- Số tiền / % giảm / giá → ["b", "c_db342e"]
- Địa chỉ / vị trí → ["b", "c_f27806"]
- Thời gian / deadline / khoảng cách phút → ["b", "c_db342e"]
- USP / lợi ích chính → ["b", "c_15a85f"]
- SĐT / hotline → ["b", "c_2962ff"]
- Highlight quan trọng KHÁC → "b" only

MAX 15 ranges per response. Chọn lọc highlight quan trọng nhất. KHÔNG bôi bullet "- " / "+ ".

VÍ DỤ INPUT:
"- Dự án Sunshine City tọa lạc tại Q.7\\n- Giá từ 2.5 tỷ (giảm 200tr)\\n- Hotline: 0901-123-456"

VÍ DỤ OUTPUT:
{"ranges":[
  {"phrase":"Sunshine City","styles":["b","c_db342e"]},
  {"phrase":"Q.7","styles":["b","c_f27806"]},
  {"phrase":"2.5 tỷ","styles":["b","c_db342e"]},
  {"phrase":"giảm 200tr","styles":["b","c_db342e"]},
  {"phrase":"0901-123-456","styles":["b","c_2962ff"]}
]}`;

function isValidStyleCode(st: string): boolean {
  return /^(b|i|u|s|c_[0-9a-fA-F]{6}|f_\d{1,3}|lst_[12])$/.test(st);
}

/**
 * 2026-05-21 v4: Convert AI response ranges (phrase-based) → Zalo styles (offset-based).
 * Robust với Vietnamese diacritics — KHÔNG dùng AI offset, dùng JS String.indexOf chuẩn.
 *
 * AI return: [{phrase: "Sunshine City", styles: ["b", "c_db342e"]}, ...]
 * Convert: text.indexOf(phrase) → start. phrase.length → len.
 *
 * Edge cases:
 * - phrase không tìm thấy trong text → bỏ qua (AI hallucinate phrase không tồn tại)
 * - Cùng phrase xuất hiện 2 lần trong AI list → highlight 2 chỗ (first + next after first)
 */
function rangesToStyles(text: string, rangesRaw: unknown): ZaloRichStyle[] {
  if (!Array.isArray(rangesRaw)) return [];
  const styles: ZaloRichStyle[] = [];
  // Track lần xuất hiện đã dùng để hỗ trợ phrase duplicate (highlight 2 chỗ).
  const usedOffsets = new Map<string, number>(); // phrase → next searchFrom

  for (const r of rangesRaw) {
    if (!r || typeof r !== 'object') continue;
    const phrase = String((r as { phrase: unknown }).phrase || '').trim();
    const styleCodes = (r as { styles: unknown }).styles;
    if (!phrase || !Array.isArray(styleCodes)) continue;

    const searchFrom = usedOffsets.get(phrase) ?? 0;
    const idx = text.indexOf(phrase, searchFrom);
    if (idx < 0) continue; // phrase không tồn tại trong text → skip (AI hallucinated)
    usedOffsets.set(phrase, idx + phrase.length); // lần sau search sau range này

    const len = phrase.length;
    for (const code of styleCodes) {
      const st = String(code || '');
      if (!isValidStyleCode(st)) continue;
      styles.push({ st, start: idx, len });
    }
  }
  return styles;
}

export async function aiFormatRichText(input: { orgId: string; rawText: string }): Promise<AiFormatResult> {
  const text = (input.rawText || '').toString();
  if (!text.trim()) return { text, styles: [], source: 'fallback' };

  const currentConfig = await getAiConfig(input.orgId);
  if (!currentConfig.enabled) return { text, styles: [], source: 'fallback' };

  // Quota check (cùng counter với các AI task khác)
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const usedToday = await prisma.aiSuggestion.count({ where: { orgId: input.orgId, createdAt: { gte: startOfDay } } });
  if (usedToday >= currentConfig.maxDaily) throw new Error('AI daily quota exceeded');

  const apiKey = await getProviderApiKey(input.orgId, currentConfig.provider);
  if (!apiKey) return { text, styles: [], source: 'fallback' };

  try {
    // 2026-05-21 fix: cap đủ cho JSON output dài (text + nhiều style overlap per range).
    // Test với đoạn dự án 800 chars input → Gemini muốn trả ~7900 chars JSON ≈ 5000 tokens.
    // Set 8000 = sát limit Gemini 2.5 Flash (8192) + buffer. Nếu vẫn cap → cần shrink prompt.
    const raw = await generateText(currentConfig.provider, apiKey, currentConfig.model, AI_FORMAT_SYSTEM_PROMPT, text, 8000);

    let parsed: { ranges?: unknown } | null = null;
    try {
      // Strip robust: bỏ ```json/```js/``` wrapper + BOM + leading text trước `{`.
      let cleaned = raw.replace(/^﻿/, '').trim();
      cleaned = cleaned.replace(/^```(?:json|javascript|js)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
      if (!cleaned.startsWith('{')) {
        const firstBrace = cleaned.indexOf('{');
        if (firstBrace > 0) cleaned = cleaned.slice(firstBrace);
      }
      parsed = JSON.parse(cleaned);
    } catch (e) {
      logger.warn(`[ai-format-rich] JSON parse fail (len=${raw.length}): ${raw.slice(0, 300)}... [end:${raw.slice(-100)}]`);
      return { text, styles: [], source: 'fallback' };
    }
    // v4: phrase-based → BE tự indexOf → offsets chính xác 100%
    const styles = rangesToStyles(text, parsed?.ranges);

    // Save vào aiSuggestion để track quota
    await saveSuggestion({
      orgId: input.orgId,
      conversationId: 'system',          // không gắn vào conv cụ thể
      type: 'reply_draft',                // reuse type để tránh schema migration
      content: JSON.stringify({ kind: 'format_rich', styles }),
      confidence: 0.85,
    }).catch(() => {});

    return { text, styles, source: 'ai' };
  } catch (err) {
    logger.warn('[ai-format-rich] AI call failed:', err);
    return { text, styles: [], source: 'fallback' };
  }
}
