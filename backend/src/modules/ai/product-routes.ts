/**
 * product-routes.ts — CRUD bảng giá sản phẩm cho AI gợi ý.
 *
 * Đây là nguồn duy nhất cho mọi con số giá mà AI được phép nêu. Mọi thay đổi
 * xoá cache retrieval của org để lần gọi AI kế tiếp thấy dữ liệu mới.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { prisma } from '../../shared/database/prisma-client.js';
import { logger } from '../../shared/utils/logger.js';
import { authMiddleware } from '../auth/auth-middleware.js';
import { requireRole } from '../auth/role-middleware.js';
import { invalidateRetrievalCache } from './retrieval.js';
import { parseCatalog, type ParsedCatalog } from './catalog-import.js';
import { applyCatalog } from './catalog-apply.js';

const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
const PREVIEW_ROWS = 5;

type ProductBody = {
  name?: string;
  description?: string | null;
  price?: number | null;
  priceNote?: string | null;
  unit?: string | null;
  category?: string | null;
  enabled?: boolean;
};

/* Cột price là Int4 của Postgres: vượt trần này Prisma ném lỗi và người dùng chỉ
   thấy thông báo chung, nên chặn ngay ở tầng kiểm dữ liệu. */
const PRICE_MAX = 2_147_483_647;
const DUPLICATE_NAME = 'Đã có sản phẩm cùng tên. Sửa sản phẩm đó hoặc đổi tên khác.';

function validate(body: ProductBody, requireName: boolean): string | null {
  if (requireName && !body.name?.trim()) return 'Thiếu tên sản phẩm';
  if (body.name !== undefined && !body.name.trim()) return 'Tên sản phẩm không được rỗng';
  if (body.price != null && (!Number.isInteger(body.price) || body.price < 0)) return 'Giá phải là số nguyên không âm (đồng)';
  if (body.price != null && body.price > PRICE_MAX) return `Giá tối đa là ${PRICE_MAX.toLocaleString('vi-VN')}đ`;
  return null;
}

const select = {
  id: true, name: true, description: true, price: true, priceNote: true,
  unit: true, category: true, enabled: true, createdAt: true, updatedAt: true,
} as const;

