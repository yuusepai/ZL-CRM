<template>
  <div class="ag-settings">
    <div class="ag-title">
      <h2>AI &amp; Agent gợi ý</h2>
      <p>
        Cấu hình model, API key và cách Agent soạn câu trả lời khi nhân viên bấm
        nút "AI gợi ý" (✨). Agent không tự gửi tin — nó soạn nháp để nhân viên đọc rồi gửi.
      </p>
    </div>

    <v-alert v-if="loadError" type="error" density="compact" variant="tonal" class="mb-4">{{ loadError }}</v-alert>
    <v-alert v-if="saveError" type="error" density="compact" variant="tonal" class="mb-4">{{ saveError }}</v-alert>
    <v-alert v-if="saved" type="success" density="compact" variant="tonal" class="mb-4">Đã lưu cấu hình Agent.</v-alert>

    <!-- ── Kết nối provider ─────────────────────────────────────────── -->
    <v-card variant="outlined" class="mb-4">
      <v-card-title class="text-body-1 d-flex align-center">
        Kết nối AI
        <v-spacer />
        <v-btn size="small" variant="tonal" color="primary" @click="showAiConfig = true">Cấu hình AI</v-btn>
      </v-card-title>
      <v-card-text>
        <v-row dense>
          <v-col cols="12" sm="4">
            <div class="ag-label">Provider</div>
            <div class="ag-value">{{ aiConfig?.provider || '—' }}</div>
          </v-col>
          <v-col cols="12" sm="4">
            <div class="ag-label">Model</div>
            <div class="ag-value">{{ aiConfig?.model || '—' }}</div>
          </v-col>
          <v-col cols="12" sm="4">
            <div class="ag-label">Trạng thái</div>
            <div class="ag-value">
              {{ aiConfig?.enabled ? 'Đang bật' : 'Đang tắt' }} · quota {{ usedToday }}/{{ aiConfig?.maxDaily ?? 0 }} hôm nay
            </div>
          </v-col>
        </v-row>
        <v-alert v-if="keyMissing" type="warning" density="compact" variant="tonal" class="mt-3">
          Chưa có API key cho provider đang chọn. Mở "Cấu hình AI" để dán key — với OpenRouter thì key lấy ở
          <a href="https://openrouter.ai/keys" target="_blank" rel="noopener">openrouter.ai/keys</a>, và danh sách model
          miễn phí chọn ngay trong dialog.
        </v-alert>
      </v-card-text>
    </v-card>

    <!-- ── Hướng dẫn cho Agent ──────────────────────────────────────── -->
    <v-card variant="outlined" class="mb-4">
      <v-card-title class="text-body-1">Hướng dẫn cho Agent</v-card-title>
      <v-card-text>
        <p class="text-body-2 text-medium-emphasis mb-2">
          Phần này được nối vào cuối system prompt, sau các quy tắc an toàn (luật giá, không bịa thông tin).
          Hướng dẫn riêng không thể nới lỏng luật giá — mọi con số vẫn phải khớp bảng giá sản phẩm.
        </p>
        <div class="ag-chips mb-2">
          <v-chip
            v-for="preset in presets"
            :key="preset.label"
            size="small"
            variant="outlined"
            @click="addPreset(preset.text)"
          >
            {{ preset.label }}
          </v-chip>
        </div>
        <v-textarea
          v-model="form.agentInstructions"
          rows="7"
          variant="outlined"
          density="compact"
          placeholder="Ví dụ: Luôn xưng 'em' và gọi khách là 'anh/chị'. Không dùng emoji. Kết thúc bằng một câu hỏi mở. Ưu tiên nhắc bảo hành 12 tháng khi khách phân vân."
          counter="4000"
          maxlength="4000"
          hide-details="auto"
        />
        <div class="ag-toggle-row mt-3">
          <v-switch v-model="form.allowPrices" color="primary" density="compact" hide-details inset />
          <div class="ag-toggle-text">
            <strong>Cho phép nêu giá</strong>
            <span>Tắt thì Agent không có công cụ tra bảng giá, nên không thể nêu con số tiền nào.</span>
          </div>
        </div>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn color="primary" :loading="saving" @click="save">Lưu thay đổi</v-btn>
      </v-card-actions>
    </v-card>

    <!-- ── Kho kịch bản: dữ liệu Agent tra bằng công cụ ─────────────── -->
    <PlaybookLibrary />

    <AiConfigDialog v-model="showAiConfig" :config="aiDialogConfig" :loading="false" @save="saveAiConfig" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@/api';
