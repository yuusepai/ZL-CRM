<template>
  <div class="pc-settings">
    <div class="pc-title">
      <h2>Bảng giá sản phẩm</h2>
      <p>
        Đây là nguồn duy nhất cho mọi con số giá mà AI được phép nêu khi gợi ý trả lời.
        Sản phẩm để trống giá thì AI sẽ nói "liên hệ" thay vì tự đoán số.
      </p>
      <p class="pc-link-hint">
        Kịch bản xử lý tình huống ("đắt quá", "bảo hành sao"...) nằm ở
        <router-link to="/settings/crm/ai-agent">Cài đặt → AI &amp; Agent gợi ý → Kho kịch bản bán hàng</router-link>.
        Có thể nạp hàng loạt cả hai bảng bằng nút "Nhập CSV/Excel".
      </p>
    </div>

    <v-alert v-if="loadError" type="error" density="compact" variant="tonal" class="mb-4">
      {{ loadError }}
    </v-alert>

    <v-card variant="outlined">
      <v-card-title class="d-flex align-center text-body-1">
        {{ products.length }} sản phẩm
        <v-spacer />
        <v-text-field
          v-model="search"
          density="compact"
          variant="outlined"
          placeholder="Tìm theo tên, nhóm, mô tả"
          prepend-inner-icon="mdi-magnify"
          hide-details
          clearable
          class="pc-search"
        />
        <v-btn size="small" variant="outlined" class="ml-3" @click="openImport">Nhập CSV/Excel</v-btn>
        <v-btn size="small" color="primary" variant="tonal" class="ml-2" @click="openNew">Thêm sản phẩm</v-btn>
      </v-card-title>

      <v-card-text>
        <v-alert v-if="products.length === 0" type="info" density="compact" variant="tonal">
          Chưa có sản phẩm nào. Thêm từng dòng ở đây, hoặc nạp cả file Excel bằng
          <code>scripts/import-catalog.ts</code>.
        </v-alert>

        <v-alert v-else-if="filtered.length === 0" type="info" density="compact" variant="tonal">
          Không có sản phẩm nào khớp "{{ search }}".
        </v-alert>

        <v-table v-else density="compact">
          <thead>
            <tr>
              <th>Tên sản phẩm</th>
              <th>Nhóm</th>
              <th class="text-right">Giá</th>
              <th>Đơn vị</th>
              <th class="text-center">Bật</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="product in filtered" :key="product.id">
              <td class="pc-cell-name">
                <div class="pc-name">{{ product.name }}</div>
                <div v-if="product.description" class="pc-desc">{{ product.description }}</div>
              </td>
              <td>{{ product.category || '—' }}</td>
              <td class="text-right pc-price">
                <span v-if="product.price == null" class="text-grey">liên hệ</span>
                <template v-else>
                  {{ product.price.toLocaleString('vi-VN') }}đ
                  <div v-if="product.priceNote" class="pc-note">{{ product.priceNote }}</div>
                </template>
              </td>
              <td>{{ product.unit || '—' }}</td>
              <td class="text-center">
                <v-icon size="18" :color="product.enabled ? 'success' : 'grey'">
                  {{ product.enabled ? 'mdi-check-circle' : 'mdi-minus-circle-outline' }}
                </v-icon>
              </td>
              <td class="text-right">
                <v-btn size="x-small" variant="text" icon="mdi-pencil" @click="openEdit(product)" />
                <v-btn size="x-small" variant="text" icon="mdi-delete-outline" color="error" @click="remove(product)" />
              </td>
            </tr>
          </tbody>
        </v-table>
      </v-card-text>
    </v-card>

    <CatalogImportDialog ref="importRef" v-model="importDialog" kind="products" @imported="load" />

    <v-dialog v-model="dialog" max-width="680">
      <v-card class="pc-dialog">
        <v-card-title>{{ editing ? 'Sửa sản phẩm' : 'Thêm sản phẩm' }}</v-card-title>
        <v-card-text>
          <v-alert v-if="formError" type="error" density="compact" class="mb-3">{{ formError }}</v-alert>

          <v-text-field v-model="form.name" label="Tên sản phẩm" counter="200" class="mb-2" />
          <div class="pc-row">
            <v-text-field v-model="form.category" label="Nhóm (tuỳ chọn)" placeholder="thiết bị / khoá học" />
            <v-text-field v-model="form.unit" label="Đơn vị (tuỳ chọn)" placeholder="máy / khoá / tháng" />
          </div>

          <div class="pc-row">
            <v-text-field
              v-model="form.priceInput"
              label="Giá (đồng)"
              placeholder="2990000"
              max="2147483647"
              hint="Để trống nếu giá thương lượng"
              persistent-hint
              inputmode="numeric"
            />
            <v-text-field
              v-model="form.priceNote"
              label="Ghi chú giá (tuỳ chọn)"
              placeholder="đã gồm VAT / gói 3 tháng"
            />
          </div>

          <v-textarea
            v-model="form.description"
            label="Mô tả ngắn"
            rows="3"
            counter="600"
            hint="1-2 câu đủ để AI trả lời tính năng, bảo hành, quà tặng"
            persistent-hint
            class="mt-3"
          />

          <v-switch v-model="form.enabled" color="primary" inset label="Đang bán" hide-details class="mt-4" />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="dialog = false">Huỷ</v-btn>
          <v-btn color="primary" :loading="savingEntry" @click="saveEntry">Lưu</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@/api';
