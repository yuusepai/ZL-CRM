/**
 * catalog-import.ts — đọc bảng giá + kịch bản tình huống từ file CSV/Excel.
 *
 * Dùng chung cho endpoint upload (`POST /api/v1/products/import`) và script
 * `scripts/import-catalog.ts`, để hai đường nhập không lệch nhau.
 *
 * Cột nhận theo TÊN TIÊU ĐỀ, không theo vị trí:
 *   Sản phẩm   — Tên sản phẩm | Mô tả | Giá   (khớp cả "Tên", "name", "price")
 *   Tình huống — Tình huống | Giải pháp | Ghi chú
 */
import ExcelJS from 'exceljs';
import { extractMoneyValues } from './text-search.js';

export type ProductRow = { name: string; description: string | null; price: number | null; priceNote: string | null };
export type PlaybookRow = { title: string; content: string };
export type ImportError = { row: number; kind: 'product' | 'playbook'; message: string };
export type ParsedCatalog = { products: ProductRow[]; playbook: PlaybookRow[]; errors: ImportError[] };

/* Trùng giới hạn của form và của cột price (Int4). Dòng nào vượt thì báo lỗi
   trước khi ghi, để không có chuyện ghi được nửa bảng rồi Prisma ném lỗi. */
const NAME_MAX = 200;
/** Tiêu đề tình huống dài được coi là nhãn + bối cảnh; phần dư chuyển vào nội dung. */
const SITUATION_TITLE_MAX = 1000;
const CONTENT_MAX = 20000;

/** Cắt tại ranh giới từ gần nhất để không chặt đôi chữ; trả về cả phần đầu và phần dư. */
function splitLong(text: string, max: number): { head: string; tail: string } {
  if (text.length <= max) return { head: text, tail: '' };
  const slice = text.slice(0, max);
  const at = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('\n'));
  const cut = at > max * 0.6 ? at : max;
  return { head: text.slice(0, cut).trim(), tail: text.slice(cut).trim() };
}
const PRICE_MAX = 2_147_483_647;

type Cell = string | number | boolean | Date | null | undefined;

function text(value: Cell): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return value instanceof Date ? value.toISOString() : '';
}

