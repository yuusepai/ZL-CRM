/**
 * catalog-apply.ts — ghi kết quả đọc file (catalog-import.ts) vào DB.
 *
 * Tách khỏi phần đọc để parser thuần, test được mà không cần DATABASE_URL.
 * Sản phẩm: trùng tên thì cập nhật mô tả/giá/ghi chú giá, giữ nguyên từ khoá + ưu tiên
 * đã sửa tay. Kịch bản: trùng tiêu đề thì bỏ qua, không ghi đè nội dung đã dọn.
 */
import { prisma } from '../../shared/database/prisma-client.js';
import { invalidateRetrievalCache } from './retrieval.js';
import type { ParsedCatalog } from './catalog-import.js';

export async function applyCatalog(orgId: string, parsed: ParsedCatalog) {
  // Một transaction: hoặc ghi hết, hoặc không ghi dòng nào — tránh cảnh nửa bảng
  // đã vào DB rồi Prisma ném lỗi ở dòng sau.
  const result = await prisma.$transaction(async (tx) => {
    let createdProducts = 0;
    let updatedProducts = 0;
    for (const row of parsed.products) {
      const existing = await tx.product.findFirst({ where: { orgId, name: row.name }, select: { id: true } });
      if (existing) {
        await tx.product.update({
          where: { id: existing.id },
          data: { description: row.description, price: row.price, priceNote: row.priceNote },
        });
        updatedProducts += 1;
      } else {
        await tx.product.create({
          data: { orgId, name: row.name, description: row.description, price: row.price, priceNote: row.priceNote },
        });
        createdProducts += 1;
      }
    }

    let createdPlaybook = 0;
    let skippedPlaybook = 0;
    for (const row of parsed.playbook) {
      const existing = await tx.salesPlaybookEntry.findFirst({ where: { orgId, title: row.title }, select: { id: true } });
      if (existing) { skippedPlaybook += 1; continue; }
      await tx.salesPlaybookEntry.create({ data: { orgId, title: row.title, content: row.content } });
      createdPlaybook += 1;
    }

    return { createdProducts, updatedProducts, createdPlaybook, skippedPlaybook };
  });

  invalidateRetrievalCache(orgId);
  return result;
}
