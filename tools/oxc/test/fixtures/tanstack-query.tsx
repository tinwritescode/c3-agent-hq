import { useQuery } from '@tanstack/react-query';

export function useNote(id: string) {
  return useQuery({ queryKey: ['note'], queryFn: () => fetch(`/notes/${id}`) });
}

function log(): void {}

export function useNothing() {
  return useQuery({
    queryKey: ['nothing'],
    queryFn: () => {
      log();
    },
  });
}
