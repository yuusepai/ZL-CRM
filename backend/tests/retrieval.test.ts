import { describe, expect, it } from 'vitest';
import { buildIndex, extractMoneyValues, rankIndex } from '../src/modules/ai/text-search.js';
import { parseCatalog } from '../src/modules/ai/catalog-import.js';

const catalog = [
  'Máy ghi âm Remin X1 32GB pin 20 giờ bảo hành 12 tháng',
  'Khoá AI Coach 3 tháng 12 buổi live có ghi hình',
  'Khoá AI Coach 12 tháng tặng kèm máy ghi âm',
];

const titles = ['Máy ghi âm Remin X1', 'Khoá AI Coach 3 tháng', 'Khoá AI Coach 12 tháng'];

function ranked(query: string): number[] {
  return rankIndex(buildIndex(catalog, titles), query).map((hit) => hit.index);
}

describe('BM25 tiếng Việt', () => {
  it('không kéo sản phẩm "máy …" khi khách hỏi "mấy tiền"', () => {
    expect(ranked('mấy tiền')).toEqual([]);
  });

  it('khớp đúng sản phẩm khi khách gõ có dấu', () => {
    expect(ranked('máy ghi âm giá bao nhiêu')[0]).toBe(0);
  });

  it('khớp đúng sản phẩm khi khách gõ không dấu', () => {
    expect(ranked('may ghi am gia bao nhieu')[0]).toBe(0);
  });

  it('phân biệt gói 3 tháng và 12 tháng', () => {
    expect(ranked('coach 3 tháng giá sao')[0]).toBe(1);
  });

  it('không khớp "giá" với "giao hàng"', () => {
    const hits = ranked('giao hàng bao lâu');
    expect(hits).not.toContain(1);
  });
});

const playbookProse = [
  'Kịch bản xử lý khách chê giá: ghi nhận, không tranh luận, hỏi lại nhu cầu rồi hẹn gửi báo giá chi tiết.',
  'Chính sách bảo hành: máy được bảo hành 12 tháng, đổi mới trong 7 ngày nếu lỗi nhà sản xuất.',
];

function proseRanked(query: string): number[] {
  return rankIndex(buildIndex(playbookProse, ['Xử lý khách chê giá', 'Chính sách bảo hành']), query)
    .map((hit) => hit.index);
}

describe('chống khớp nhầm nhờ hư từ', () => {
  it('không trả kịch bản nào khi câu chỉ có hư từ và chuyện phiếm', () => {
    expect(proseRanked('mọi người ơi giờ giải lao mấy giờ vậy')).toEqual([]);
  });

  it('không kéo bảng giá khi câu chỉ có hư từ', () => {
    expect(proseRanked('anh ơi có không')).toEqual([]);
  });

  it('vẫn khớp khi câu có từ 2 từ nội dung trở lên', () => {
    expect(proseRanked('bảo hành sao anh')[0]).toBe(1);
  });
});

