async function save(): Promise<void> {
  await Promise.resolve();
}

export function submit(): void {
  save();
}

export function read(raw: string): string {
  const parsed = JSON.parse(raw);
  return parsed.title;
}

export const loose = (value: any): string => String(value);
