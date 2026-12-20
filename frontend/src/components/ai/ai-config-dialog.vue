<template>
  <v-dialog :model-value="modelValue" max-width="560" @update:model-value="$emit('update:modelValue', $event)">
    <v-card>
      <v-card-title>Cấu hình AI</v-card-title>
      <v-card-text>
        <v-progress-linear v-if="loadingProviders" indeterminate class="mb-4" />

        <v-select
          v-model="local.provider"
          :items="providerItems"
          label="Provider"
          class="mb-3"
          :disabled="loadingProviders"
          @update:model-value="onProviderChange"
        />

        <!-- API key: dán ngay ở đây, lưu theo tổ chức và ưu tiên hơn key trong env.
             claude-cli không dùng key nên ẩn hẳn phần này, tránh dán nhầm chuỗi vô nghĩa. -->
        <v-alert v-if="selectedProvider" density="compact" variant="tonal" :type="keyAlert.type" class="mb-3">
          {{ keyAlert.text }}
        </v-alert>
        <div v-if="local.provider !== 'claude-cli'" class="d-flex align-start ga-2 mb-3">
          <v-text-field
            v-model="apiKeyInput"
            label="API key"
            :append-inner-icon="showKey ? 'mdi-eye-off' : 'mdi-eye'"
            :type="showKey ? 'text' : 'password'"
            density="compact"
            hide-details
            :disabled="savingKey"
            @click:append-inner="showKey = !showKey"
          />
          <v-btn
            color="primary"
            variant="tonal"
            :disabled="!apiKeyInput.trim() || savingKey"
            :loading="savingKey"
            @click="saveKey"
          >
            Lưu key
          </v-btn>
        </div>
        <div v-if="local.provider !== 'claude-cli' && selectedProvider?.keySource === 'org'" class="mb-3">
          <v-btn size="x-small" variant="text" color="error" :disabled="savingKey" @click="clearKey">
            Xoá key đã lưu của tổ chức
          </v-btn>
        </div>

        <v-combobox
          v-model="local.model"
          :items="modelOptions"
          item-title="title"
          item-value="value"
          :return-object="false"
          label="Model"
          class="mb-3"
          :disabled="loadingProviders"
          :hint="modelHint"
          persistent-hint
          :loading="loadingModels"
        />

        <!-- Nút "AI gợi ý" thường cần nhanh hơn đường tự gửi, nên có model riêng. -->
        <v-combobox
          v-model="local.suggestModel"
          :items="suggestModelOptions"
          item-title="title"
          item-value="value"
          :return-object="false"
          label="Model cho nút AI gợi ý (để trống = dùng model trên)"
          clearable
          class="mb-3"
          :disabled="loadingProviders"
          hint="Gợi ý trả lời là việc ngắn: model nhỏ trả lời nhanh hơn nhiều mà vẫn đủ ý. Đường tự gửi và chat nhóm vẫn dùng model ở trên."
          persistent-hint
          :loading="loadingModels"
        />

        <div class="d-flex align-center ga-2 mb-2">
          <v-btn size="small" variant="tonal" prepend-icon="mdi-connection" :loading="testing" :disabled="!local.model" @click="testConnection">
            Kiểm tra key &amp; model
          </v-btn>
          <span class="text-caption text-medium-emphasis">Gọi thử một lượt thật (không dùng dữ liệu khách hàng)</span>
        </div>
        <v-alert v-if="testResult" density="compact" variant="tonal" :type="testResult.ok ? 'success' : 'error'" class="mb-3">
          <div>{{ testResult.text }}</div>
          <div v-if="testResult.detail" class="text-caption">{{ testResult.detail }}</div>
        </v-alert>

        <v-text-field
          v-model.number="local.maxDaily"
          type="number"
          label="Quota mỗi ngày"
          :min="1"
          :rules="[(v) => v >= 1 || 'Tối thiểu 1']"
          class="mb-3"
          hint="Mỗi lần bấm ✨ có thể gọi model tới 5 lần (tối đa 4 lượt tra công cụ + 1 lượt trả lời) nhưng chỉ tính 1 vào quota này."
          persistent-hint
        />
        <v-switch v-model="local.enabled" label="Bật AI" inset color="primary" class="mt-4" />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="$emit('update:modelValue', false)">Đóng</v-btn>
        <v-btn color="primary" :loading="loading" :disabled="!local.model" @click="save">Lưu</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { api } from '@/api';

