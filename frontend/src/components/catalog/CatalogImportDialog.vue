<template>
  <v-dialog :model-value="modelValue" max-width="720" @update:model-value="$emit('update:modelValue', $event)">
    <v-card>
      <v-card-title>{{ title }}</v-card-title>
      <v-card-text>
        <p class="ci-hint">{{ hint }}</p>

        <v-file-input
          :model-value="files"
          label="Chọn tệp .csv hoặc .xlsx"
          accept=".csv,.xlsx,.xls,text/csv"
          prepend-icon="mdi-paperclip"
          density="comfortable"
          show-size
          :disabled="importing || applying"
          @update:model-value="onFilePicked"
        />

        <v-alert v-if="error" type="error" density="compact" class="mb-3">{{ error }}</v-alert>

        <v-alert v-if="preview?.errors?.length" type="warning" density="compact" variant="tonal" class="mb-3">
          <div class="mb-1">{{ preview.errors.length }} dòng lỗi — chưa thể ghi. Sửa tệp rồi chọn lại:</div>
          <ul class="ci-errors">
            <li v-for="issue in preview.errors" :key="`${issue.row}-${issue.message}`">
              Dòng {{ issue.row }}: {{ issue.message }}
            </li>
          </ul>
        </v-alert>

        <template v-if="preview">
          <v-alert type="info" density="compact" variant="tonal" class="mb-3">{{ summary }}</v-alert>

          <div v-if="preview.preview.products.length" class="ci-preview">
            <div class="ci-preview-title">Bảng giá ({{ preview.preview.products.length }} dòng đầu)</div>
            <v-table density="compact">
              <tbody>
                <tr v-for="row in preview.preview.products" :key="row.name">
                  <td class="ci-name">{{ row.name }}</td>
                  <td class="text-right ci-price">
                    {{ row.price == null ? 'liên hệ' : `${row.price.toLocaleString('vi-VN')}đ` }}
                  </td>
                  <td class="ci-desc">{{ row.description || '—' }}</td>
                </tr>
              </tbody>
            </v-table>
          </div>

          <div v-if="preview.preview.playbook.length" class="ci-preview">
            <div class="ci-preview-title">Tình huống ({{ preview.preview.playbook.length }} dòng đầu)</div>
            <v-table density="compact">
              <tbody>
                <tr v-for="row in preview.preview.playbook" :key="row.title">
                  <td class="ci-name">{{ row.title }}</td>
                  <td class="ci-desc">{{ row.content }}</td>
                </tr>
              </tbody>
            </v-table>
          </div>
        </template>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="applying" @click="$emit('update:modelValue', false)">Huỷ</v-btn>
        <v-btn
          color="primary"
          :disabled="!files.length || !preview || !!preview.errors?.length || applying"
          :loading="applying"
          @click="apply"
        >
          Ghi vào hệ thống
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { api } from '@/api';
import { useToast } from '@/composables/use-toast';

type ImportRow = { name?: string; title?: string; description?: string | null; price?: number | null; content?: string };
type ImportIssue = { row: number; kind: 'product' | 'playbook'; message: string };
type ImportPreview = {
  total: { products: number; playbook: number };
  preview: { products: Array<ImportRow & { name: string }>; playbook: Array<ImportRow & { title: string }> };
  errors?: ImportIssue[];
  result?: { createdProducts: number; updatedProducts: number; createdPlaybook: number; skippedPlaybook: number };
};

const props = withDefaults(defineProps<{ modelValue: boolean; kind: 'products' | 'playbook' }>(), {
  kind: 'products',
});
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; imported: [] }>();

const toast = useToast();
const files = ref<File[]>([]);
const importing = ref(false);
const applying = ref(false);
const error = ref('');
const preview = ref<ImportPreview | null>(null);

const title = computed(() =>
  props.kind === 'playbook' ? 'Nhập tình huống từ CSV/Excel' : 'Nhập bảng giá sản phẩm từ CSV/Excel',
);

const hint = computed(() =>
  props.kind === 'playbook'
    ? 'Tệp CSV hoặc XLSX có cột tiêu đề: bắt buộc Tình huống và Giải pháp, thêm Ghi chú nếu có. '
      + 'Tình huống dài quá 1000 ký tự thì phần đầu thành tiêu đề, phần dư tự chuyển vào đầu ô nội dung nên không mất chữ. '
      + 'Trùng tiêu đề thì bỏ qua, không ghi đè bản đã sửa tay.'
    : 'Tệp CSV hoặc XLSX có cột tiêu đề: bắt buộc Tên sản phẩm, thêm Mô tả và Giá nếu có. '
      + 'Giá đọc được cả 2.990.000, 2990000, 350k và 3.500.000đ. '
      + 'Trùng tên sản phẩm thì cập nhật giá/mô tả, giữ nguyên từ khoá và ưu tiên bạn đã đặt.',
);

const summary = computed(() => {
  if (!preview.value) return '';
  const total = preview.value.total;
  return props.kind === 'playbook'
    ? `Đọc được ${total.playbook} tình huống. Trùng tiêu đề sẽ bỏ qua.`
    : `Đọc được ${total.products} sản phẩm. Trùng tên sẽ cập nhật giá và mô tả.`;
});

function errorText(err: unknown, fallback: string) {
  const data = (err as { response?: { data?: { error?: string } } }).response?.data;
  return data?.error || fallback;
}

async function onFilePicked(value: File[] | File | null) {
  const picked = Array.isArray(value) ? value[0] : value;
  files.value = picked ? [picked] : [];
  preview.value = null;
  error.value = '';
  if (!picked) return;

  importing.value = true;
  try {
    const body = new FormData();
    body.append('file', picked);
    preview.value = (await api.post(`/products/import?mode=preview&kind=${props.kind}`, body)).data as ImportPreview;
  } catch (err) {
    error.value = errorText(err, 'Không đọc được tệp');
  } finally {
    importing.value = false;
  }
}

async function apply() {
  const file = files.value[0];
  if (!file) return;

  applying.value = true;
  error.value = '';
  try {
    const body = new FormData();
    body.append('file', file);
    const result = ((await api.post(`/products/import?mode=apply&kind=${props.kind}`, body)).data as ImportPreview).result;
    emit('update:modelValue', false);
    files.value = [];
    preview.value = null;
    toast.push(
      props.kind === 'playbook'
        ? `Đã nhập ${result?.createdPlaybook ?? 0} tình huống mới, ${result?.skippedPlaybook ?? 0} bỏ qua trùng`
        : `Đã nhập: ${result?.createdProducts ?? 0} sản phẩm mới, ${result?.updatedProducts ?? 0} cập nhật`,
      'success',
    );
    emit('imported');
  } catch (err) {
    error.value = errorText(err, 'Không nhập được tệp');
  } finally {
    applying.value = false;
  }
}

defineExpose({
  reset() {
    files.value = [];
    preview.value = null;
    error.value = '';
  },
});
</script>

<style scoped>
.ci-hint { font-size: 13px; line-height: 1.55; opacity: 0.8; margin-bottom: 14px; }
.ci-errors { margin: 0; padding-left: 18px; font-size: 12.5px; line-height: 1.5; }
.ci-preview { margin-bottom: 14px; }
.ci-preview-title {
  font-size: 12px; font-weight: 600; opacity: 0.7; margin-bottom: 4px;
  text-transform: uppercase; letter-spacing: 0.3px;
}
.ci-name { font-weight: 600; white-space: nowrap; max-width: 260px; overflow: hidden; text-overflow: ellipsis; }
.ci-price { white-space: nowrap; }
.ci-desc { font-size: 12.5px; opacity: 0.8; max-width: 380px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
