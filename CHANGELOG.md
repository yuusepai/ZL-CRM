# Changelog

Tất cả thay đổi đáng chú ý của ZaloCRM được ghi lại tại đây. Dự án dùng nhánh `main` làm dòng phát hành chính.

## Unreleased

### Added

- **Trang "AI & Agent gợi ý"** (`/settings/crm/ai-agent`, menu Cài đặt → CRM Config): gom cấu hình model/API key (mở hộp thoại `Cấu hình AI`, có link lấy key OpenRouter) và phần tuỳ chỉnh Agent — hướng dẫn riêng (tối đa 4000 ký tự, nối vào cuối system prompt sau các quy tắc an toàn) và công tắc "Cho phép nêu giá" (`allowPrices`, tắt thì Agent không được cấp công cụ `search_products`). Agent tự quyết tra gì và tra bao nhiêu; số tin ngữ cảnh (25), ngân sách token và temperature cố định trong code vì `claude-cli` bỏ qua hai tham số sau. Lưu qua `GET|PUT /api/v1/ai/agent-config` trên cùng dòng `AiConfig` của tổ chức. Trước đây toàn bộ prompt và tham số này hardcode trong `prompts/reply-draft.ts`.
- **Bảng giá sản phẩm cho AI gợi ý** (`/settings/crm/products`): model `Product` (tên, mô tả, giá VND, ghi chú giá, đơn vị, nhóm, đang bán; BM25 đánh chỉ mục tên + nhóm + mô tả), CRUD `/api/v1/products` cho owner/admin, và trang Settings mới để nhập tay. Đây là nguồn duy nhất cho mọi con số giá mà AI được phép nêu.
- **Truy hồi BM25 tiếng Việt** (`backend/src/modules/ai/text-search.ts`): hai luồng term (có dấu / bỏ dấu) + bigram âm tiết, lọc hư từ và yêu cầu ≥2 term nội dung hoặc khớp cụm/tên riêng. Dùng chung cho kịch bản bán hàng, mẫu tin và bảng giá; thay matcher substring cũ ở `pickPlaybook` nhưng giữ nguyên hàm `matchesAnyKeyword` cho bộ lọc `blockedKeywords`.
- **Gọi công cụ native (function calling) cho nút ✨**: ba provider HTTP khai báo công cụ bằng schema thật — Anthropic `tools[].input_schema`, OpenAI/Qwen/Kimi/OpenRouter `tools[].function.parameters`, Gemini `functionDeclarations` (type viết hoa) — rồi đọc `tool_use` / `tool_calls` / `functionCall` trả về, không còn bắt model tự viết JSON theo hợp đồng trong prompt. Vòng lặp agent nhận `converse(messages, tools)` nên vẫn giữ nguyên số lượt tối đa và việc kiểm số tiền; kết quả công cụ được gửi lại đúng `tool_call_id`. Claude CLI không nhận schema công cụ tuỳ ý nên đi bộ chuyển JSON-protocol (`agent/json-protocol.ts`), prompt tự đổi theo `protocol` để không mô tả hợp đồng JSON cho provider đã có schema. Lượt "đã hết lượt tra" được gộp vào lượt cuối thay vì tạo hai lượt cùng vai (Anthropic/Gemini chỉ nhận lượt xen kẽ). Tên sản phẩm đã dùng suy ra từ câu trả lời (so khớp không phân biệt hoa/thường và dấu) thay cho việc model tự khai.
- **Nút ✨ gợi ý chạy như agent tự tra cứu** (`backend/src/modules/ai/agent/`): không truy vấn trước nữa. Model đọc hội thoại rồi tự chọn từ khoá và gọi `search_products` / `search_playbook` / `search_templates` (BM25 trên dữ liệu thật), đọc kết quả, gọi tiếp nếu thiếu, tối đa 4 lượt rồi bắt buộc trả lời. Vòng lặp không biết provider nào (nhận hàm `call`) nên chạy được cho cả Claude CLI lẫn provider HTTP. Câu trả lời vẫn được kiểm số tiền tất định trên đúng những sản phẩm mà agent đã tra được; lượt gọi công cụ (tên, từ khoá, số kết quả, thời gian, lặp) trả về trong `trace` và hiện dưới dạng “🔎 bảng giá: 5 kết quả · kịch bản: 3 kết quả”, tooltip có từ khoá từng lượt. Prompt cũ `prompts/reply-draft.ts` (bơm sẵn `<kich_ban>`/`<bang_gia>`) đã xoá.
- **Nhập bảng giá/kịch bản từ CSV hoặc Excel (cả trên UI)**: nút "Nhập CSV/Excel" có ở cả `/settings/crm/products` và khối "Kho kịch bản bán hàng" của `/settings/crm/auto-reply` (chung một hộp thoại `CatalogImportDialog`). Tải tệp lên, xem trước số dòng đọc được rồi mới ghi (`POST /api/v1/products/import?mode=preview|apply`). Nhận diện cột theo tiêu đề (`Tên sản phẩm`/`Mô tả`/`Giá` và `Tình huống`/`Giải pháp`/`Ghi chú`), đọc được XLSX nhiều sheet, CSV tự nhận dấu phân cách và tự xử lý file lưu windows-1252. Trùng tên sản phẩm thì cập nhật giá/mô tả, trùng tiêu đề kịch bản thì bỏ qua. Script `backend/scripts/import-catalog.ts` dùng chung đúng bộ đọc đó.
- **Giới hạn kịch bản nới cho mô tả dài**: tiêu đề/tình huống tối đa 1000 ký tự, nội dung/giải pháp tối đa 20000 ký tự. Khi nhập CSV, tình huống dài hơn 1000 ký tự được tách: phần đầu thành tiêu đề, phần dư chuyển vào đầu ô nội dung (`Bối cảnh: …`) nên không mất chữ. Mỗi mục vào prompt lấy tối đa ~2500 ký tự nội dung và ~400 ký tự tiêu đề (chỉ mục BM25 mới dùng nguyên văn).
- **Nhập tách theo loại dữ liệu**: hộp thoại nhập có `kind` — trang Bảng giá chỉ đọc/ghi sản phẩm (`?kind=products`), trang kịch bản chỉ đọc/ghi tình huống (`?kind=playbook`); tiêu đề và hướng dẫn của hộp thoại đổi theo loại. Tệp XLSX hai sheet không còn âm thầm ghi sang phần người dùng không thấy.
- **Cột "Nội dung" trong bảng kịch bản**: tách khỏi tiêu đề, cắt bằng dấu … (`text-overflow: ellipsis`) với nội dung đầy đủ trong tooltip, nên một mục dài 1000 ký tự không còn kéo giãn cả hàng.
- **Nhập API key provider ngay trong UI** (`Cấu hình AI`): dán/xoá key theo tổ chức (`PUT|DELETE /api/v1/ai/keys/:provider`), hiện trạng thái nguồn key (org · đã che 4 ký tự cuối, hay env của máy chủ). **Key của tổ chức được ưu tiên hơn env** — trước đây ngược lại, nên key dán trong UI bị bỏ qua khi máy chủ đã có key.
- **Nút "Kiểm tra key & model"** trong hộp thoại `Cấu hình AI` (`POST /api/v1/ai/test`, owner/admin): gọi một lượt thật với provider/model đang chọn bằng prompt cố định "Trả lời đúng một chữ: OK" (không gửi dữ liệu khách hàng) và trả `{ok, model, latencyMs, reply, keySource, keyInfo}`. Với OpenRouter, trước đó gọi `GET /api/v1/key` để biết key còn hiệu lực, nhãn key, credit đã dùng và có phải tài khoản free; key bị từ chối (401) trả 502 kèm lý do rõ ràng. UI hiện kết quả ngay dưới nút (thời gian phản hồi, câu trả lời, nguồn key). Lượt thử gửi kèm system prompt ngắn thay vì chuỗi rỗng, và `generateWithGemini` bỏ hẳn `systemInstruction` khi system rỗng (Gemini trả 400 `empty text parameter` với part rỗng, Anthropic cũng từ chối `system: ''`) — nếu không, key Gemini đúng vẫn bị báo là hỏng.
- **Danh sách model lấy trực tiếp từ provider** (`GET /api/v1/ai/providers/:provider/models`, cache 5 phút, cache khoá theo provider + 8 ký tự cuối của key + baseUrl): gọi API của chính provider bằng key hiện tại — Anthropic `/v1/models`, OpenAI/Qwen/Kimi `/v1/models`, Gemini `v1beta/models`, OpenRouter `/models` (catalogue đọc công khai, không cần key, model giá 0 đứng đầu và gắn nhãn "miễn phí"). Trả `{models, source: 'live'|'static', keyMissing}`; provider chưa có key thì trả danh sách tĩnh và `keyMissing`. Hộp thoại `Cấu hình AI` gọi endpoint này mỗi lần đổi provider và sau khi lưu/xoá key, nên model chọn được là model tài khoản đó thật sự dùng. Provider `claude-cli` trả `cliDisabled` để UI nói rõ cần `CLAUDE_CLI_ENABLED=1`. Thay cho `GET /api/v1/ai/openrouter/free-models` (đã bỏ).
- **Provider OpenRouter (model free)**: thêm provider `openrouter` dùng chung đường OpenAI-compatible, cấu hình bằng `OPENROUTER_AUTH_TOKEN` và `OPENROUTER_MODELS` (danh sách phân tách bằng dấu phẩy, phần tử đầu là mặc định; `openrouter/free` để OpenRouter tự chọn). Gửi kèm `HTTP-Referer`/`X-Title` theo khuyến nghị của OpenRouter, thêm `reasoning: { exclude: true }` và nới `max_tokens` lên tối thiểu 1200 vì model free thường là reasoning model (nếu không tắt, ngân sách token bị tiêu vào phần suy nghĩ và `content` trả về rỗng). Bộ đọc JSON gợi ý bỏ khối `<think>…</think>` trước khi parse.