type ProviderModel = { title: string; value: string };
type ProviderInfo = {
  id: string;
  name: string;
  models: ProviderModel[];
  keySource: 'org' | 'env' | null;
  keyMasked: string | null;
};
type ProviderModelsResponse = {
  models: ProviderModel[];
  source: 'live' | 'static';
  keyMissing?: boolean;
  keySource?: 'org' | 'env' | null;
  cliDisabled?: boolean;
};

const props = defineProps<{
  modelValue: boolean;
  loading: boolean;
  config: { provider: string; model: string; suggestModel?: string | null; maxDaily: number; enabled: boolean };
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  save: [value: { provider: string; model: string; suggestModel: string | null; maxDaily: number; enabled: boolean }];
}>();

const providers = ref<ProviderInfo[]>([]);
const loadingProviders = ref(false);
const loadingModels = ref(false);
const savingKey = ref(false);
const apiKeyInput = ref('');
const showKey = ref(false);
const liveModels = ref<ProviderModel[]>([]);
const modelsSource = ref<'live' | 'static'>('static');
const modelsKeyMissing = ref(false);
const modelsKeySource = ref<'org' | 'env' | null>(null);
const modelsCliDisabled = ref(false);
const modelsError = ref('');
const testing = ref(false);
const testResult = ref<{ ok: boolean; text: string; detail?: string } | null>(null);

const local = reactive({ provider: 'anthropic', model: '', suggestModel: '' as string | null, maxDaily: 500, enabled: true });

const providerItems = computed(() => providers.value.map((p) => ({ title: p.name, value: p.id })));
const selectedProvider = computed(() => providers.value.find((p) => p.id === local.provider) ?? null);

const modelOptions = computed(() => (liveModels.value.length > 0 ? liveModels.value : selectedProvider.value?.models ?? []));
const suggestModelOptions = modelOptions;

const modelHint = computed(() => {
  if (modelsError.value) return modelsError.value;
  if (local.provider === 'claude-cli') {
    return modelsCliDisabled.value
      ? 'Provider này chạy bằng gói cước Claude trên máy chủ: cần bật CLAUDE_CLI_ENABLED=1 và đăng nhập `claude /login` rồi khởi động lại backend.'
      : 'Chạy bằng Claude Code CLI đã đăng nhập trên máy chủ — mỗi lần gọi trừ hạn mức gói cước, không dùng API key. Lưu ý: CLI không nhận temperature/maxTokens nên hai tham số này bị bỏ qua, độ dài do prompt quyết định.';
  }
  if (modelsKeySource.value === null) {
    return modelsSource.value === 'live'
      ? 'Danh sách đọc từ catalogue công khai của OpenRouter (không cần key). Dán key để gọi được model.'
      : 'Chưa có key cho provider này. Dán key ở trên để dùng được AI.';
  }
  if (modelsSource.value === 'live') return `Danh sách model lấy trực tiếp từ ${selectedProvider.value?.name ?? 'provider'} bằng key hiện tại. Gõ id bất kỳ nếu muốn model khác.`;
  return 'Model cấu hình sẵn trên máy chủ. Dán key để tải danh sách thật của tài khoản.';
});

const keyAlert = computed(() => {
  const provider = selectedProvider.value;
  if (!provider) return { type: 'info' as const, text: '' };
  if (provider.id === 'claude-cli') {
    return modelsCliDisabled.value
      ? {
          type: 'warning' as const,
          text: 'Provider này không dùng API key. Cần bật CLAUDE_CLI_ENABLED=1 trên máy chủ (kèm `claude /login` bằng gói cước) rồi khởi động lại backend.',
        }
      : {
          type: 'info' as const,
          text: 'Chạy bằng Claude Code CLI đã đăng nhập trên máy chủ: mỗi lần gọi trừ hạn mức gói cước, không dùng API key.',
        };
  }
  if (provider.keySource === 'org') {
    return { type: 'success' as const, text: `Đang dùng key đã lưu cho tổ chức (${provider.keyMasked}).` };
  }
  if (provider.keySource === 'env') {
    return { type: 'info' as const, text: 'Đang dùng key cấu hình sẵn trên máy chủ. Dán key ở dưới nếu muốn dùng key riêng của tổ chức (sẽ ưu tiên hơn).' };
  }
  return { type: 'warning' as const, text: 'Chưa có key cho provider này. Dán key để dùng được AI.' };
});

async function fetchProviders() {
  loadingProviders.value = true;
  try {
    providers.value = (await api.get('/ai/providers')).data as ProviderInfo[];
  } catch {
    providers.value = [];
  } finally {
    loadingProviders.value = false;
  }
}

