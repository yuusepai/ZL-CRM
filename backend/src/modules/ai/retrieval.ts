/**
 * retrieval.ts — truy hồi ngữ cảnh cho AI (kịch bản, sản phẩm, mẫu tin).
 *
 * Phần chấm điểm BM25 nằm ở text-search.ts (thuần, test được không cần DB).
 * File này chỉ lo tải dữ liệu, cache theo org, chọn top-K và render cho prompt.
 *
 * Hàm matchesAnyKeyword cũ trong context-builder.ts KHÔNG bị thay đổi: nó còn
 * dùng cho bộ lọc từ khoá chặn tin (blockedKeywords) ở đường tự trả lời.
 */
import { prisma } from '../../shared/database/prisma-client.js';
import { buildIndex, rankIndex, type Index } from './text-search.js';

const CACHE_TTL_MS = 5 * 60 * 1000;

export const PLAYBOOK_CHARS = 2500;
/** Tiêu đề dài chỉ được rút gọn khi vào prompt; chỉ mục BM25 vẫn dùng nguyên văn. */
const PLAYBOOK_TITLE_CHARS = 400;
export const PRODUCT_DESC_CHARS = 140;
const TEMPLATE_CHARS = 300;

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/* ── Cache theo org ────────────────────────────────────────────────────── */

type CacheEntry<T> = { value: T; expiresAt: number };
const caches = {
  playbook: new Map<string, CacheEntry<{ docs: PlaybookDoc[]; index: Index }>>(),
  templates: new Map<string, CacheEntry<{ docs: TemplateDoc[]; index: Index }>>(),
  products: new Map<string, CacheEntry<{ docs: ProductHit[]; index: Index }>>(),
};

export function invalidateRetrievalCache(orgId?: string): void {
  if (!orgId) {
    Object.values(caches).forEach((cache) => cache.clear());
    return;
  }
  Object.values(caches).forEach((cache) => cache.delete(orgId));
}

function readCache<T>(cache: Map<string, CacheEntry<T>>, orgId: string): T | null {
  const entry = cache.get(orgId);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return entry.value;
}

/* ── Kịch bản bán hàng ─────────────────────────────────────────────────── */

export type PlaybookSnippet = { title: string; category: string | null; content: string };

type PlaybookDoc = { title: string; category: string | null; content: string };

async function loadPlaybook(orgId: string): Promise<{ docs: PlaybookDoc[]; index: Index }> {
  const cached = readCache(caches.playbook, orgId);
  if (cached) return cached;

  const docs: PlaybookDoc[] = await prisma.salesPlaybookEntry.findMany({
    where: { orgId, enabled: true },
    orderBy: { createdAt: 'asc' },
    select: { title: true, category: true, content: true },
  });
  const value = {
    docs,
    index: buildIndex(
      docs.map((row) => `${row.title} ${row.category ?? ''} ${row.content}`),
      docs.map((row) => row.title),
    ),
  };
  caches.playbook.set(orgId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

/** Chỉ trả mục BM25 thực sự khớp; không khớp gì thì rỗng (không nhồi mục khác vào). */
export async function retrievePlaybook(orgId: string, query: string, limit = 6): Promise<PlaybookSnippet[]> {
  const { docs, index } = await loadPlaybook(orgId);
  if (docs.length === 0) return [];

  return rankIndex(index, query)
    .slice(0, limit)
    .map(({ index: i }) => ({ ...docs[i], content: clip(docs[i].content, PLAYBOOK_CHARS) }));
}

/* ── Mẫu tin ───────────────────────────────────────────────────────────── */

export type TemplateSnippet = { name: string; category: string | null; content: string };

type TemplateDoc = { name: string; category: string | null; content: string };

async function loadTemplates(orgId: string): Promise<{ docs: TemplateDoc[]; index: Index }> {
  const cached = readCache(caches.templates, orgId);
  if (cached) return cached;

  const rows = await prisma.messageTemplate.findMany({
    where: { orgId },
    orderBy: { updatedAt: 'desc' },
    take: 200,
    select: { name: true, category: true, content: true },
  });
  const value = {
    docs: rows,
    index: buildIndex(rows.map((row) => `${row.name} ${row.category ?? ''} ${row.content}`), rows.map((row) => row.name)),
  };
  caches.templates.set(orgId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

export async function retrieveTemplates(orgId: string, query: string, limit = 8): Promise<TemplateSnippet[]> {
  const { docs, index } = await loadTemplates(orgId);
  if (docs.length === 0) return [];

  const ranked = rankIndex(index, query).slice(0, limit);
  const picked = new Set(ranked.map((hit) => hit.index));
  const result = ranked.map(({ index: i }) => ({ ...docs[i], content: clip(docs[i].content, TEMPLATE_CHARS) }));

  for (let i = 0; i < docs.length && result.length < limit; i += 1) {
    if (picked.has(i)) continue;
    result.push({ ...docs[i], content: clip(docs[i].content, TEMPLATE_CHARS) });
  }
  return result;
}

/* ── Sản phẩm ──────────────────────────────────────────────────────────── */

export type ProductHit = {
  id: string;
  name: string;
  description: string | null;
  price: number | null;
  priceNote: string | null;
  unit: string | null;
  category: string | null;
};

async function loadProducts(orgId: string): Promise<{ docs: ProductHit[]; index: Index }> {
  const cached = readCache(caches.products, orgId);
  if (cached) return cached;

  const docs: ProductHit[] = await prisma.product.findMany({
    where: { orgId, enabled: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, description: true, price: true, priceNote: true, unit: true, category: true },
  });
  const value = {
    docs,
    index: buildIndex(
      docs.map((row) => `${row.name} ${row.category ?? ''} ${row.description ?? ''}`),
      docs.map((row) => row.name),
    ),
  };
  caches.products.set(orgId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

/** Sản phẩm BM25 khớp với truy vấn; không khớp thì rỗng để Agent hỏi lại thay vì đoán. */
export async function retrieveProducts(orgId: string, query: string, limit = 6): Promise<ProductHit[]> {
  const { docs, index } = await loadProducts(orgId);
  if (docs.length === 0) return [];
  return rankIndex(index, query).slice(0, limit).map((hit) => docs[hit.index]);
}

/* ── Render cho prompt ─────────────────────────────────────────────────── */

export function renderPlaybookForPrompt(items: PlaybookSnippet[]): string {
  return items
    .map((item) => `### ${clip(item.title, PLAYBOOK_TITLE_CHARS)}${item.category ? ` [${item.category}]` : ''}\n${item.content}`)
    .join('\n');
}

export function renderTemplatesForPrompt(items: TemplateSnippet[]): string {
  return items.map((item) => `### ${item.name}${item.category ? ` [${item.category}]` : ''}\n${item.content}`).join('\n');
}

export function renderProductsForPrompt(items: ProductHit[]): string {
  return items.map((item) => {
    const price = item.price == null ? 'liên hệ' : `${item.price.toLocaleString('vi-VN')}đ${item.unit ? `/${item.unit}` : ''}`;
    const parts = [`- ${item.name} | ${price}`];
    if (item.priceNote) parts.push(item.priceNote);
    if (item.description) parts.push(clip(item.description, PRODUCT_DESC_CHARS));
    return parts.join(' | ');
  }).join('\n');
}
