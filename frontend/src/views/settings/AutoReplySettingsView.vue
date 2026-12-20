<!--
  AutoReplySettingsView.vue — cài đặt trả lời tự động theo ngữ cảnh + kho kịch bản.

  Tính năng chạy ở chế độ SOẠN NHÁP: AI viết sẵn câu trả lời khi khách nhắn tin,
  nhân viên đọc rồi mới gửi. Trang này bật/tắt, đặt hàng rào an toàn, và quản lý
  kho kịch bản bán hàng mà AI phải bám theo khi nói về giá và chính sách.
-->
<template>
  <div class="ar-settings">
    <div class="ar-title">
      <h2>Trả lời tự động theo ngữ cảnh</h2>
      <p>
        AI đọc lịch sử chat, hồ sơ khách và kho kịch bản bên dưới rồi soạn sẵn câu trả lời.
        Nháp hiện ngay trong khung chat — nhân viên đọc lại rồi mới bấm gửi.
        Khối "AI tự gửi" bên dưới cho phép AI gửi thẳng cho khách được chọn, mặc định tắt.
      </p>
    </div>

    <DirectAutoReplyCard />

    <v-alert v-if="loadError" type="error" density="compact" class="mb-4">{{ loadError }}</v-alert>

    <!-- ════════ Bật/tắt + hàng rào ════════ -->
    <v-card variant="outlined" class="mb-5">
      <v-card-text>
        <v-switch
          v-model="config.enabled"
          color="primary"
          inset
          hide-details
          class="mb-2"
          :label="config.enabled ? 'Đang bật — AI soạn nháp khi khách nhắn tin' : 'Đang tắt'"
        />

        <v-divider class="my-4" />

        <div class="ar-grid">
          <v-select
            v-model="config.accountIds"
            :items="accountItems"
            label="Áp dụng cho nick Zalo"
            multiple
            chips
            closable-chips
            hint="Để trống = mọi nick. Nick đang bật Riêng tư luôn bị loại."
            persistent-hint
          />

          <div class="ar-hours">
            <v-text-field v-model.number="config.hourStart" type="number" label="Từ giờ" min="0" max="23" density="comfortable" />
            <span class="ar-dash">→</span>
            <v-text-field v-model.number="config.hourEnd" type="number" label="Đến giờ" min="0" max="23" density="comfortable" />
          </div>

          <v-text-field
            v-model.number="config.maxDraftsPerDay"
            type="number" min="1"
            label="Tối đa bao nhiêu nháp mỗi ngày"
            hint="Chặn đốt quota AI khi tin về dồn dập"
            persistent-hint
          />

          <v-text-field
            v-model.number="config.skipIfStaffRepliedWithinMin"
            type="number" min="0"
            label="Bỏ qua nếu nhân viên vừa trả lời (phút)"
            hint="Đang có người trực thì để người trực làm"
            persistent-hint
          />

          <v-text-field
            v-model.number="config.minGapSeconds"
            type="number" min="0"
            label="Nghỉ giữa hai nháp cùng hội thoại (giây)"
            hint="Khách nhắn liên tiếp thì không soạn dồn"
            persistent-hint
          />

          <v-text-field
            v-model.number="config.draftTtlMinutes"
            type="number" min="5"
            label="Nháp hết hạn sau (phút)"
            hint="Quá hạn thì không hiện nữa vì ngữ cảnh đã cũ"
            persistent-hint
          />
        </div>

        <v-combobox
          v-model="config.blockedKeywords"
          label="Từ khoá để người thật xử lý"
          multiple chips closable-chips
          class="mt-4"
          hint="Khách nhắn trúng những từ này thì AI không soạn nháp. Gõ rồi nhấn Enter để thêm."
          persistent-hint
        />

        <v-textarea
          v-model="config.extraInstruction"
          label="Lời dặn riêng cho AI"
          rows="3"
          class="mt-4"
          counter="2000"
          hint="Ví dụ: xưng em gọi khách là anh/chị, không nêu giá qua chat, luôn mời khách để lại số điện thoại."
          persistent-hint
        />
      </v-card-text>
      <v-card-actions>
        <div v-if="stats" class="ar-stats">
          7 ngày qua: {{ stats.total }} nháp · dùng {{ stats.used }} ({{ stats.usedRate }}%) · bỏ {{ stats.dismissed }}
        </div>
        <v-spacer />
        <v-btn color="primary" :loading="saving" @click="save">Lưu cài đặt</v-btn>
      </v-card-actions>
    </v-card>

    <!-- Kho kịch bản đã chuyển sang trang riêng vì nó là dữ liệu Agent tra bằng công cụ. -->
    <v-card variant="outlined">
      <v-card-title class="text-body-1">Kho kịch bản bán hàng</v-card-title>
      <v-card-text class="text-body-2">
        Kho kịch bản (xử lý "đắt quá", chính sách bảo hành, bảng giá…) nay nằm ở
        <router-link to="/settings/crm/ai-agent">Cài đặt → AI &amp; Agent gợi ý</router-link>,
        nơi Agent tra nó bằng công cụ khi soạn gợi ý.
      </v-card-text>
    </v-card>

  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted } from 'vue';
