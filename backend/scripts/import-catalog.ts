/**
 * import-catalog.ts — nạp bảng giá + kịch bản tình huống từ file CSV/XLSX.
 *
 * Cách dùng:
 *   npx tsx scripts/import-catalog.ts "<đường-dẫn.csv|xlsx>" --org <orgId> [--apply]
 *
 * Mặc định DRY RUN: chỉ in ra sẽ ghi gì. Thêm --apply để ghi thật vào DB.
 * Cột nhận theo tên tiêu đề:
 *   Sản phẩm   — Tên sản phẩm | Mô tả | Giá
 *   Tình huống — Tình huống | Giải pháp | Ghi chú
 * Cùng một đường nhập với nút "Nhập CSV/Excel" trên trang /settings/crm/products.
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { prisma } from '../src/shared/database/prisma-client.js';
import { parseCatalog } from '../src/modules/ai/catalog-import.js';
import { applyCatalog } from '../src/modules/ai/catalog-apply.js';

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith('--'));
  const orgIndex = args.indexOf('--org');
  const orgId = orgIndex >= 0 ? args[orgIndex + 1] : undefined;
  const apply = args.includes('--apply');

  if (!file || !orgId) {
    console.error('Dùng: npx tsx scripts/import-catalog.ts "<file.csv|xlsx>" --org <orgId> [--apply]');
    process.exit(1);
  }

  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { id: true, name: true } });
  if (!org) {
    console.error(`Không tìm thấy org ${orgId}`);
    process.exit(1);
  }

  const parsed = await parseCatalog(await readFile(file), basename(file));
  console.log(`Org: ${org.name} (${org.id})`);
  console.log(`Sản phẩm đọc được: ${parsed.products.length}`);
  console.log(`Kịch bản đọc được: ${parsed.playbook.length}`);
  if (parsed.products.length > 0) console.log('Mẫu sản phẩm:', parsed.products.slice(0, 3));
  if (parsed.playbook.length > 0) console.log('Mẫu kịch bản:', parsed.playbook.slice(0, 3).map((row) => row.title));

  if (!apply) {
    console.log('\nDRY RUN — chưa ghi gì. Thêm --apply để ghi vào DB.');
    return;
  }

  const result = await applyCatalog(org.id, parsed);
  console.log(
    `\nĐã ghi: sản phẩm mới ${result.createdProducts}, cập nhật ${result.updatedProducts}; ` +
    `kịch bản mới ${result.createdPlaybook}, bỏ qua trùng ${result.skippedPlaybook}.`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
