import { useState } from 'react';

export function MissingKey({ titles }: { readonly titles: readonly string[] }) {
  return (
    <ul>
      {titles.map((title) => (
        <li>{title}</li>
      ))}
    </ul>
  );
}

export function ConditionalHook({ enabled }: { readonly enabled: boolean }) {
  if (enabled) {
    const [title] = useState('');
    return <p>{title}</p>;
  }
  return null;
}

export function MutatesProps({ note }: { readonly note: { title: string } }) {
  note.title = 'changed';
  return <p>{note.title}</p>;
}

export function ImageWithoutAlt() {
  return <img src="/logo.png" />;
}
