<script setup lang="ts" generic="T extends { readonly id: number }">
type Cell<R> = { item: R; previous?: R; select: (row: R) => void }
defineProps<{ rows: readonly T[]; rowKey: keyof T & string }>()
defineSlots<{ cell(scope: Cell<T>): unknown }>()
defineEmits<{ select: [value:T] }>()
</script><template><div/></template>