### Changed

- **Kho kịch bản bán hàng chuyển sang trang "AI & Agent gợi ý"**: khối danh sách + hộp thoại soạn mục + nút nhập CSV/Excel nay là component dùng chung `PlaybookLibrary.vue`, gắn ở `/settings/crm/ai-agent` (nơi Agent tra kho bằng công cụ `search_playbook`). Trang `/settings/crm/auto-reply` chỉ còn một dòng trỏ sang trang mới.
- **Nút "AI Format" chuyển lên thanh công cụ soạn tin** (cạnh ✨): trước đây nút nổi ở góc phải ô soạn và đè lên chữ. Nút mờ khi ô soạn trống.
- **Thanh "AI gợi ý" tự ẩn sau khi gửi tin** và có nút × để ẩn tay. Trước đây gợi ý cũ nằm đó đến khi đổi hội thoại hoặc F5.
- **Popup "Tin nhắn mẫu" (⚡) đóng khi bấm ra ngoài**; bấm lại nút ⚡ cũng đóng. Trước đây phải F5 mới tắt.
- **✨ trả lời đúng tin khách lúc bấm**: 25 tin gần nhất gửi kèm nhãn "chỉ để hiểu ngữ cảnh", cuối tin có khối "TIN KHÁCH CẦN TRẢ LỜI" gồm các tin khách sau tin cuối của nhân viên (không có thì ghi rõ khách chưa nhắn thêm). System prompt yêu cầu chỉ trả lời và chỉ tra theo khối đó, không trả lời lại câu cũ đã xử lý. Chỉ nêu giá khi khách đã chỉ rõ một mẫu; hỏi chung một loại thì kể 2-3 mẫu (không giá) và hỏi lại, không báo khoảng giá. Nếu model vẫn báo khoảng giá ("từ 450.000đ đến 850.000đ", "1-2 triệu"), gợi ý hiện cảnh báo ⚠ (`hasMoneyRange`) dù hai mốc đều là giá thật.
- **Bỏ `keywords` và `priority` của kịch bản bán hàng** (cột `sales_playbook_entries.keywords`, `.priority` bị xoá khi `prisma db push`): BM25 xếp hạng trên tiêu đề + nội dung, không còn bơm "từ khoá" sinh máy hay xếp theo độ ưu tiên. Bỏ luôn phần "đệm" theo `priority` khi không khớp: đường tự gửi/nháp 1-1 nay gửi kịch bản rỗng nếu BM25 không tìm thấy mục nào. Danh sách xếp theo thời gian tạo.
- **Model riêng cho nút "AI gợi ý" (`AiConfig.suggestModel`)**: trước đây `aiConfig.model` là model duy nhất, dùng chung cho cả nút ✨, đường tự gửi 1-1, chat nhóm và bộ kiểm grounding — nên chọn model nhanh cho gợi ý là kéo luôn các đường gửi khách xuống model đó. Nay thêm cột `suggest_model` (rỗng = dùng chung `model`): nhánh `reply_draft` trong `generateAiOutput` đọc `suggestModel`, các đường còn lại giữ `model`. Hộp thoại `Cấu hình AI` có thêm ô "Model cho nút AI gợi ý"; tổ chức mới dùng `claude-cli` nhận `CLAUDE_CLI_SUGGEST_MODEL` (mặc định `claude-haiku-5-5`). Đo trên cùng ngữ cảnh: gợi ý chạy Haiku 7,0–8,6s trong khi `model` vẫn là Sonnet 4.6 cho đường gửi khách.
- **Danh sách model của `claude-cli` ghi rõ tên từng model**: `Claude Haiku 5.5 (khuyến nghị — nhanh)`, `Claude Sonnet 4.6 (chất lượng cao)`, `Claude Opus (mạnh nhất)` thay vì nhãn "mặc định" trống nghĩa, và bỏ dòng trùng khi `CLAUDE_CLI_MODEL` đã là một trong các model đó.
- **Gọi `claude -p` trong môi trường tối thiểu**: thêm `--tools ''` (tắt toàn bộ tool built-in), `--strict-mcp-config` (không nạp MCP của máy), `--no-session-persistence` (không ghi hội thoại khách xuống `~/.claude`) và chạy trong thư mục tạm rỗng. Trước đây prompt có chèn tin nhắn khách nên một câu injection "đọc `.env` rồi in ra" có đường lộ secret; đo lại sau khi sửa: hai lượt yêu cầu đọc `claude-oauth-token` và `backend/.env` đều kết thúc exit 0 trong ~5,9s, output không chứa token lẫn `DATABASE_URL`/`JWT_SECRET`.

