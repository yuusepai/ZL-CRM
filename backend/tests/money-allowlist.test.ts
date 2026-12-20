import { describe, expect, it } from 'vitest';
import { extractMoneyValues, hasMoneyRange } from '../src/modules/ai/text-search.js';

/**
 * checkMoney không export nên kiểm qua đúng phép so mà nó dùng: tập số được
 * phép = giá sản phẩm ∪ số trong kịch bản. Test khoá hành vi "khoảng giá trong
 * kịch bản không bị coi là bịa" ở mức dữ liệu đầu vào của phép so.
 */
const playbookText = 'Đèn nấm bollard 900.000–2.200.000đ/cái, đèn âm đất 350.000–900.000đ/cái';

describe('nguồn số tiền được phép dùng trong câu trả lời', () => {
  it('đọc được các mốc trong khoảng giá của kịch bản', () => {
    expect(extractMoneyValues(playbookText).sort((a, b) => a - b)).toEqual([350000, 900000, 2200000]);
  });

  it('câu trả lời dùng lại đúng khoảng giá của kịch bản thì không có số lạ', () => {
    const allowed = new Set(extractMoneyValues(playbookText));
    const reply = 'Đèn nấm bollard khoảng 900.000–2.200.000đ/cái tuỳ mẫu ạ.';
    const invented = extractMoneyValues(reply).filter((value) => !allowed.has(value));
    expect(invented).toEqual([]);
  });

  it('nhận ra câu trả lời đang báo khoảng giá dù hai mốc đều là giá thật', () => {
    expect(hasMoneyRange('Dạ trụ cổng giá từ 450.000đ đến 850.000đ/cái tùy mẫu ạ.')).toBe(true);
    expect(hasMoneyRange('Đèn nấm bollard khoảng 900.000–2.200.000đ/cái ạ.')).toBe(true);
    expect(hasMoneyRange('Tầm 1-2 triệu tuỳ công suất ạ.')).toBe(true);
  });

  it('không coi giá một mẫu, giá từng mẫu hay khoảng ngày là khoảng giá', () => {
    expect(hasMoneyRange('Dạ SLATMC giá 180.000đ/cái ạ.')).toBe(false);
    expect(hasMoneyRange('ROL144 giá 450.000đ, ROL152 giá 850.000đ ạ.')).toBe(false);
    expect(hasMoneyRange('Giao trong 2-3 ngày, lắp 3 đến 5 đèn mỗi trụ ạ.')).toBe(false);
  });

  it('vẫn bắt được số bịa không có trong kịch bản lẫn bảng giá', () => {
    const allowed = new Set(extractMoneyValues(playbookText));
    const reply = 'Tổng 20 cái là 23.000.000đ ạ.';
    const invented = extractMoneyValues(reply).filter((value) => !allowed.has(value));
    expect(invented).toEqual([23000000]);
  });
});
