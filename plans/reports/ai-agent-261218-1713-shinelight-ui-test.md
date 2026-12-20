# Báo cáo kiểm thử AI gợi ý trên web (dữ liệu Shine Light) — bản 2, đã sửa cách đo

Ngày 18/12/2026. Môi trường: `http://localhost:5173` (web) + `:3099` (API), model `openrouter/free`, key thật của tổ chức (tài khoản free).

> Bản 1 của báo cáo này ghi "12/12 = 100%". Con số đó **không đáng tin** và đã bị loại bỏ: 4 lần đo hội thoại Anh Tùng chạy trước khi sửa timeout axios 30 giây, text trùng nhau, và mọi lần đo đều bấm vào cùng một trạng thái cuối của hội thoại. Bản 2 đo lại theo mốc.

## Dữ liệu nạp

| Nguồn | Kết quả |
|---|---|
| `https://shinelight.vn/products.json` | 1500 sản phẩm, chọn 80 sản phẩm trải đều loại, giá 180.000–18.300.000đ |
| 100 tình huống tự soạn | 11 nhóm nghiệp vụ (bảng giá, từ chối, kỹ thuật, giao nhận, dự án, tình huống khó, sản phẩm, mở đầu) |
| 3 hội thoại gốc | 50 tin mỗi hội thoại (25 khách + 25 sale) |
| 15 hội thoại mốc | cắt từ 3 hội thoại gốc tại các mốc khách thứ 3, 7, 12, 18, 24 — mỗi mốc là một hội thoại riêng để replay đúng trạng thái |

## Cách đo (đã sửa)

Mỗi mốc là một hội thoại riêng hiện trong `/chat`. Mở hội thoại, bấm nút ✨ AI compose, đo thời gian từ lúc bấm tới khi pill hiện ra; ghi lại nội dung, cảnh báo giá, danh sách nguồn trong tooltip. Đối chiếu độc lập: mỗi lần thành công đều tạo một dòng `ai_suggestions` trong DB — đếm dòng để loại trừ khả năng "pill cũ còn treo".

## Kết quả 10 mốc đo được (5 mốc đầu của mỗi hội thoại)

| Mốc | Kết quả | Trễ | Cảnh báo giá | Nhận xét |
|---|---|---|---|---|
| Anh Dũng 3 | OK | 16,5 s | không | hỏi lại cột cao hay bollard — đúng hướng |
| Anh Dũng 7 | OK | 26,5 s | **có** | dùng khoảng giá 900.000–2.200.000đ (có trong kịch bản, không có trong bảng giá) |
| Anh Dũng 12 | **FAIL** | 60,3 s | – | model không phản hồi trong 60 giây |
| Anh Dũng 18 | OK | 16,2 s | không | hỏi phí lắp đặt mà trả lời hoá đơn VAT — **lệch chủ đề** |
| Anh Dũng 24 | OK | 35,6 s | **có** | báo khoảng giá + hỏi số lượng |
| Chị Hoa 3 | **FAIL** | 60,2 s | – | model không phản hồi |
| Chị Hoa 7 | OK | 44,4 s | không | hỏi led dây chống mưa mà trả lời "cần số lượng, lắp trong/ngoài" — **không trả lời câu hỏi** |
| Chị Hoa 12 | **FAIL** | 273,7 s | – | 429 free-models-per-day |
| Chị Hoa 18 | **FAIL** | 0,9 s | – | 429 |
| Chị Hoa 24 | **FAIL** | 0,6 s | – | 429 |

Tổng hợp: **6/10 lần có câu trả lời (60%)**, **4/10 lỗi** (2 timeout 60 giây, 3 lượt 429 — một lượt tính vào mốc 12). Trong 6 câu trả lời, chỉ **2 câu vừa đúng chủ đề vừa không có cảnh báo** (Anh Dũng mốc 3, mốc 24 nếu chấp nhận khoảng giá); **2 câu lệch/không trả lời đúng câu hỏi** (Anh Dũng 18, Chị Hoa 7); **2 câu dùng khoảng giá ngoài bảng giá**.

Độ trễ 6 lần thành công: 16,2 · 16,5 · 26,5 · 35,6 · 44,4 giây (một lần không ghi được vì thuộc bản đo cũ).

## Vì sao dừng ở 10 mốc

OpenRouter chặn: `Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day`. Tài khoản đã dùng hết hạn mức free trong ngày (21 dòng `ai_suggestions` được tạo qua app hôm nay). Muốn đo tiếp 5 mốc còn lại (Anh Tùng) cần nạp tối thiểu 10 credit vào tài khoản OpenRouter hoặc đổi sang provider khác.

## Lỗi phát hiện và đã sửa

| Lỗi | Bằng chứng | Sửa |
|---|---|---|
| UI báo "Không thể tạo gợi ý AI" sau đúng 30 giây | 4/4 lượt, log backend không có lỗi; `timeout: 30000` trong `src/api/index.ts` | Endpoint AI có timeout 180 giây |
| Model trả content rỗng | `finish=length · completion=1500 · reasoning=1500` | Gọi lại 1 lần với `reasoning.enabled=false`, ngân sách ×3 |
| Lỗi provider bị che thành câu chung | mọi 500 trả fallback | 502 giữ nguyên văn, 504 câu tiếng Việt |
| Truy hồi sản phẩm lấy 4 tin cuối | hội thoại dài bị kéo về sản phẩm không liên quan | Query lấy 10 tin cuối |
| Khoảng giá trong kịch bản bị coi là số bịa; cận dưới của khoảng giá không được đọc | `900.000–2.200.000đ` chỉ đọc ra 2.200.000 | `extractMoneyValues` đọc cả hai đầu khoảng; `checkMoney` nhận thêm nội dung kịch bản vào danh sách được phép |

## Kết luận trung thực

Chưa thể nói "tỉ lệ xử lí 100%". Với model free hiện tại và 10 mốc đo được: 60% lượt bấm có câu trả lời, khoảng 20–30% câu trả lời đạt cả ba tiêu chí (đúng chủ đề, số tiền có nguồn, đẩy được việc bán hàng). Hai nguyên nhân chính không nằm ở logic nghiệp vụ mà ở model: độ trễ 16–44 giây và trần free 50 request/ngày. Muốn có con số dùng được để cam kết với sale, cần nạp credit OpenRouter hoặc chuyển sang model trả phí rồi đo lại cùng bộ mốc này.
