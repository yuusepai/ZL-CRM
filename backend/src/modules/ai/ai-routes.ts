// Đã sửa bởi TAKI Academy (09/2026): thêm tính năng AI trả lời tự động. Xem NGUON-GOC.md.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authMiddleware } from '../auth/auth-middleware.js';
import { requireRole } from '../auth/role-middleware.js';
import { requireZaloAccess } from '../zalo/zalo-access-middleware.js';
import {
  getAiConfig, getAiUsage, updateAiConfig, generateAiOutput, aiFormatRichText,
  listProvidersForOrg, setProviderApiKey, getProviderApiKey, testAiConnection,
  getAgentConfig, updateAgentConfig, type AgentConfigFields,
} from './ai-service.js';
import { buildDailyBriefSnapshot, askDailyBrief } from './daily-brief-service.js';
import { invalidateRetrievalCache } from './retrieval.js';
import { getAvailableProviders, getProviderConfig } from './provider-registry.js';
import { invalidateProviderModelCache, listProviderModels } from './provider-models.js';
import { logger } from '../../shared/utils/logger.js';
import { prisma } from '../../shared/database/prisma-client.js';

async function assertConversationReadAccess(request: FastifyRequest, reply: FastifyReply, conversationId: string) {
  const user = request.user!;
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, orgId: user.orgId },
    select: { id: true, zaloAccountId: true },
  });
  if (!conversation) {
    reply.status(404).send({ error: 'Conversation not found' });
    return null;
  }
  if (['owner', 'admin'].includes(user.role)) return conversation;

  const access = await prisma.zaloAccountAccess.findFirst({
    where: { zaloAccountId: conversation.zaloAccountId, userId: user.id },
    select: { permission: true },
  });
  if (!access) {
    reply.status(403).send({ error: 'Không có quyền truy cập tài khoản Zalo này' });
    return null;
  }
  return conversation;
}

function getStatusFromError(err: unknown, fallback: string) {
  const message = err instanceof Error ? err.message : fallback;
  /* Model free hay bị treo: cắt timeout của mình thành câu tiếng Việt thay vì
   * "This operation was aborted", kèm gợi ý việc cần làm. */
  if (/aborted|abort|timeout|timed out/i.test(message)) {
    return { message: 'Model không phản hồi trong 60 giây. Bấm lại hoặc chọn model khác trong Cấu hình AI.', status: 504 };
  }
  /* Lỗi từ provider (rỗng nội dung, 429, sai key) cần hiện nguyên văn cho người
   * dùng: đó là thông tin duy nhất giúp họ đổi model hoặc tăng ngân sách token. */
  const providerFailure = /empty content|Provider returned error|status 4\d\d|status 5\d\d|rate.?limit|rate.?limit exceeded|free-models-per-day|Unauthorized|invalid.?api.?key|Claude CLI|Claude Code CLI/i.test(message);
  if (providerFailure) return { message, status: 502 };

  const status = message.includes('quota exceeded') ? 429 : message.includes('not found') ? 404 : message.includes('disabled') || message.includes('configured') ? 400 : 500;
  return { message, status };
}

function sendHandledError(reply: FastifyReply, err: unknown, fallback: string) {
  const handled = getStatusFromError(err, fallback);
  /* 502 = lỗi phía provider, giữ nguyên văn; 500 = lỗi nội bộ, không lộ chi tiết. */
  const safeMessage = handled.status === 500 ? fallback : handled.message;
  return reply.status(handled.status).send({ error: safeMessage });
}