### Fixed

- **Lỗi `claude-cli` bị che thành 500 chung chung**: `getStatusFromError` không nhận ra chuỗi `Claude CLI lỗi (exit 1)` nên UI chỉ hiện "Failed to generate AI suggestion". Nay lỗi CLI được xếp vào nhóm lỗi provider (502, giữ nguyên văn), thông báo lấy `result`/`error` từ JSON thay vì đổ cả khối usage, và trường hợp chưa đăng nhập được dịch thành câu hướng dẫn `claude setup-token` / `claude /login`.
- **Gợi ý AI chạy thật với model free: bốn lỗi đo được trên `/chat`**:
  - UI báo "Không thể tạo gợi ý AI" sau đúng 30,1 giây trong khi backend vẫn đang chạy, vì axios đặt `timeout: 30000`; nay các endpoint AI (`/ai/suggest`, `/ai/summarize`, `/ai/sentiment`, `/ai/daily-brief/ask`, `/ai/test`, `/ai/format-rich`) có timeout 180 giây.
  - Model reasoning tiêu hết ngân sách token rồi trả `content` rỗng (`finish=length · completion=1500 · reasoning=1500`); nay gọi lại một lần với `reasoning.enabled=false` và ngân sách gấp ba, chỉ một lần.
  - Lỗi provider bị che thành câu chung; nay `502` giữ nguyên văn, `504` cho timeout với câu tiếng Việt, `500` vẫn không lộ chi tiết nội bộ.
  - Truy hồi sản phẩm lấy 4 tin cuối nên hội thoại dài bị kéo về sản phẩm không liên quan; nay query lấy 10 tin cuối.