async function fetchProviderModels() {
  const provider = local.provider;
  loadingModels.value = true;
  modelsError.value = '';
  try {
    const data = (await api.get(`/ai/providers/${provider}/models`)).data as ProviderModelsResponse;
    /* Người dùng có thể đã đổi provider trong lúc chờ mạng. */
    if (provider !== local.provider) return;
    liveModels.value = data.models ?? [];
    modelsSource.value = data.source;
    modelsKeyMissing.value = Boolean(data.keyMissing);
    modelsCliDisabled.value = Boolean(data.cliDisabled);
    modelsKeySource.value = data.keySource ?? (data.keyMissing ? null : modelsKeySource.value);
    if (!local.model && liveModels.value.length > 0) local.model = liveModels.value[0].value;
  } catch (err) {
    if (provider !== local.provider) return;
    liveModels.value = [];
    modelsSource.value = 'static';
    modelsKeyMissing.value = false;
    const detail = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
    modelsError.value = detail ?? 'Không lấy được danh sách model của provider này.';
  } finally {
    loadingModels.value = false;
  }
}

function onProviderChange() {
  liveModels.value = [];
  modelsSource.value = 'static';
  modelsKeyMissing.value = false;
  modelsKeySource.value = null;
  modelsCliDisabled.value = false;
  modelsError.value = '';
  local.model = '';
  void fetchProviderModels();
}

async function saveKey() {
  const key = apiKeyInput.value.trim();
  if (!key) return;
  savingKey.value = true;
  try {
    const updated = (await api.put(`/ai/keys/${local.provider}`, { apiKey: key })).data as ProviderInfo | null;
    void fetchProviderModels();
    if (updated) providers.value = providers.value.map((p) => (p.id === updated.id ? { ...p, ...updated } : p));
    apiKeyInput.value = '';
  } finally {
    savingKey.value = false;
  }
}

async function clearKey() {
  savingKey.value = true;
  try {
    const updated = (await api.delete(`/ai/keys/${local.provider}`)).data as ProviderInfo | null;
    if (updated) providers.value = providers.value.map((p) => (p.id === updated.id ? { ...p, ...updated } : p));
    void fetchProviderModels();
  } finally {
    savingKey.value = false;
  }
}

async function testConnection() {
  testing.value = true;
  testResult.value = null;
  try {
    const data = (await api.post('/ai/test', { provider: local.provider, model: local.model })).data as {
      ok: boolean;
      model: string;
      latencyMs: number;
      reply: string;
      keySource: 'org' | 'env' | null;
      keyInfo?: { label: string | null; usage: number | null; isFreeTier: boolean | null; limit: number | null };
    };
    const source = data.keySource === 'org' ? 'key tổ chức' : data.keySource === 'env' ? 'key máy chủ' : 'không rõ nguồn key';
    const key = data.keyInfo
      ? `Key "${data.keyInfo.label ?? '—'}" hợp lệ · đã dùng ${data.keyInfo.usage ?? 0} credit${data.keyInfo.isFreeTier ? ' · tài khoản free' : ''}${data.keyInfo.limit ? ` · hạn mức ${data.keyInfo.limit}` : ''}`
      : '';
    testResult.value = {
      ok: true,
      text: `OK · ${data.model} trả lời sau ${data.latencyMs} ms: “${data.reply}”`,
      detail: [source, key].filter(Boolean).join(' · '),
    };
  } catch (err) {
    const body = (err as { response?: { data?: { error?: string } } }).response?.data;
    testResult.value = { ok: false, text: body?.error ?? 'Không gọi được provider', detail: 'Kiểm tra lại key, tên model và kết nối mạng của máy chủ.' };
  } finally {
    testing.value = false;
  }
}

function save() {
  /* v-combobox có thể trả cả object của item đã chọn; backend chỉ nhận id dạng chuỗi. */
  const idOf = (chosen: unknown) =>
    typeof chosen === 'string' ? chosen : ((chosen as { value?: string } | null)?.value ?? '');
  const model = idOf(local.model);
  const suggestModel = local.suggestModel ? idOf(local.suggestModel) : null;
  emit('save', {
    provider: local.provider,
    model,
    suggestModel: suggestModel?.trim() || null,
    maxDaily: local.maxDaily,
    enabled: local.enabled,
  });
}

watch(() => props.modelValue, (open) => {
  if (!open) return;
  apiKeyInput.value = '';
  void fetchProviders();
  void fetchProviderModels();
});

watch(() => props.config, (value) => {
  local.provider = value.provider;
  local.model = value.model;
  local.suggestModel = value.suggestModel ?? null;
  local.maxDaily = value.maxDaily;
  local.enabled = value.enabled;
}, { immediate: true, deep: true });
</script>
