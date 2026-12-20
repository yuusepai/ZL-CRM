/**
 * Chọn model cho từng tác vụ AI.
 *
 * Nút "AI gợi ý" (`reply_draft`) được đặt model riêng để trả lời nhanh — Haiku
 * ~9,5s so với Sonnet ~21s trên cùng ngữ cảnh. Các đường còn lại (tự gửi 1-1,
 * chat nhóm, kiểm grounding, tóm tắt) giữ `model` chung vì cần chất lượng hơn.
 *
 * Tách thành module thuần để test được mà không cần Prisma/DATABASE_URL.
 */
export type AiTaskType = 'reply_draft' | 'summary' | 'sentiment';

export function pickTaskModel(cfg: { model: string; suggestModel?: string | null }, type: AiTaskType): string {
  if (type !== 'reply_draft') return cfg.model;
  return cfg.suggestModel?.trim() || cfg.model;
}