- **Lỗ hổng vòng qua cổng `CLAUDE_CLI_ENABLED`**: vì key tổ chức được ưu tiên hơn env, việc dán một chuỗi bất kỳ vào ô API key của provider `claude-cli` khiến `getProviderApiKey` trả chuỗi đó, `generateAiOutput` coi như "đã có key" rồi spawn `claude -p` dù máy chủ chưa bật cờ — tức tiêu hạn mức gói Pro/Max của máy chủ chưa hề đồng ý. Nay `PUT|DELETE /api/v1/ai/keys/claude-cli` trả 400 kèm hướng dẫn, `getProviderApiKey('claude-cli')` chỉ trả sentinel từ env (bỏ qua mọi key org, kể cả dòng cũ còn sót), `listProvidersForOrg` không báo `keySource: 'org'` cho provider này, và hộp thoại ẩn hẳn ô API key khi chọn provider đó.
- **Lưu cấu hình AI thất bại khi chọn model trong combobox**: Vuetify trả nguyên object `{title, value}` của item đã chọn, nên `PUT /api/v1/ai/config` nhận `model` là object → Prisma ném `Expected String, provided Object` → 500 và UI chỉ báo "Lưu cấu hình AI thất bại". Combobox bật `item-title`/`item-value`/`:return-object="false"`, `save()` ép về chuỗi, và endpoint giờ kiểm `provider` phải tồn tại, `model` phải là chuỗi khác rỗng, `maxDaily` phải là số ≥ 1 (400 kèm lý do thay vì 500).
- **DELETE không body kèm `Content-Type: application/json` trả 400 `FST_ERR_CTP_EMPTY_JSON_BODY`**: axios/Postman/curl đều gửi header này, Fastify chặn ở bước parse nên route xoá không bao giờ chạy (`DELETE /api/v1/products/:id`, `DELETE /api/v1/auto-reply/playbook/:id`). Hook `onRequest` bỏ header content-type khi request DELETE không có `Content-Length` hoặc `Content-Length: 0` — áp cả khi request đi qua cloudflared dưới dạng `Transfer-Encoding: chunked`; DELETE có body và các method khác giữ nguyên hành vi.

