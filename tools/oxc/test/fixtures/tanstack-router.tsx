import { createFileRoute, useSearch } from '@tanstack/react-router';

export const Route = createFileRoute('/')({
  loader: () => 1,
  beforeLoad: () => ({ ready: true }),
});

export function useView() {
  return useSearch({ strict: false, select: () => ({ sort: 'newest' }) });
}