export async function productRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authMiddleware);

  /**
   * Nhập bảng giá + kịch bản từ CSV/XLSX.
   * `?mode=apply` mới ghi vào DB; mặc định chỉ trả về bản xem trước để người dùng xác nhận.
   */
  app.post('/api/v1/products/import', { preHandler: requireRole('owner', 'admin') }, async (request, reply: FastifyReply) => {
    const query = request.query as { mode?: string; kind?: string };
    const mode = query.mode === 'apply' ? 'apply' : 'preview';
    // Trang bảng giá chỉ nhập sản phẩm, trang kịch bản chỉ nhập tình huống —
    // để một tệp có cả hai bảng không âm thầm ghi sang phần người dùng không thấy.
    const kind = query.kind === 'products' ? 'products' : query.kind === 'playbook' ? 'playbook' : null;
    let buffer: Buffer | null = null;
    let filename = '';

    try {
      for await (const part of request.parts()) {
        if (part.type !== 'file') continue;
        buffer = await part.toBuffer();
        filename = part.filename ?? '';
      }
    } catch (err) {
      logger.error('[products] import multipart error:', err);
      return reply.status(400).send({ error: 'Không đọc được tệp tải lên' });
    }

    if (!buffer) return reply.status(400).send({ error: 'Chưa chọn tệp CSV/Excel' });
    if (buffer.length > IMPORT_MAX_BYTES) return reply.status(413).send({ error: 'Tệp vượt quá 5MB' });

    let parsed: ParsedCatalog;
    try {
      parsed = await parseCatalog(buffer, filename);
      if (kind === 'products') parsed = { products: parsed.products, playbook: [], errors: parsed.errors.filter((e) => e.kind === 'product') };
      if (kind === 'playbook') parsed = { products: [], playbook: parsed.playbook, errors: parsed.errors.filter((e) => e.kind === 'playbook') };
    } catch (err) {
      logger.error('[products] import parse error:', err);
      return reply.status(400).send({ error: 'Không đọc được nội dung tệp. Kiểm tra lại định dạng CSV/XLSX.' });
    }

    if (parsed.products.length === 0 && parsed.playbook.length === 0) {
      return reply.status(400).send({
        error: parsed.errors.length > 0
          ? `Tệp có ${parsed.errors.length} dòng lỗi nên không dòng nào được đọc.`
          : kind === 'playbook'
            ? 'Không tìm thấy dòng tình huống nào. Cần cột "Tình huống" và "Giải pháp".'
            : kind === 'products'
              ? 'Không tìm thấy dòng sản phẩm nào. Cần cột "Tên sản phẩm" (kèm "Giá"/"Mô tả").'
              : 'Không tìm thấy dòng dữ liệu nào. Cần cột "Tên sản phẩm" (kèm "Giá"/"Mô tả") hoặc cột "Tình huống" + "Giải pháp".',
        errors: parsed.errors,
      });
    }

    const preview = {
      products: parsed.products.slice(0, PREVIEW_ROWS),
      playbook: parsed.playbook.slice(0, PREVIEW_ROWS),
    };
    const total = { products: parsed.products.length, playbook: parsed.playbook.length };

    if (mode === 'preview') {
      return { mode, total, preview, errors: parsed.errors };
    }

    // Dòng lỗi chặn cả lượt ghi: người dùng sửa tệp rồi nhập lại, không nhận bảng nửa vời.
    if (parsed.errors.length > 0) {
      return reply.status(400).send({
        error: `Tệp có ${parsed.errors.length} dòng lỗi, chưa ghi gì cả. Sửa các dòng đó rồi nhập lại.`,
        errors: parsed.errors,
      });
    }

    try {
      const result = await applyCatalog(request.user!.orgId, parsed);
      return { mode, total, preview, errors: [], result };
    } catch (err) {
      logger.error('[products] import apply error:', err);
      return reply.status(500).send({ error: 'Không ghi được vào DB, chưa có thay đổi nào (đã rollback).' });
    }
  });

  app.get('/api/v1/products', async (request, reply: FastifyReply) => {
    try {
      return await prisma.product.findMany({
        where: { orgId: request.user!.orgId },
        orderBy: { createdAt: 'asc' },
        select,
      });
    } catch (err) {
      logger.error('[products] list error:', err);
      return reply.status(500).send({ error: 'Không tải được bảng giá' });
    }
  });

  app.post('/api/v1/products', { preHandler: requireRole('owner', 'admin') }, async (request, reply: FastifyReply) => {
    const body = (request.body ?? {}) as ProductBody;
    const invalid = validate(body, true);
    if (invalid) return reply.status(400).send({ error: invalid });

    try {
      const created = await prisma.product.create({
        data: {
          orgId: request.user!.orgId,
          name: body.name!.trim(),
          description: body.description?.trim() || null,
          price: body.price ?? null,
          priceNote: body.priceNote?.trim() || null,
          unit: body.unit?.trim() || null,
          category: body.category?.trim() || null,
          enabled: body.enabled ?? true,
        },
        select,
      });
      invalidateRetrievalCache(request.user!.orgId);
      return created;
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') return reply.status(409).send({ error: DUPLICATE_NAME });
      logger.error('[products] create error:', err);
      return reply.status(500).send({ error: 'Không tạo được sản phẩm' });
    }
  });

  app.put('/api/v1/products/:id', { preHandler: requireRole('owner', 'admin') }, async (request, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as ProductBody;
    const invalid = validate(body, false);
    if (invalid) return reply.status(400).send({ error: invalid });

    const existing = await prisma.product.findFirst({ where: { id, orgId: request.user!.orgId }, select: { id: true } });
    if (!existing) return reply.status(404).send({ error: 'Không tìm thấy sản phẩm' });

    try {
      const updated = await prisma.product.update({
        where: { id },
        data: {
          ...(body.name !== undefined ? { name: body.name.trim() } : {}),
          ...(body.description !== undefined ? { description: body.description?.trim() || null } : {}),
          ...(body.price !== undefined ? { price: body.price } : {}),
          ...(body.priceNote !== undefined ? { priceNote: body.priceNote?.trim() || null } : {}),
          ...(body.unit !== undefined ? { unit: body.unit?.trim() || null } : {}),
          ...(body.category !== undefined ? { category: body.category?.trim() || null } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        },
        select,
      });
      invalidateRetrievalCache(request.user!.orgId);
      return updated;
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') return reply.status(409).send({ error: DUPLICATE_NAME });
      logger.error('[products] update error:', err);
      return reply.status(500).send({ error: 'Không cập nhật được sản phẩm' });
    }
  });

  app.delete('/api/v1/products/:id', { preHandler: requireRole('owner', 'admin') }, async (request, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const existing = await prisma.product.findFirst({ where: { id, orgId: request.user!.orgId }, select: { id: true } });
    if (!existing) return reply.status(404).send({ error: 'Không tìm thấy sản phẩm' });

    try {
      await prisma.product.delete({ where: { id } });
      invalidateRetrievalCache(request.user!.orgId);
      return { ok: true };
    } catch (err) {
      logger.error('[products] delete error:', err);
      return reply.status(500).send({ error: 'Không xoá được sản phẩm' });
    }
  });
}