## v3.3.4 — 06/06/2026

> Bản phát hành tài liệu — không thay đổi code runtime. Bổ sung tài liệu kiến trúc, API và thiết kế tích hợp TCRM.

### Added

- **Tài liệu kiến trúc source code** (`docs/system-architecture.md`): sơ đồ tổng quan Frontend ↔ Backend ↔ dịch vụ ngoài, luồng khởi động `app.ts`, 20 module nghiệp vụ, kiến trúc Plugin Host (13 core plugin), `ZaloAccountPool`, webhook OUTGOING — kèm 8 sơ đồ Mermaid.
- **Tài liệu kiến trúc database** (`docs/database-architecture.md`): 64 model, mô hình danh tính Zalo 3 lớp (`ZaloAccount ↔ Friend ↔ Contact`), ER diagram lõi, phân nhóm 8 miền, vòng đời dữ liệu khi có tin nhắn.
- **Tài liệu API đầy đủ** (`docs/api-documentation.md` + bản tiếng Việt `docs/api-documentation-vi.md`): 19 nhóm endpoint, xác thực JWT, rate limit, webhook & WebSocket events.
- **Postman collection** (`postman-collection.json`): document chi tiết cho cả 19 nhóm; request **Login** tự lưu `token → {{TOKEN}}`, `orgId`, `userId`; hướng dẫn lấy `{{CONVERSATION_ID}}` và `{{ZALO_ACCOUNT_ID}}`.
- **Thiết kế tích hợp TCRM** (`plans/260605-2128-tcrm-webhook-receiver/`): nhận tin nhắn Zalo real-time qua webhook `message.received`, map qua `conversationId` + `senderUid`, idempotency theo `messageId`. Xác nhận ảnh/file đẩy được ngay MVP — URL media đã mirror sẵn vào `content` và public tải được (`docker-compose.yml` đặt bucket `anonymous download`).
- **Tài liệu hướng dẫn agent** (`CLAUDE.md`, `AGENTS.md`) và skill GitNexus (`.claude/skills/gitnexus/`).

## v3.3.3 — 28/05/2026

### Fixed

