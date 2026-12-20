/**
 * routes.ts — API cho tính năng trả lời tự động theo ngữ cảnh.
 *
 * Không có route nào ở đây gửi tin cho khách. Nhân viên bấm "Dùng" thì FE chèn
 * nội dung vào ô soạn tin và gửi qua route chat sẵn có — người chịu trách nhiệm
 * vẫn là người bấm gửi.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../../../shared/database/prisma-client.js';
import { logger } from '../../../shared/utils/logger.js';
import { authMiddleware } from '../../auth/auth-middleware.js';
import { requireRole } from '../../auth/role-middleware.js';
import {
  getAutoReplyConfig, updateAutoReplyConfig, validateConfigInput,
  type AutoReplyConfigInput,
} from './config-service.js';
import { generateDraftForMessage, expireStaleDrafts } from './draft-service.js';
import { invalidateDirectConfigCache, cancelAllDirectJobs } from './direct-service.js';
import { invalidateRetrievalCache } from '../retrieval.js';

const SKIP_LABELS: Record<string, string> = {
  disabled: 'Tính năng đang tắt',
  not_direct_chat: 'Chỉ áp dụng cho chat 1-1',
  not_text: 'Tin cuối của khách không phải dạng chữ',
  empty_text: 'Tin cuối của khách không có nội dung chữ',
  account_not_allowed: 'Nick này không nằm trong danh sách áp dụng',
  account_private: 'Nick đang bật Riêng tư nên không soạn nháp',
  outside_hours: 'Ngoài khung giờ đã đặt',
  blocked_keyword: 'Tin có từ khoá cần người thật xử lý',
  too_soon: 'Vừa soạn nháp cho hội thoại này',
  staff_just_replied: 'Nhân viên vừa trả lời khách',
  daily_cap: 'Đã chạm trần số nháp trong ngày',
  ai_disabled: 'AI đang tắt cho tổ chức này',
  no_provider_key: 'Chưa cấu hình khoá cho nhà cung cấp AI',
};

export async function autoReplyRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authMiddleware);

  /* ── Cấu hình ─────────────────────────────────────────────────────────── */

  app.get('/api/v1/auto-reply/config', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await getAutoReplyConfig(request.user!.orgId);
    } catch (err) {
      logger.error('[auto-reply] đọc cấu hình lỗi:', err);
      return reply.status(500).send({ error: 'Không đọc được cấu hình trả lời tự động' });
    }
  });

  app.put('/api/v1/auto-reply/config', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = (request.body ?? {}) as AutoReplyConfigInput;
      const invalid = validateConfigInput(body);
      if (invalid) return reply.status(400).send({ error: invalid });
      const saved = await updateAutoReplyConfig(request.user!.orgId, body);
      invalidateDirectConfigCache(request.user!.orgId);
      if (body.directEnabled === false) cancelAllDirectJobs();
      return saved;
    } catch (err) {
      logger.error('[auto-reply] lưu cấu hình lỗi:', err);
      return reply.status(500).send({ error: 'Không lưu được cấu hình' });
    }
  });

  /* ── AI tự gửi chat 1-1 ────────────────────────────────────────────────── */

  app.get('/api/v1/auto-reply/direct/overview', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const orgId = request.user!.orgId;
      const vn = new Date(Date.now() + 7 * 3600_000);
      const dayStart = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate()) - 7 * 3600_000);
      const [grouped, hourSent, recent, rules] = await Promise.all([
        prisma.directAutoReplyLog.groupBy({ by: ['decision'], where: { orgId, createdAt: { gte: dayStart } }, _count: true }),
        prisma.directAutoReplyLog.count({ where: { orgId, decision: 'sent', createdAt: { gte: new Date(Date.now() - 3_600_000) } } }),
        prisma.directAutoReplyLog.findMany({
          where: { orgId, decision: { in: ['sent', 'held', 'failed'] } },
          orderBy: { createdAt: 'desc' }, take: 40,
          select: { id: true, conversationId: true, decision: true, reason: true, content: true, latencyMs: true, createdAt: true },
        }),
        prisma.directAutoReplyRule.groupBy({ by: ['enabled'], where: { orgId }, _count: true }),
      ]);
      const convs = await prisma.conversation.findMany({
        where: { id: { in: [...new Set(recent.map((r) => r.conversationId))] } },
        select: { id: true, contact: { select: { fullName: true, crmName: true } } },
      });
      const nameOf = new Map(convs.map((c) => [c.id, c.contact?.crmName || c.contact?.fullName || 'Khách']));
      const count = (d: string) => grouped.find((g) => g.decision === d)?._count ?? 0;
      return {
        today: { sent: count('sent'), held: count('held'), failed: count('failed'), skipped: count('skipped') },
        sentLastHour: hourSent,
        rulesOn: rules.find((r) => r.enabled)?._count ?? 0,
        rulesOff: rules.find((r) => !r.enabled)?._count ?? 0,
        recent: recent.map((r) => ({ ...r, contactName: nameOf.get(r.conversationId) || 'Khách' })),
      };
    } catch (err) {
      logger.error('[direct-reply] đọc tổng quan lỗi:', err);
      return reply.status(500).send({ error: 'Không đọc được tổng quan' });
    }
  });

  /** Danh sách chat 1-1 kèm trạng thái bật/tắt riêng, để chọn khách nào cho AI tự gửi. */
  app.get('/api/v1/auto-reply/direct/conversations', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const orgId = request.user!.orgId;
      const { q = '', onlyRules = '' } = request.query as { q?: string; onlyRules?: string };
      const cfg = await getAutoReplyConfig(orgId);
      const term = q.trim();
      const ruleRows = await prisma.directAutoReplyRule.findMany({ where: { orgId }, select: { conversationId: true, enabled: true } });
      const ruleOf = new Map(ruleRows.map((r) => [r.conversationId, r.enabled]));
      const where: Record<string, unknown> = { orgId, threadType: 'user' };
      if (onlyRules === '1') where.id = { in: ruleRows.map((r) => r.conversationId) };
      if (term) where.contact = { OR: [{ fullName: { contains: term, mode: 'insensitive' } }, { crmName: { contains: term, mode: 'insensitive' } }, { phone: { contains: term } }] };
      const rows = await prisma.conversation.findMany({
        where, orderBy: { lastMessageAt: 'desc' }, take: 60,
        select: { id: true, lastMessageAt: true, zaloAccount: { select: { displayName: true } }, contact: { select: { fullName: true, crmName: true } } },
      });
      return {
        mode: cfg.directMode,
        items: rows.map((c) => {
          const rule = ruleOf.has(c.id) ? ruleOf.get(c.id)! : null;
          return {
            conversationId: c.id,
            name: c.contact?.crmName || c.contact?.fullName || 'Khách',
            account: c.zaloAccount?.displayName || '',
            lastMessageAt: c.lastMessageAt,
            rule, // true = bật riêng, false = tắt riêng, null = theo chế độ chung
            effective: cfg.directMode === 'all' ? rule !== false : rule === true,
          };
        }),
      };
    } catch (err) {
      logger.error('[direct-reply] đọc danh sách lỗi:', err);
      return reply.status(500).send({ error: 'Không đọc được danh sách' });
    }
  });

  /** enabled: true | false = ghi đè riêng; null = bỏ ghi đè, theo chế độ chung. */
  app.put('/api/v1/auto-reply/direct/conversations/:id', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const orgId = request.user!.orgId;
      const { id } = request.params as { id: string };
      const { enabled } = (request.body ?? {}) as { enabled?: boolean | null };
      if (enabled !== null && typeof enabled !== 'boolean') return reply.status(400).send({ error: 'enabled phải là true, false hoặc null' });
      const conv = await prisma.conversation.findFirst({ where: { id, orgId, threadType: 'user' }, select: { id: true } });
      if (!conv) return reply.status(404).send({ error: 'Không tìm thấy chat riêng' });
      if (enabled === null) await prisma.directAutoReplyRule.deleteMany({ where: { conversationId: id } });
      else await prisma.directAutoReplyRule.upsert({
        where: { conversationId: id },
        create: { orgId, conversationId: id, enabled, updatedById: request.user!.id },
        update: { enabled, updatedById: request.user!.id },
      });
      return { conversationId: id, rule: enabled };
    } catch (err) {
      logger.error('[direct-reply] lưu quy tắc lỗi:', err);
      return reply.status(500).send({ error: 'Không lưu được' });
    }
  });

  /* ── Nháp ─────────────────────────────────────────────────────────────── */

  /** Nháp đang chờ của một hội thoại (FE gọi khi mở hội thoại). */
  app.get('/api/v1/auto-reply/drafts', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { conversationId } = request.query as { conversationId?: string };
      if (!conversationId) return reply.status(400).send({ error: 'Thiếu conversationId' });

      const orgId = request.user!.orgId;
      const conversation = await prisma.conversation.findFirst({
        where: { id: conversationId, orgId },
        select: { id: true },
      });
      if (!conversation) return reply.status(404).send({ error: 'Không tìm thấy hội thoại' });

      const config = await getAutoReplyConfig(orgId);
      await expireStaleDrafts(orgId, config.draftTtlMinutes);

      const draft = await prisma.autoReplyDraft.findFirst({
        where: { conversationId, state: 'pending' },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, content: true, rationale: true, playbookUsed: true,
          provider: true, model: true, createdAt: true,
        },
      });
      return { draft, enabled: config.enabled };
    } catch (err) {
      logger.error('[auto-reply] đọc nháp lỗi:', err);
      return reply.status(500).send({ error: 'Không đọc được nháp' });
    }
  });

  /** Đánh dấu nháp đã được dùng (nhân viên chèn vào ô soạn tin). */
  app.post('/api/v1/auto-reply/drafts/:id/use', async (request: FastifyRequest, reply: FastifyReply) => {
    return markDraft(request, reply, 'used');
  });

  /** Nhân viên bỏ nháp. */
  app.post('/api/v1/auto-reply/drafts/:id/dismiss', async (request: FastifyRequest, reply: FastifyReply) => {
    return markDraft(request, reply, 'dismissed');
  });

  async function markDraft(request: FastifyRequest, reply: FastifyReply, state: 'used' | 'dismissed') {
    try {
      const { id } = request.params as { id: string };
      const user = request.user!;
      const existing = await prisma.autoReplyDraft.findFirst({
        where: { id, orgId: user.orgId },
        select: { id: true, state: true },
      });
      if (!existing) return reply.status(404).send({ error: 'Không tìm thấy nháp' });

      const updated = await prisma.autoReplyDraft.update({
        where: { id },
        data: {
          state,
          usedByUserId: state === 'used' ? user.id : null,
          usedAt: state === 'used' ? new Date() : null,
        },
        select: { id: true, state: true },
      });
      return updated;
    } catch (err) {
      logger.error('[auto-reply] cập nhật nháp lỗi:', err);
      return reply.status(500).send({ error: 'Không cập nhật được nháp' });
    }
  }

  /** Soạn nháp ngay cho hội thoại đang mở, bỏ qua khung giờ và khoảng nghỉ.
   *  Dùng khi nhân viên muốn AI viết lại — vẫn giữ các chặn về quyền và từ khoá. */
  app.post('/api/v1/auto-reply/drafts/generate', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { conversationId } = (request.body ?? {}) as { conversationId?: string };
      if (!conversationId) return reply.status(400).send({ error: 'Thiếu conversationId' });

      const orgId = request.user!.orgId;
      const lastInbound = await prisma.message.findFirst({
        where: { conversationId, conversation: { orgId }, senderType: 'contact', isDeleted: false },
        orderBy: { sentAt: 'desc' },
        select: { id: true, content: true, contentType: true, conversation: { select: { contactId: true } } },
      });
      if (!lastInbound) return reply.status(400).send({ error: 'Hội thoại chưa có tin nào của khách' });

      const result = await generateDraftForMessage({
        orgId,
        conversationId,
        messageId: lastInbound.id,
        contactId: lastInbound.conversation.contactId,
        content: lastInbound.content ?? '',
        contentType: lastInbound.contentType,
        // Bấm tay thì bỏ qua khung giờ + khoảng nghỉ + chặn "nhân viên vừa trả lời",
        // vì chính nhân viên đang chủ động yêu cầu.
        ignoreTimingGates: true,
      });

      if (!result.created) {
        return reply.status(400).send({ error: SKIP_LABELS[result.reason] ?? 'Không soạn được nháp', reason: result.reason });
      }
      return result;
    } catch (err) {
      logger.error('[auto-reply] soạn nháp thủ công lỗi:', err);
      return reply.status(500).send({ error: 'Không soạn được nháp, thử lại sau' });
    }
  });

  /* ── Kho kịch bản bán hàng ────────────────────────────────────────────── */

  app.get('/api/v1/auto-reply/playbook', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await prisma.salesPlaybookEntry.findMany({
        where: { orgId: request.user!.orgId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, title: true, category: true, content: true, enabled: true, updatedAt: true,
          createdBy: { select: { fullName: true } },
        },
      });
    } catch (err) {
      logger.error('[auto-reply] đọc kịch bản lỗi:', err);
      return reply.status(500).send({ error: 'Không đọc được kho kịch bản' });
    }
  });

  type PlaybookBody = { title?: string; category?: string | null; content?: string; enabled?: boolean };

  function validatePlaybook(body: PlaybookBody, requireAll: boolean): string | null {
    if (requireAll || body.title !== undefined) {
      if (!body.title?.trim()) return 'Thiếu tiêu đề';
      if (body.title.length > 1000) return 'Tiêu đề tối đa 1000 ký tự';
    }
    if (requireAll || body.content !== undefined) {
      if (!body.content?.trim()) return 'Thiếu nội dung';
      if (body.content.length > 20000) return 'Nội dung tối đa 20000 ký tự';
    }
    return null;
  }

  app.post('/api/v1/auto-reply/playbook', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = (request.body ?? {}) as PlaybookBody;
      const invalid = validatePlaybook(body, true);
      if (invalid) return reply.status(400).send({ error: invalid });

      const created = await prisma.salesPlaybookEntry.create({
        data: {
          orgId: request.user!.orgId,
          title: body.title!.trim(),
          category: body.category?.trim() || null,
          content: body.content!.trim(),
          enabled: body.enabled ?? true,
          createdById: request.user!.id,
        },
        select: { id: true, title: true, category: true, content: true, enabled: true },
      });
      invalidateRetrievalCache(request.user!.orgId);
      return created;
    } catch (err) {
      logger.error('[auto-reply] tạo kịch bản lỗi:', err);
      return reply.status(500).send({ error: 'Không tạo được mục kịch bản' });
    }
  });

  app.put('/api/v1/auto-reply/playbook/:id', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as PlaybookBody;
      const invalid = validatePlaybook(body, false);
      if (invalid) return reply.status(400).send({ error: invalid });

      const existing = await prisma.salesPlaybookEntry.findFirst({
        where: { id, orgId: request.user!.orgId },
        select: { id: true },
      });
      if (!existing) return reply.status(404).send({ error: 'Không tìm thấy mục kịch bản' });

      const updated = await prisma.salesPlaybookEntry.update({
        where: { id },
        data: {
          title: body.title?.trim(),
          category: body.category === undefined ? undefined : (body.category?.trim() || null),
          content: body.content?.trim(),
          enabled: body.enabled,
        },
        select: { id: true, title: true, category: true, content: true, enabled: true },
      });
      invalidateRetrievalCache(request.user!.orgId);
      return updated;
    } catch (err) {
      logger.error('[auto-reply] sửa kịch bản lỗi:', err);
      return reply.status(500).send({ error: 'Không sửa được mục kịch bản' });
    }
  });

  app.delete('/api/v1/auto-reply/playbook/:id', { preHandler: requireRole('owner', 'admin') }, async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { id } = request.params as { id: string };
      const existing = await prisma.salesPlaybookEntry.findFirst({
        where: { id, orgId: request.user!.orgId },
        select: { id: true },
      });
      if (!existing) return reply.status(404).send({ error: 'Không tìm thấy mục kịch bản' });
      await prisma.salesPlaybookEntry.delete({ where: { id } });
      invalidateRetrievalCache(request.user!.orgId);
      return { ok: true };
    } catch (err) {
      logger.error('[auto-reply] xoá kịch bản lỗi:', err);
      return reply.status(500).send({ error: 'Không xoá được mục kịch bản' });
    }
  });

  /* ── Thống kê nhẹ cho trang cài đặt ───────────────────────────────────── */

  app.get('/api/v1/auto-reply/stats', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const orgId = request.user!.orgId;
      const since = new Date(Date.now() - 7 * 86400000);
      const rows = await prisma.autoReplyDraft.groupBy({
        by: ['state'],
        where: { orgId, createdAt: { gte: since } },
        _count: { _all: true },
      });
      const byState = Object.fromEntries(rows.map((r) => [r.state, r._count._all]));
      const total = rows.reduce((sum, r) => sum + r._count._all, 0);
      const used = byState.used ?? 0;
      return {
        days: 7,
        total,
        used,
        dismissed: byState.dismissed ?? 0,
        pending: byState.pending ?? 0,
        usedRate: total > 0 ? Math.round((used / total) * 100) : 0,
      };
    } catch (err) {
      logger.error('[auto-reply] thống kê lỗi:', err);
      return reply.status(500).send({ error: 'Không đọc được thống kê' });
    }
  });
}