describe('parseCatalog (CSV)', () => {
  it('đọc bảng giá, gồm giá số trần và giá có đơn vị', async () => {
    const csv = [
      'STT,Tên sản phẩm,Mô tả,Giá',
      '1,Máy ghi âm,"Bản 32GB, bảo hành 12 tháng",2.990.000',
      '2,Loa bluetooth,Loa 20W,890000',
      '3,Thiết bị thu âm,Micro kẹp áo,350k',
      '4,Tư vấn 1-1,Gói theo giờ,',
    ].join('\n');

    const { products, playbook } = await parseCatalog(Buffer.from(csv, 'utf8'), 'gia.csv');
    expect(playbook).toEqual([]);
    expect(products.map((row) => row.price)).toEqual([2_990_000, 890_000, 350_000, null]);
    expect(products[0].description).toBe('Bản 32GB, bảo hành 12 tháng');
  });

  it('đọc bảng tình huống và ghép ghi chú vào nội dung', async () => {
    const csv = [
      'STT,Tình huống,Giải pháp,Ghi chú',
      '1,Đắt quá,"Nhấn mạnh bảo hành, trả góp 0%",Chỉ gói từ 3 tháng',
      '2,Bảo hành sao,Máy bảo hành 12 tháng,',
    ].join('\n');

    const { products, playbook } = await parseCatalog(Buffer.from(csv, 'utf8'), 'tinh-huong.csv');
    expect(products).toEqual([]);
    expect(playbook[0]).toEqual({
      title: 'Đắt quá',
      content: 'Nhấn mạnh bảo hành, trả góp 0%\nGhi chú: Chỉ gói từ 3 tháng',
    });
    expect(playbook[1].content).toBe('Máy bảo hành 12 tháng');
  });

  it('báo lỗi dòng giá vượt trần và không trả dòng đó để ghi', async () => {
    const csv = [
      'Tên sản phẩm,Giá',
      'Bình thường,890000',
      'Gõ thừa số 0,3000000000',
    ].join('\n');

    const { products, errors } = await parseCatalog(Buffer.from(csv, 'utf8'), 'gia.csv');
    expect(products.map((row) => row.name)).toEqual(['Bình thường']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ row: 3, kind: 'product' });
    expect(errors[0].message).toContain('vượt mức tối đa');
  });

  it('tình huống dài hơn 1000 ký tự thì tách: tiêu đề lấy phần đầu, phần dư vào nội dung', async () => {
    const long = 'Khách nói giá cao và muốn được giảm thêm. '.repeat(60);
    const csv = ['Tình huống,Giải pháp', `"${long}",Giải thích chính sách chiết khấu`].join('\n');

    const { playbook, errors } = await parseCatalog(Buffer.from(csv, 'utf8'), 'tinh-huong.csv');
    expect(errors).toEqual([]);
    expect(playbook).toHaveLength(1);
    expect(playbook[0].title.length).toBeLessThanOrEqual(1000);
    expect(playbook[0].content).toContain('Bối cảnh:');
    expect(playbook[0].content).toContain('Giải thích chính sách chiết khấu');
    // Không mất chữ nào: phần đầu nằm ở tiêu đề, phần dư nằm trong nội dung.
    expect(playbook[0].title.length + playbook[0].content.length).toBeGreaterThan(long.length);
  });

  it('báo lỗi khi nội dung tình huống vượt 20000 ký tự', async () => {
    const csv = ['Tình huống,Giải pháp', `Ngắn,"${'x'.repeat(20001)}"`].join('\n');

    const { playbook, errors } = await parseCatalog(Buffer.from(csv, 'utf8'), 'tinh-huong.csv');
    expect(playbook).toEqual([]);
    expect(errors[0]).toMatchObject({ row: 2, kind: 'playbook' });
    expect(errors[0].message).toContain('20000');
  });

  it('nhận dấu phân cách chấm phẩy', async () => {
    const csv = ['Tên sản phẩm;Giá', 'Khoá AI Coach;4500000'].join('\n');
    const { products } = await parseCatalog(Buffer.from(csv, 'utf8'), 'gia.csv');
    expect(products[0]).toEqual({ name: 'Khoá AI Coach', description: null, price: 4_500_000, priceNote: null });
  });
});

describe('extractMoneyValues', () => {
  it('quy đổi các cách viết giá phổ biến về đồng', () => {
    expect(extractMoneyValues('500k')).toEqual([500_000]);
    expect(extractMoneyValues('1,5tr')).toEqual([1_500_000]);
    expect(extractMoneyValues('3tr5')).toEqual([3_500_000]);
    expect(extractMoneyValues('2.990.000đ')).toEqual([2_990_000]);
    expect(extractMoneyValues('2.990.000')).toEqual([2_990_000]);
    expect(extractMoneyValues('học phí 4 triệu 500 nghìn')).toEqual([4_000_000, 500_000]);
  });

  it('không lấy số không có đơn vị tiền', () => {
    expect(extractMoneyValues('3 tháng, 12 buổi')).toEqual([]);
  });
});