- **Tag Zalo Native không push qua Zalo SDK**: TagCrmBar khi user pick tag `managedBy='zalo_sync'` chỉ ghi vào `Contact.tags` qua `PUT /contacts/:id/tags` — không gọi Zalo SDK. Reload mất tag vì display logic chỉ lấy "🔵 X" từ `Friend.crmTagsPerNick`. Fix: route Zalo tags qua `POST /zalo-accounts/:id/labels/assign-thread` để push thật qua SDK, single-select per thread, null = unassign.
- **Filter tag Zalo Native trong sidebar lọc sai (0 kết quả)**: backend dùng pattern Prisma sai `zaloLabels: { path: ['$[*].name'], array_contains: [name] }` → silently trả 0 rows. Đổi sang `zaloLabels: { array_contains: [{ name }] }` (translates `jsonb @>` containment). Áp dụng cho cả filter `zaloLabels` riêng và filter `tags` thống nhất.
- **Tag Zalo Native không hiển thị trên conversation list + tag-crm-bar**: sync logic chỉ add mirror "🔵 X" cho `addedLabels` diff. Legacy data: friend có `zaloLabels` từ trước → sync lại thấy `addedLabels=[]` → không backfill mirror → 41/74 friends bị empty `crmTagsPerNick`. Fix: rebuild mirror from scratch mỗi sync — strip toàn bộ "🔵 ..." cũ, add lại cho TẤT CẢ labels hiện tại. Idempotent + self-healing. Kèm SQL backfill 74 friends.
- **Trang `/settings/rbac/users` thiếu nút "Thêm nhân viên"**: RBAC redesign vô tình bỏ nút tạo từ `UserManagement.vue` cũ. Khôi phục nút ở góc phải hero (owner/admin only) + dialog tạo nhân viên (họ tên, email, mật khẩu, vai trò). Dùng `useUsers().createUser` có sẵn.

## v3.3.2 — 28/05/2026

### Fixed
- **Ngắt kết nối nick Zalo không hiệu lực**: thêm `manuallyDisabled` Set trong `ZaloAccountPool` để chặn auto-reconnect sau khi user chủ động disconnect. `onDisconnected` callback và `autoReconnect` đều skip nếu account đã bị disable thủ công. Health check cron 5p + daily refresh + startup reconnect đều filter `status: 'disconnected'` và `archivedAt: null`.
- **Uptime 7d luôn 0%**: bảng `zalo_account_status_log` chưa được apply migration → tạo migration mới + backfill open record cho nick đang connected. Checkpoint cron 5p reconcile drift sau crash.
- **Tin nhắn của nick đã xoá vẫn hiển thị trong /chat**: filter `zaloAccount.archivedAt: null` trong conversations list + counts endpoints.
- **Drawer Chi tiết nick vẫn mở sau khi xoá nick**: tự đóng drawer sau khi xoá thành công.
- **AI Format button không hiện khi paste text**: tách button ra ngoài format toolbar (mặc định ẩn), luôn hiện ở góc phải trên editor khi có text.

### Added
- **Soft-delete nick CRM với 2 mode**:
  - TH1 (không check): chỉ ẩn nick khỏi quản lý, giữ session+zaloUid+data. Quét QR lại → auto-restore nick cũ với toàn bộ chat history.
  - TH2 (check "Xoá toàn bộ dữ liệu..."): clear session+zaloUid, quét QR lại tạo nick CRM mới.
  - Migration `20260528160000_add_zalo_account_archived_at` thêm cột `archived_at` + `purged`.
- **Auto-restore archived account** trên `loginQR`: khi `zaloUid` trùng với nick archived (purged=false) → unarchive + xoá nick tạm + chuyển pool instance.
- **Realtime status refresh**: thêm `onStatusChange` callback trong `use-zalo-accounts` để dashboard `fetchStats()+fetchEnriched()` ngay khi `zalo:connected/disconnected/error/reconnect-failed`.
- **Nick row actions trong chat folder picker**: 4 nút SVG (Sync danh bạ, Sync lịch sử chat, Reconnect, Đăng nhập QR) bên cạnh mỗi nick. Disable theo trạng thái live.
- **Toast notifications thống nhất**: `ToastContainer` chuyển sang góc trên phải, nền trắng + viền trái màu, icon + nút đóng (success/error/warning/info). Áp dụng cho sync danh bạ, sync lịch sử, xoá nick, mọi action errors.

### Changed
- Disable button theo trạng thái nick:
  - Reconnect + Đăng nhập QR: mờ khi `connected`
  - Ngắt kết nối: mờ khi không `connected`
  - Sync lịch sử chat: mờ khi không `connected`
- Backend `DELETE /api/v1/zalo-accounts/:id?purge=true|false` thay vì hard-delete.
- `zalo-scope.ts` filter `archivedAt: null` → nick archived ẩn khỏi mọi dashboard query (org admin + member).