import { api } from '@/api';
import { useToast } from '@/composables/use-toast';
import DirectAutoReplyCard from '@/components/settings/DirectAutoReplyCard.vue';

const toast = useToast();

const config = reactive({
  enabled: false,
  accountIds: [] as string[],
  hourStart: 7,
  hourEnd: 22,
  maxDraftsPerDay: 200,
  minGapSeconds: 90,
  skipIfStaffRepliedWithinMin: 3,
  draftTtlMinutes: 120,
  blockedKeywords: [] as string[],
  extraInstruction: '' as string | null,
});

const accountItems = ref<Array<{ title: string; value: string }>>([]);
const stats = ref<{ total: number; used: number; dismissed: number; usedRate: number } | null>(null);
const saving = ref(false);
const loadError = ref('');


function errorText(err: unknown, fallback: string) {
  const res = (err as { response?: { data?: { error?: string } } })?.response;
  return res?.data?.error || fallback;
}

async function loadAll() {
  try {
    const [cfg, st, accounts] = await Promise.all([
      api.get('/auto-reply/config'),
      api.get('/auto-reply/stats').catch(() => ({ data: null })),
      api.get('/zalo-accounts').catch(() => ({ data: [] })),
    ]);
    Object.assign(config, cfg.data, { extraInstruction: cfg.data.extraInstruction ?? '' });
    stats.value = st.data;
    const list = Array.isArray(accounts.data) ? accounts.data : (accounts.data?.items ?? []);
    accountItems.value = list.map((a: { id: string; displayName?: string; phone?: string }) => ({
      title: a.displayName || a.phone || a.id.slice(0, 8),
      value: a.id,
    }));
  } catch (err) {
    loadError.value = errorText(err, 'Không tải được cài đặt');
  }
}

async function save() {
  saving.value = true;
  try {
    // Khối "AI tự gửi" và công tắc nhóm có nơi quản lý riêng: không gửi lại giá trị cũ đè lên.
    const own = Object.fromEntries(Object.entries(config).filter(([k]) => !k.startsWith('direct') && k !== 'groupEnabled'));
    const res = await api.put('/auto-reply/config', {
      ...own,
      extraInstruction: config.extraInstruction?.trim() ? config.extraInstruction : null,
    });
    Object.assign(config, res.data, { extraInstruction: res.data.extraInstruction ?? '' });
    toast.push('Đã lưu cài đặt', 'success');
  } catch (err) {
    toast.push(errorText(err, 'Không lưu được cài đặt'), 'error');
  } finally {
    saving.value = false;
  }
}

onMounted(loadAll);
</script>

<style scoped>
.ar-settings { padding: 4px 2px 32px; }
.ar-title h2 { font-size: 19px; font-weight: 600; margin-bottom: 4px; }
.ar-title p { font-size: 13px; opacity: 0.72; max-width: 760px; margin-bottom: 18px; line-height: 1.55; }

.ar-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 4px 20px;
}
.ar-hours { display: flex; align-items: center; gap: 10px; }
.ar-dash { opacity: 0.5; margin-top: -18px; }

.ar-stats { font-size: 12px; opacity: 0.7; padding-left: 8px; }

/* Theme sáng của repo tô rãnh công tắc lúc TẮT gần như trắng → vô hình trên nền trắng.
   Ép màu xám rõ cho trạng thái tắt; lúc bật để Vuetify tô theo color. */
.ar-settings :deep(.v-selection-control:not(.v-selection-control--dirty) .v-switch__track) {
  background-color: #aeb6c2 !important;
  opacity: 1 !important;
}
.ar-settings :deep(.v-switch__thumb) { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); }
</style>
