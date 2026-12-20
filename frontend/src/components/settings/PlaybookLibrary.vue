<template>
  <v-card variant="outlined" class="mb-4">
    <v-card-title class="text-body-1 d-flex align-center">
      Kho kịch bản bán hàng
      <v-spacer />
      <v-btn size="small" variant="outlined" class="mr-2" @click="openImport">Nhập CSV/Excel</v-btn>
      <v-btn size="small" color="primary" variant="tonal" @click="openNew">Thêm mục</v-btn>
    </v-card-title>
    <v-card-text>
      <p class="pb-hint">
        Agent tra kho này bằng công cụ <code>search_playbook</code> khi khách chê giá, đòi giảm giá, so sánh
        đối thủ… Kho trống thì Agent phải hẹn khách để nhân viên trả lời. Nạp hàng loạt bằng
        <strong>Nhập CSV/Excel</strong> (cột <strong>Tình huống</strong> + <strong>Giải pháp</strong>,
        thêm <strong>Ghi chú</strong> nếu có).
      </p>

      <v-alert v-if="loadError" type="error" density="compact" variant="tonal" class="mb-3">{{ loadError }}</v-alert>

      <v-alert v-if="!loading && entries.length === 0" type="info" density="compact" variant="tonal">
        Chưa có mục nào. Thêm ít nhất bảng giá và cách xử lý từ chối thường gặp.
      </v-alert>

      <v-table v-else density="compact">
        <thead>
          <tr>
            <th>Tiêu đề / tình huống</th>
            <th>Nội dung</th>
            <th>Nhóm</th>
            <th class="text-center">Bật</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in entries" :key="entry.id">
            <td class="pb-cell-title" :title="entry.title">{{ entry.title }}</td>
            <td class="pb-cell-content" :title="entry.content">{{ entry.content }}</td>
            <td>{{ entry.category || '—' }}</td>
            <td class="text-center">
              <v-icon size="18" :color="entry.enabled ? 'success' : 'grey'">
                {{ entry.enabled ? 'mdi-check-circle' : 'mdi-minus-circle-outline' }}
              </v-icon>
            </td>
            <td class="text-right">
              <v-btn size="x-small" variant="text" icon="mdi-pencil" @click="openEdit(entry)" />
              <v-btn size="x-small" variant="text" icon="mdi-delete-outline" color="error" @click="remove(entry)" />
            </td>
          </tr>
        </tbody>
      </v-table>
    </v-card-text>
  </v-card>

  <CatalogImportDialog ref="importRef" v-model="importDialog" kind="playbook" @imported="load" />

  <v-dialog v-model="dialog" max-width="640">
    <v-card class="pb-dialog">
      <v-card-title>{{ editing?.id ? 'Sửa mục kịch bản' : 'Thêm mục kịch bản' }}</v-card-title>
      <v-card-text>
        <v-alert v-if="formError" type="error" density="compact" class="mb-3">{{ formError }}</v-alert>
        <v-text-field
          v-model="form.title"
          label="Tiêu đề / tình huống"
          counter="1000"
          class="mb-2"
          hint="Tối đa 1000 ký tự. Dài hơn thì đưa phần chi tiết vào ô nội dung."
          persistent-hint
        />
        <v-text-field v-model="form.category" label="Nhóm (tuỳ chọn)" placeholder="bảng giá / chính sách / xử lý từ chối" class="mb-2" />
        <v-textarea
          v-model="form.content"
          label="Nội dung / giải pháp"
          rows="12"
          counter="20000"
          hint="Tối đa 20000 ký tự. Đặt ý quan trọng lên trước."
          persistent-hint
        />
        <v-switch v-model="form.enabled" color="primary" inset label="Đang bật" hide-details class="mt-3" />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="dialog = false">Huỷ</v-btn>
        <v-btn color="primary" :loading="savingEntry" @click="saveEntry">Lưu</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { api } from '@/api';
import { useToast } from '@/composables/use-toast';
import CatalogImportDialog from '@/components/catalog/CatalogImportDialog.vue';

interface PlaybookEntry {
  id: string;
  title: string;
  category: string | null;
  content: string;
  enabled: boolean;
}

const toast = useToast();

const entries = ref<PlaybookEntry[]>([]);
const loading = ref(false);
const loadError = ref('');

const dialog = ref(false);
const importDialog = ref(false);
const importRef = ref<InstanceType<typeof CatalogImportDialog> | null>(null);
const savingEntry = ref(false);
const formError = ref('');
const editing = ref<PlaybookEntry | null>(null);
const form = reactive({ title: '', category: '', content: '', enabled: true });

function errorText(err: unknown, fallback: string) {
  const res = (err as { response?: { data?: { error?: string } } })?.response;
  return res?.data?.error || fallback;
}

async function load() {
  loading.value = true;
  try {
    const res = await api.get('/auto-reply/playbook');
    entries.value = res.data;
    loadError.value = '';
  } catch (err) {
    loadError.value = errorText(err, 'Không tải được kho kịch bản');
  } finally {
    loading.value = false;
  }
}

function openImport() {
  importDialog.value = true;
  importRef.value?.reset();
}

function openNew() {
  editing.value = null;
  formError.value = '';
  Object.assign(form, { title: '', category: '', content: '', enabled: true });
  dialog.value = true;
}

function openEdit(entry: PlaybookEntry) {
  editing.value = entry;
  formError.value = '';
  Object.assign(form, {
    title: entry.title,
    category: entry.category ?? '',
    content: entry.content,
    enabled: entry.enabled,
  });
  dialog.value = true;
}

async function saveEntry() {
  formError.value = '';
  savingEntry.value = true;
  try {
    const body = {
      title: form.title,
      category: form.category || null,
      content: form.content,
      enabled: form.enabled,
    };
    if (editing.value) {
      await api.put(`/auto-reply/playbook/${editing.value.id}`, body);
    } else {
      await api.post('/auto-reply/playbook', body);
    }
    dialog.value = false;
    await load();
    toast.push('Đã lưu mục kịch bản', 'success');
  } catch (err) {
    formError.value = errorText(err, 'Không lưu được');
  } finally {
    savingEntry.value = false;
  }
}

async function remove(entry: PlaybookEntry) {
  if (!confirm(`Xoá mục "${entry.title}"?`)) return;
  try {
    await api.delete(`/auto-reply/playbook/${entry.id}`);
    await load();
    toast.push('Đã xoá', 'success');
  } catch (err) {
    toast.push(errorText(err, 'Không xoá được'), 'error');
  }
}

onMounted(load);
</script>

<style scoped>
.pb-hint { font-size: 12.5px; opacity: 0.7; margin-bottom: 12px; line-height: 1.5; }
/* Mục dài 1000 ký tự không được kéo giãn cả hàng: cắt bằng … và giữ nguyên văn trong tooltip. */
.pb-cell-title {
  font-weight: 600;
  font-size: 13px;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pb-cell-content {
  font-size: 12.5px;
  opacity: 0.75;
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Theme sáng tô rãnh công tắc lúc TẮT gần như trắng → vô hình trên nền trắng. */
.pb-dialog :deep(.v-selection-control:not(.v-selection-control--dirty) .v-switch__track) {
  background-color: #aeb6c2 !important;
  opacity: 1 !important;
}
.pb-dialog :deep(.v-switch__thumb) { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); }
</style>