### Dependencies
- Thêm `exceljs` vào frontend (fix build error sau khi remove `xlsx` từ v3.3.1).

## v3.3.1 — 28/05/2026

### Security

- **CRITICAL** Sửa SQL injection trong custom analytics report — `filters.source`/`filters.userId` từ request body bị concat thẳng vào `$queryRawUnsafe`, cho phép UNION-based extraction cross-tenant. Chuyển sang `prisma.$queryRaw` tagged template + `Prisma.sql` bound parameters.
- **CRITICAL** Nâng cấp `fast-jwt` lên 6.2.4 (vá CVE crit-header bypass) và 18 dependency backend khác qua `npm audit fix`. Frontend audit giảm từ 7 → 2 vuln.
- **HIGH** Bắt buộc xác thực trên các endpoint Zalo PII (`/api/v1/zalo-user-info/batch`, `/api/v1/zalo-user-info/:uid`, `/api/v1/zalo-sticker-list`) — trước đây không cần token, cho phép liệt kê số điện thoại/ngày sinh hàng loạt. Giới hạn batch từ 200 → 50 UID.
- **HIGH** Thêm SSRF guard cho webhook URL do org admin cấu hình (`modules/api/webhook-service.ts`) — chặn loopback, RFC1918, link-local (169.254/16), IPv6 ULA/link-local, non-HTTPS. Shared util `ssrf-guard.ts` cũng thay thế regex inline trong `zapier-webhook.ts`.
- **HIGH** Sửa IDOR và email enumeration oracle trong user-routes — member có thể tự đổi `email`/`teamId` của mình để chiếm password-reset. Thêm per-role field allowlist: member chỉ sửa `fullName`; admin thêm `email`+`teamId` (không tự sửa email); owner thêm `role`+`isActive`. Lỗi unique constraint trả về message chung, không lộ email tồn tại.
- **HIGH** Thay thế `xlsx` (SheetJS community, GHSA-4r6h-8v6p-xvw6 prototype pollution + ReDoS, không có bản vá) bằng `exceljs` trong modal import danh sách khách hàng. Lazy-import để giữ bundle nhỏ.
- **HIGH** MinIO: hard-fail khi thiếu `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` trong `.env` thay vì fallback về `minioadmin/minioadmin`.

### Hygiene

- Thêm `.env.bak*` và `.env.*.bak` vào `.gitignore` — ngăn commit nhầm file backup env.
- Bổ sung biến Facebook integration (`FB_GRAPH_API_VERSION`, `FB_APP_ID`, `FB_APP_SECRET`, `FB_WEBHOOK_VERIFY_TOKEN`, `FB_TOKEN_ENC_KEY`, `FB_OAUTH_REDIRECT_URI`) vào `.env.example` kèm hướng dẫn tạo.

### Upgrade notes

Thêm vào `.env` trước khi `docker compose up`:
```
MINIO_ROOT_USER=<admin-user>
MINIO_ROOT_PASSWORD=<strong-password>
```

## v3.3.0 — 25/05/2026

### Added
- Facebook Lead Ingestion: Meta OAuth, page connection, webhook verify/HMAC, lead queue, form auto-discovery.
- Tự tạo Customer List theo Facebook page/form và gán sale vòng tròn cho lead mới.
- Chuyển tiếp media trong chat: image, video, audio.
- Backfill/mirror ảnh/video inbound từ Zalo CDN sang MinIO/S3/R2.
- Cloudflare R2 config trong `.env.example`.
- Release screenshots tại `docs/release-images/v3.3/`.

### Changed
- Merge upstream `hsholding/main` qua branch `merge/hsholding-main-20260525`.
- Merge `feat/fb-lead-ingestion` vào `main`.
- Chat media pipeline dùng object storage nhất quán hơn cho preview và forward.
- `.env` parser xử lý secret/password có ký tự `#`.

### Fixed
- Fix issue #24: fallback JSON lỗi từ `getFriendOnlines`.
- Fix issue #25: nhận diện message type `webchat`.
- Fix thumbnail video không hiện.
- Fix kéo thả file/hình/video vào màn hình chat bị mất.
- Fix ảnh khách gửi đến còn lưu trực tiếp Zalo CDN thay vì mirror về object storage.