export async function aiRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authMiddleware);

  /* Returns available AI providers + their models (based on .env config) */
  app.get('/api/v1/ai/providers', async (request: FastifyRequest) => {
    return listProvidersForOrg(request.user!.orgId);
  });

  /* Model mà provider báo về cho key hiện tại — danh sách thật, không phải id đoán sẵn. */
  app.get('/api/v1/ai/providers/:provider/models', async (request: FastifyRequest, reply: FastifyReply) => {
    const { provider } = request.params as { provider: string };
    const def = getProviderConfig(provider);
    if (!def) return reply.status(404).send({ error: 'Provider không tồn tại' });

    /* claude-cli chạy bằng gói cước đã đăng nhập trên máy chủ: không có API key để hỏi. */
    if (provider === 'claude-cli') {
      return { models: def.models, source: 'static', keyMissing: false, keySource: null, cliDisabled: !def.authToken };
    }

    const providers = await listProvidersForOrg(request.user!.orgId);
    const keySource = providers.find((item) => item.id === provider)?.keySource ?? null;

    /* Catalogue OpenRouter đọc được không cần key, nên vẫn liệt kê được trước khi dán key. */
    const apiKey = await getProviderApiKey(request.user!.orgId, provider);
    if (!apiKey && provider !== 'openrouter') return { models: def.models, source: 'static', keyMissing: true, keySource };

    try {
      const models = await listProviderModels(provider, apiKey, def.baseUrl);
      return {
        models: models.length > 0 ? models : def.models,
        source: models.length > 0 ? 'live' : 'static',
        keyMissing: !apiKey,
        keySource,
      };
    } catch (err) {
      logger.warn(`[ai] Không liệt kê được model của ${provider}:`, err);
      return reply.status(502).send({
        error: `Không lấy được danh sách model từ ${def.name}. Kiểm tra key và kết nối mạng của máy chủ.`,
      });
    }
  });

  /* Gọi thử một lượt thật để biết key có dùng được và model có trả lời không. */
  app.post('/api/v1/ai/test', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { provider, model } = (request.body ?? {}) as { provider?: string; model?: string };
    const currentConfig = await getAiConfig(request.user!.orgId);
    const targetProvider = provider ?? currentConfig.provider;
    const targetModel = model ?? currentConfig.model;

    try {
      return await testAiConnection(request.user!.orgId, targetProvider, targetModel);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Không gọi được provider';
      logger.warn(`[ai] Test kết nối ${targetProvider}/${targetModel} thất bại:`, message);
      return reply.status(502).send({ ok: false, provider: targetProvider, model: targetModel, error: message });
    }
  });

  /* Dán / xoá API key của provider ngay trong UI. Key lưu theo org và ưu tiên hơn env. */
  app.put('/api/v1/ai/keys/:provider', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { provider } = request.params as { provider: string };
    const { apiKey } = (request.body ?? {}) as { apiKey?: string };
    if (!getProviderConfig(provider)) return reply.status(404).send({ error: 'Provider không tồn tại' });
    if (provider === 'claude-cli') {
      return reply.status(400).send({
        error: 'Provider claude-cli không dùng API key. Bật bằng biến môi trường CLAUDE_CLI_ENABLED=1 trên máy chủ và đăng nhập `claude /login`.',
      });
    }
    const key = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!key) return reply.status(400).send({ error: 'Key rỗng' });
    if (key.length < 8) return reply.status(400).send({ error: 'Key quá ngắn' });
    if (key.length > 400) return reply.status(400).send({ error: 'Key quá dài' });

    await setProviderApiKey(request.user!.orgId, provider, key);
    invalidateProviderModelCache(provider);
    const providers = await listProvidersForOrg(request.user!.orgId);
    return providers.find((item) => item.id === provider) ?? null;
  });

  app.delete('/api/v1/ai/keys/:provider', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { provider } = request.params as { provider: string };
    if (!getProviderConfig(provider)) return reply.status(404).send({ error: 'Provider không tồn tại' });
    if (provider === 'claude-cli') {
      return reply.status(400).send({ error: 'Provider claude-cli không dùng API key nên không có key để xoá.' });
    }
    await setProviderApiKey(request.user!.orgId, provider, null);
    invalidateProviderModelCache(provider);
    const providers = await listProvidersForOrg(request.user!.orgId);
    return providers.find((item) => item.id === provider) ?? null;
  });

  app.get('/api/v1/ai/config', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await getAiConfig(request.user!.orgId);
    } catch (err) {
      logger.error('[ai] Get config error:', err);
      return reply.status(500).send({ error: 'Failed to fetch AI config' });
    }
  });

  app.put('/api/v1/ai/config', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = request.body as { provider?: unknown; model?: unknown; suggestModel?: unknown; maxDaily?: unknown; enabled?: unknown };
      if (body.provider !== undefined && (typeof body.provider !== 'string' || !getProviderConfig(body.provider))) {
        return reply.status(400).send({ error: 'Provider không tồn tại' });
      }
      if (body.model !== undefined && (typeof body.model !== 'string' || body.model.trim() === '')) {
        return reply.status(400).send({ error: 'Model phải là một id dạng chuỗi, ví dụ "openrouter/free"' });
      }
      /* null/rỗng = dùng chung `model`; có chuỗi thì phải là id hợp lệ. */
      if (body.suggestModel !== undefined && body.suggestModel !== null
        && (typeof body.suggestModel !== 'string')) {
        return reply.status(400).send({ error: 'suggestModel phải là id model hoặc null' });
      }
      if (body.maxDaily !== undefined && (typeof body.maxDaily !== 'number' || body.maxDaily < 1)) {
        return reply.status(400).send({ error: 'maxDaily must be at least 1' });
      }
      return await updateAiConfig(request.user!.orgId, body as { provider?: string; model?: string; suggestModel?: string | null; maxDaily?: number; enabled?: boolean });
    } catch (err) {
      logger.error('[ai] Update config error:', err);
      return reply.status(500).send({ error: 'Failed to update AI config' });
    }
  });

  /* Tuỳ chỉnh Agent gợi ý: hướng dẫn riêng, temperature, ngân sách token,
   * số tin ngữ cảnh và lượng dữ kiện mỗi lượt. Đọc mở cho mọi role (trang chỉ
   * hiện với admin), ghi cần owner/admin. */
  app.get('/api/v1/ai/agent-config', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await getAgentConfig(request.user!.orgId);
    } catch (err) {
      logger.error('[ai] Get agent config error:', err);
      return reply.status(500).send({ error: 'Failed to fetch agent config' });
    }
  });

  app.put('/api/v1/ai/agent-config', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = (request.body ?? {}) as Partial<AgentConfigFields>;
      const result = await updateAgentConfig(request.user!.orgId, body);
      invalidateRetrievalCache(request.user!.orgId);
      return result;
    } catch (err) {
      logger.error('[ai] Update agent config error:', err);
      return reply.status(500).send({ error: 'Failed to update agent config' });
    }
  });

  app.get('/api/v1/ai/usage', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await getAiUsage(request.user!.orgId);
    } catch (err) {
      logger.error('[ai] Usage error:', err);
      return reply.status(500).send({ error: 'Failed to fetch AI usage' });
    }
  });

  app.post('/api/v1/ai/suggest', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = request.body as { conversationId?: string; messageId?: string };
      if (!body.conversationId) return reply.status(400).send({ error: 'conversationId is required' });
      const access = await assertConversationReadAccess(request, reply, body.conversationId);
      if (!access) return;
      return await generateAiOutput({ orgId: request.user!.orgId, conversationId: body.conversationId, messageId: body.messageId, type: 'reply_draft' });
    } catch (err) {
      logger.error('[ai] Suggest error:', err);
      return sendHandledError(reply, err, 'Failed to generate AI suggestion');
    }
  });

  app.post('/api/v1/ai/summarize/:id', { preHandler: requireZaloAccess('read') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { id } = request.params as { id: string };
      return await generateAiOutput({ orgId: request.user!.orgId, conversationId: id, type: 'summary' });
    } catch (err) {
      logger.error('[ai] Summary error:', err);
      return sendHandledError(reply, err, 'Failed to summarize conversation');
    }
  });

  app.post('/api/v1/ai/sentiment/:id', { preHandler: requireZaloAccess('read') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { id } = request.params as { id: string };
      return await generateAiOutput({ orgId: request.user!.orgId, conversationId: id, type: 'sentiment' });
    } catch (err) {
      logger.error('[ai] Sentiment error:', err);
      return sendHandledError(reply, err, 'Failed to analyze sentiment');
    }
  });

  /* ── Popup "Tình trạng khách hàng hôm nay" ──────────────────────────────
   * snapshot: số liệu thuần SQL, hiện ngay khi mở popup, KHÔNG gọi AI.
   * ask:      snapshot + câu hỏi tự do → AI trả lời.
   * Cả hai đã lọc theo nick Zalo user được xem (nick riêng tư của người khác
   * bị loại kể cả với owner/admin) — xem daily-brief-service.ts.
   */
  app.get('/api/v1/ai/daily-brief/snapshot', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await buildDailyBriefSnapshot(request.user!);
    } catch (err) {
      logger.error('[ai] Daily brief snapshot error:', err);
      return reply.status(500).send({ error: 'Không lấy được tình trạng khách hàng hôm nay' });
    }
  });

  app.post('/api/v1/ai/daily-brief/ask', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = (request.body ?? {}) as { question?: string };
      return await askDailyBrief({ user: request.user!, question: body.question });
    } catch (err) {
      logger.error('[ai] Daily brief ask error:', err);
      const message = err instanceof Error ? err.message : '';
      // Lỗi do người dùng (hỏi quá nhanh / quá dài / AI tắt / thiếu khoá) trả 400
      // kèm nguyên văn để popup hiện được lý do; lỗi khác giấu chi tiết.
      if (/quá nhanh|quá dài|đang tắt|Chưa cấu hình/.test(message)) {
        return reply.status(400).send({ error: message });
      }
      return sendHandledError(reply, err, 'Không hỏi được AI về tình trạng khách hàng');
    }
  });

  // ── POST /ai/format-rich ─ AI auto-format text → Zalo styles. 2026-05-21 ─
  // Body: { text: string }  → Response: { text, styles[], source: 'ai'|'fallback' }
  // source='fallback' khi AI tắt, hết quota, hoặc parse fail — FE gửi tin plain.
  app.post('/api/v1/ai/format-rich', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = request.body as { text?: string };
      if (!body?.text?.trim()) return reply.status(400).send({ error: 'text is required' });
      if (body.text.length > 3000) return reply.status(400).send({ error: 'Đoạn text quá dài (tối đa 3000 ký tự)' });
      return await aiFormatRichText({ orgId: request.user!.orgId, rawText: body.text });
    } catch (err) {
      logger.error('[ai] Format-rich error:', err);
      return sendHandledError(reply, err, 'Không format được tin bằng AI');
    }
  });
}