import { useToast } from '@/composables/use-toast';
import CatalogImportDialog from '@/components/catalog/CatalogImportDialog.vue';

interface Product {
  id: string;
  name: string;
  description: string | null;
  price: number | null;
  priceNote: string | null;
  unit: string | null;
  category: string | null;
  enabled: boolean;
}

const toast = useToast();

const products = ref<Product[]>([]);
const loadError = ref('');
const search = ref('');
const dialog = ref(false);
const importDialog = ref(false);
const importRef = ref<InstanceType<typeof CatalogImportDialog> | null>(null);
const savingEntry = ref(false);
const formError = ref('');
const editing = ref<Product | null>(null);

const form = reactive({
  name: '',
  description: '',
  priceInput: '',
  priceNote: '',
  unit: '',
  category: '',
  enabled: true,
});

const filtered = computed(() => {
  const query = search.value.trim().toLowerCase();
  if (!query) return products.value;
  return products.value.filter((product) =>
    [product.name, product.category ?? '', product.unit ?? '', product.description ?? '']
      .some((text) => text.toLowerCase().includes(query)),
  );
});

function errorText(err: unknown, fallback: string) {
  const res = (err as { response?: { data?: { error?: string } } })?.response;
  return res?.data?.error || fallback;
}

async function load() {
  loadError.value = '';
  try {
    const res = await api.get('/products');
    products.value = Array.isArray(res.data) ? res.data : [];
  } catch (err) {
    loadError.value = errorText(err, 'Không tải được bảng giá');
  }
}

function openImport() {
  importDialog.value = true;
  importRef.value?.reset();
}

function openNew() {
  editing.value = null;
  formError.value = '';
  Object.assign(form, {
    name: '', description: '', priceInput: '', priceNote: '', unit: '',
    category: '', enabled: true,
  });
  dialog.value = true;
}

function openEdit(product: Product) {
  editing.value = product;
  formError.value = '';
  Object.assign(form, {
    name: product.name,
    description: product.description ?? '',
    priceInput: product.price == null ? '' : String(product.price),
    priceNote: product.priceNote ?? '',
    unit: product.unit ?? '',
    category: product.category ?? '',
    enabled: product.enabled,
  });
  dialog.value = true;
}

async function saveEntry() {
  formError.value = '';
  const priceText = form.priceInput.trim().replace(/[.,\sđ]/g, '');
  const price = priceText ? Number(priceText) : null;
  if (price != null && (!Number.isInteger(price) || price < 0)) {
    formError.value = 'Giá phải là số nguyên không âm, đơn vị đồng (ví dụ 2990000).';
    return;
  }
  if (price != null && price > 2_147_483_647) {
    formError.value = 'Giá tối đa là 2.147.483.647đ.';
    return;
  }
  if (!form.name.trim()) {
    formError.value = 'Chưa nhập tên sản phẩm.';
    return;
  }

  savingEntry.value = true;
  try {
    const body = {
      name: form.name.trim(),
      description: form.description.trim() || null,
      price,
      priceNote: form.priceNote.trim() || null,
      unit: form.unit.trim() || null,
      category: form.category.trim() || null,
      enabled: form.enabled,
    };
    if (editing.value) await api.put(`/products/${editing.value.id}`, body);
    else await api.post('/products', body);
    dialog.value = false;
    await load();
    toast.push('Đã lưu sản phẩm', 'success');
  } catch (err) {
    formError.value = errorText(err, 'Không lưu được sản phẩm');
  } finally {
    savingEntry.value = false;
  }
}

async function remove(product: Product) {
  if (!confirm(`Xoá sản phẩm "${product.name}"? AI sẽ không còn báo giá này nữa.`)) return;
  try {
    await api.delete(`/products/${product.id}`);
    await load();
    toast.push('Đã xoá sản phẩm', 'success');
  } catch (err) {
    toast.push(errorText(err, 'Không xoá được sản phẩm'), 'error');
  }
}

onMounted(load);
</script>

<style scoped>
.pc-settings { padding: 4px 2px 32px; }
.pc-title h2 { font-size: 19px; font-weight: 600; margin-bottom: 4px; }
.pc-title p { font-size: 13px; opacity: 0.72; max-width: 760px; margin-bottom: 18px; line-height: 1.55; }

.pc-search { max-width: 280px; }
.pc-link-hint { margin-top: -8px; font-size: 12.5px; opacity: 0.75; }
.pc-hint { font-size: 12.5px; opacity: 0.78; margin-bottom: 14px; line-height: 1.5; }
.pc-row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.pc-name { font-weight: 600; font-size: 13px; }
.pc-desc { font-size: 12px; opacity: 0.7; max-width: 420px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-price { font-variant-numeric: tabular-nums; white-space: nowrap; }
.pc-note { font-size: 11px; opacity: 0.65; }

/* Theme sáng tô rãnh công tắc lúc TẮT gần như trắng → vô hình trên nền trắng. */
.pc-settings :deep(.v-selection-control:not(.v-selection-control--dirty) .v-switch__track),
.pc-dialog :deep(.v-selection-control:not(.v-selection-control--dirty) .v-switch__track) {
  background-color: #aeb6c2 !important;
  opacity: 1 !important;
}
.pc-settings :deep(.v-switch__thumb),
.pc-dialog :deep(.v-switch__thumb) { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); }

@media (max-width: 600px) {
  .pc-row { grid-template-columns: 1fr; gap: 0; }
  .pc-search { max-width: 140px; }
  .pc-desc { max-width: 220px; }
}
</style>