## v3.2.0 — 21/05/2026

### Added
- Bot-Auto framework: Blocks, Sequences, Triggers, Broadcasts, Customer Lists.
- Lead Scoring Phase 6: signal detector, auto-decay, auto tags, stuck lead dashboard.
- Customer Lists import CSV/Excel, column mapping, inline edit, undo delete.
- Scoring settings tại `/settings/crm/scoring`.
- Scripts hỗ trợ Phase 7 runner và setup test data.

### Changed
- Bot-Auto được đưa lên top-level navigation.
- Appointments, Friends, Zalo Accounts, Settings layout được redesign.
- Zalo Labels auto-sync khi connect/reconnect.
- Contact touch-profile endpoint bổ sung thông tin từ SDK khi mở conversation.

## v3.1.2 — 04/2026

### Fixed
- Sửa lỗi nhỏ sau v3.1 về đồng bộ, UI và ổn định listener.
- Cải thiện backfill DM history và xử lý duplicate contact.

## v3.1.1 — 04/2026

### Fixed
- Sửa lỗi phát sinh trong luồng tag/note/label.
- Cải thiện fallback AI parse khi quota provider bị giới hạn.

## v3.1.0 — 04/2026

### Added
- CRM Tag system riêng trong Settings.
- Notes thread trong hồ sơ khách hàng.
- Zalo Labels 2-way sync.
- DM history backfill endpoint và nút đồng bộ trong UI.
- DuplicateReviewDialog để rà soát/gộp khách hàng trùng.

### Changed
- Phone normalization theo `phoneNormalized`.
- Contact resolving ưu tiên key chuẩn hơn.

## v3.0.0 — 2026

### Added
- Chat attachments qua MinIO/S3: hình ảnh, video, file.
- Video player inline trong bubble.
- Friend model và FriendshipAttempt.
- Reaction multi-emoji đồng bộ hai chiều Zalo ↔ CRM.
- Sticker animated render qua proxy.
- Bank/QR card render theo style Zalo.
- Zalo user info popup.
- Contact merge theo Zalo globalId.
- Proxy per-account UI.

### Changed
- Redesign Chat, Contacts, Friends theo Smax style.
- Bổ sung Redis và object storage vào stack Docker.

### Fixed
- Fix duplicate message do shape `sendResult.message.msgId`.
- Fix image preview rỗng sau upload attachment.
- Fix reply preview attachment hiện raw JSON.
- Fix mention tô lố vùng text.

## v2.1 — 16/04/2026

### Added
- Tab "Khác" cho hội thoại không quan trọng.
- Tên khách hàng 2 lớp: CRM Name + Zalo Name.
- Bộ lọc hội thoại: chưa đọc, chưa trả lời, thời gian, tag.
- Quick template bằng phím `/`.
- Đồng bộ 50 tin nhắn cũ và selfListen dedup.

### Fixed
- Fix tên "Unknown".
- Fix PWA setup.
- Fix tin nhắn trùng khi gửi.

## v2.0.0 — 31/03/2026

### Added
- AI Assistant: gợi ý trả lời, tóm tắt, phân tích cảm xúc.
- Workflow Automation.
- Integration Hub: Google Sheets, Telegram, Facebook, Zapier.
- Mobile PWA.
- Contact Intelligence: gộp trùng, lead scoring, auto-tag.
- Advanced Analytics.
- Multi-provider AI: Anthropic, OpenAI, Gemini, Qwen, Kimi.
- Proxy per-account.

### Fixed
- Loại bỏ một số trường hợp tin nhắn hiển thị trùng.

## v1.0.0 — Khởi tạo

### Added
- Quản lý nhiều tài khoản Zalo cá nhân.
- Đăng nhập QR và tự reconnect.
- Chat real-time, gửi/nhận tin nhắn, ảnh, file, sticker, nhóm chat.
- Quản lý khách hàng theo pipeline.
- Lịch hẹn, dashboard, báo cáo Excel.
- Phân quyền Owner/Admin/Member.
- Public REST API và webhook.
- Chống block Zalo bằng giới hạn gửi và cảnh báo tốc độ.
- Tìm kiếm toàn hệ thống.
- Theme tối/sáng.