import AiConfigDialog from '@/components/ai/ai-config-dialog.vue';
import PlaybookLibrary from '@/components/settings/PlaybookLibrary.vue';

type AgentConfig = { agentInstructions: string | null; allowPrices: boolean };

type AiConfig = { provider: string; model: string; suggestModel?: string | null; maxDaily: number; enabled: boolean; hasAnthropicKey?: boolean; hasGeminiKey?: boolean };

const form = reactive<AgentConfig>({ agentInstructions: null, allowPrices: true });

const aiConfig = ref<AiConfig | null>(null);
const usedToday = ref(0);
const loadError = ref('');
const saveError = ref('');
const saved = ref(false);
const saving = ref(false);
const showAiConfig = ref(false);

const presets = [
  { label: 'Giọng thân thiện', text: 'Giọng thân thiện, gần gũi; xưng "em" và gọi khách là "anh/chị".' },
  { label: 'Không emoji', text: 'Không dùng emoji trong câu trả lời.' },
  { label: 'Ngắn gọn', text: 'Tối đa 2 câu, đi thẳng vào câu hỏi của khách.' },
  { label: 'Kết bằng câu hỏi', text: 'Luôn kết thúc bằng một câu hỏi mở để giữ cuộc trò chuyện.' },
  { label: 'Nhắc bảo hành', text: 'Khi khách phân vân về giá, nhắc bảo hành 12 tháng và trả góp 0%.' },
];

const aiDialogConfig = computed(() => ({
  provider: aiConfig.value?.provider ?? 'anthropic',
  model: aiConfig.value?.model ?? '',
  suggestModel: aiConfig.value?.suggestModel ?? null,
  maxDaily: aiConfig.value?.maxDaily ?? 500,
  enabled: aiConfig.value?.enabled ?? true,
}));

const keyMissing = computed(() => {
  const cfg = aiConfig.value;
  if (!cfg) return false;
  if (cfg.provider === 'anthropic') return cfg.hasAnthropicKey === false;
  if (cfg.provider === 'gemini') return cfg.hasGeminiKey === false;
  return false;
});

function applyConfig(data: AgentConfig) {
  form.agentInstructions = data.agentInstructions;
  form.allowPrices = data.allowPrices;
}

async function loadAiConfig() {
  try {
    const [cfg, usage] = await Promise.all([api.get('/ai/config'), api.get('/ai/usage')]);
    aiConfig.value = cfg.data as AiConfig;
    usedToday.value = (usage.data as { usedToday: number }).usedToday;
  } catch {
    aiConfig.value = null;
  }
}

async function load() {
  loadError.value = '';
  try {
    const { data } = await api.get('/ai/agent-config');
    applyConfig(data as AgentConfig);
  } catch {
    loadError.value = 'Không tải được cấu hình Agent.';
  }
  await loadAiConfig();
}

function addPreset(text: string) {
  const current = (form.agentInstructions ?? '').trim();
  form.agentInstructions = current ? `${current}\n${text}` : text;
}

async function save() {
  saving.value = true;
  saveError.value = '';
  saved.value = false;
  try {
    const { data } = await api.put('/ai/agent-config', {
      agentInstructions: form.agentInstructions,
      allowPrices: form.allowPrices,
    });
    applyConfig(data as AgentConfig);
    saved.value = true;
  } catch {
    saveError.value = 'Lưu thất bại. Kiểm tra quyền owner/admin và thử lại.';
  } finally {
    saving.value = false;
  }
}

async function saveAiConfig(value: { provider: string; model: string; suggestModel: string | null; maxDaily: number; enabled: boolean }) {
  try {
    await api.put('/ai/config', value);
    showAiConfig.value = false;
    await loadAiConfig();
  } catch {
    saveError.value = 'Không lưu được cấu hình AI.';
  }
}

onMounted(load);
</script>

<style scoped>
.ag-settings {
  max-width: 1040px;
}
.ag-title h2 {
  font-size: 20px;
  font-weight: 600;
  margin-bottom: 4px;
}
.ag-title p {
  font-size: 13px;
  color: #6b7785;
  margin-bottom: 16px;
}
.ag-label {
  font-size: 12px;
  color: #6b7785;
  margin-bottom: 2px;
}
.ag-value {
  font-size: 14px;
  font-weight: 500;
}
.ag-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ag-toggle-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.ag-toggle-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  font-size: 12px;
}
.ag-toggle-text span {
  color: #6b7785;
}
</style>
