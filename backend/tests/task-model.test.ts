import { describe, expect, it } from 'vitest';
import { pickTaskModel } from '../src/modules/ai/task-model.ts';

describe('pickTaskModel', () => {
  it('dùng model riêng cho nút gợi ý khi đã đặt', () => {
    expect(pickTaskModel({ model: 'claude-sonnet-4-6', suggestModel: 'claude-haiku-5-5' }, 'reply_draft')).toBe('claude-haiku-5-5');
  });

  it('rơi về model chung khi chưa đặt model gợi ý', () => {
    expect(pickTaskModel({ model: 'claude-sonnet-4-6', suggestModel: null }, 'reply_draft')).toBe('claude-sonnet-4-6');
    expect(pickTaskModel({ model: 'claude-sonnet-4-6' }, 'reply_draft')).toBe('claude-sonnet-4-6');
    expect(pickTaskModel({ model: 'claude-sonnet-4-6', suggestModel: '   ' }, 'reply_draft')).toBe('claude-sonnet-4-6');
  });

  /* Đường tự gửi 1-1, chat nhóm và bộ kiểm grounding dùng `model`: chúng không
   * được kéo xuống model nhỏ chỉ vì nút gợi ý đổi model. */
  it('tác vụ khác luôn dùng model chung, bỏ qua suggestModel', () => {
    const cfg = { model: 'claude-sonnet-4-6', suggestModel: 'claude-haiku-5-5' };
    expect(pickTaskModel(cfg, 'summary')).toBe('claude-sonnet-4-6');
    expect(pickTaskModel(cfg, 'sentiment')).toBe('claude-sonnet-4-6');
  });
});