function cellText(row: ExcelJS.Row, col: number): string {
  const value: unknown = row.getCell(col).value;
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return '';
  if ('richText' in value && Array.isArray(value.richText)) {
    return value.richText
      .map((part) => (typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }
  if ('text' in value && typeof value.text === 'string') return value.text.trim();
  if ('formula' in value && 'result' in value && (typeof value.result === 'string' || typeof value.result === 'number')) {
    return String(value.result).trim();
  }
  return '';
}

/** "2.990.000đ (đã gồm VAT)" → price 2990000, priceNote giữ nguyên chữ. */
function parsePrice(raw: string): { price: number | null; priceNote: string | null } {
  if (!raw) return { price: null, priceNote: null };
  const values = extractMoneyValues(raw);
  if (values.length > 0) {
    const hasWords = /[^\d.,\sđ₫kKmM]/u.test(raw);
    return { price: values[0], priceNote: hasWords ? raw : null };
  }

  // Cột Giá ghi số trần (890000 hoặc 890.000) — hiểu là đồng, không phải "liên hệ".
  const plain = raw.replace(/\s/g, '');
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(plain) || /^\d+$/.test(plain)) {
    return { price: Number(plain.replace(/[.,]/g, '')), priceNote: null };
  }
  return { price: null, priceNote: raw };
}

function headerMap(cells: string[]): Map<string, number> {
  const map = new Map<string, number>();
  cells.forEach((cell, index) => {
    const name = cell.trim().toLowerCase();
    if (name) map.set(name, index + 1);
  });
  return map;
}

function findCol(headers: Map<string, number>, candidates: string[]): number | null {
  for (const [name, col] of headers) {
    if (candidates.some((candidate) => name.includes(candidate))) return col;
  }
  return null;
}

function mapRows(cells: string[][]): ParsedCatalog {
  if (cells.length === 0) return { products: [], playbook: [], errors: [] };
  const headers = headerMap(cells[0]);

  const productName = findCol(headers, ['tên sản phẩm', 'ten san pham', 'tên', 'name']);
  const description = findCol(headers, ['mô tả', 'mo ta', 'description']);
  const price = findCol(headers, ['giá', 'gia', 'price']);
  const situation = findCol(headers, ['tình huống', 'tinh huong', 'situation']);
  const solution = findCol(headers, ['giải pháp', 'giai phap', 'solution']);
  const note = findCol(headers, ['ghi chú', 'ghi chu', 'note']);

  const products: ProductRow[] = [];
  const playbook: PlaybookRow[] = [];
  const errors: ImportError[] = [];

  cells.slice(1).forEach((row, index) => {
    const rowNumber = index + 2; // dòng 1 là tiêu đề
    const at = (col: number | null) => (col ? text(row[col - 1]) : '');

    if (productName && at(productName)) {
      const name = at(productName);
      const { price: value, priceNote } = price ? parsePrice(at(price)) : { price: null, priceNote: null };
      if (name.length > NAME_MAX) {
        errors.push({ row: rowNumber, kind: 'product', message: `Tên sản phẩm dài ${name.length} ký tự, tối đa ${NAME_MAX}.` });
        return;
      }
      if (value != null && value > PRICE_MAX) {
        errors.push({ row: rowNumber, kind: 'product', message: `Giá ${value.toLocaleString('vi-VN')}đ vượt mức tối đa ${PRICE_MAX.toLocaleString('vi-VN')}đ.` });
        return;
      }
      products.push({ name, description: at(description) || null, price: value, priceNote });
      return;
    }

    if (situation && solution && at(situation) && at(solution)) {
      const { head, tail } = splitLong(at(situation), SITUATION_TITLE_MAX);
      const extra = at(note);
      const content = [
        tail ? `Bối cảnh: ${tail}` : '',
        at(solution),
        extra ? `Ghi chú: ${extra}` : '',
      ].filter(Boolean).join('\n');

      if (content.length > CONTENT_MAX) {
        errors.push({ row: rowNumber, kind: 'playbook', message: `Nội dung tình huống dài ${content.length} ký tự, tối đa ${CONTENT_MAX}.` });
        return;
      }
      playbook.push({ title: head, content });
    }
  });

  return { products, playbook, errors };
}

/** CSV: tự nhận dấu phân cách (phẩy / chấm phẩy / tab) và xử lý ô có ngoặc kép. */
function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const counts: Array<[string, number]> = [
    [',', (firstLine.match(/,/g) ?? []).length],
    [';', (firstLine.match(/;/g) ?? []).length],
    ['\t', (firstLine.match(/\t/g) ?? []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  const delimiter = counts[0][1] > 0 ? counts[0][0] : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; }
        else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === delimiter) { row.push(field); field = ''; continue; }
    if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      continue;
    }
    if (char === '\r') continue;
    field += char;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }

  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ''));
}

/** UTF-8 trước; nếu nhiều ký tự lỗi thì thử windows-1252 (file CSV Excel Việt Nam hay lưu kiểu này). */
function decodeText(buffer: Buffer): string {
  const utf8 = buffer.toString('utf8').replace(/^\uFEFF/, '');
  const broken = (utf8.match(/\uFFFD/g) ?? []).length;
  if (broken === 0) return utf8;
  try {
    const cp1252 = new TextDecoder('windows-1252').decode(buffer).replace(/^\uFEFF/, '');
    return (cp1252.match(/\uFFFD/g) ?? []).length < broken ? cp1252 : utf8;
  } catch {
    return utf8;
  }
}

export async function parseCatalog(buffer: Buffer, filename: string): Promise<ParsedCatalog> {
  const lower = filename.toLowerCase();

  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    return mapRows(parseCsv(decodeText(buffer)));
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<ExcelJS.Xlsx['load']>[0]);

  const merged: ParsedCatalog = { products: [], playbook: [], errors: [] };
  for (const sheet of workbook.worksheets) {
    const cells: string[][] = [];
    sheet.eachRow((row) => {
      const values: string[] = [];
      const width = Math.max(row.cellCount, 1);
      for (let col = 1; col <= width; col += 1) values.push(cellText(row, col));
      cells.push(values);
    });
    const parsed = mapRows(cells);
    merged.products.push(...parsed.products);
    merged.playbook.push(...parsed.playbook);
    // Số dòng của sheet không cùng gốc giữa các sheet, nên báo kèm tên sheet.
    merged.errors.push(...parsed.errors.map((err) => ({ ...err, message: `[${sheet.name}] ${err.message}` })));
  }
  return merged;
}
