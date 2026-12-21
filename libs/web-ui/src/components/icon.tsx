import { cn } from 'cn';
import type { ComponentProps } from 'react';

type IconProps = Omit<ComponentProps<'svg'>, 'children'>;

/**
 * Draws an icon on a 16-unit grid with a 1.5-unit round stroke. One path each, because the header
 * puts this file in the entry that every route downloads. Hidden from assistive technology: name
 * the control the icon is in.
 */
function icon(path: string) {
  return function Icon({ className, ...props }: IconProps) {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        data-slot="icon"
        className={cn('size-4 shrink-0', className)}
        {...props}
      >
        <path d={path} />
      </svg>
    );
  };
}

export const AlertIcon = icon('M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0M8 5v3.5M8 11v.01');
export const ArrowLeftIcon = icon('M13 8H3M7 4 3 8l4 4');
export const ChevronDownIcon = icon('m4 6.25 4 4 4-4');
export const ClockIcon = icon('M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0M8 4.75V8l2.25 1.5');
export const CloudOffIcon = icon(
  'm2.25 2.25 11.5 11.5M4.9 5.4a3.7 3.7 0 0 0-.4 7.35h7M7.1 4.3A3.7 3.7 0 0 1 11 7.25h.6a2.7 2.7 0 0 1 2.1 4.3',
);
export const DownloadIcon = icon(
  'M8 2.5V10M4.75 7 8 10.25 11.25 7M2.5 11.25v1.25a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.25',
);
export const FileIcon = icon(
  'M9 1.75H4.5a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-8L9 1.75ZM9 1.75v3.5h3.5',
);
export const ImageIcon = icon(
  'M3.25 2.75h9.5a1.25 1.25 0 0 1 1.25 1.25v8a1.25 1.25 0 0 1-1.25 1.25h-9.5a1.25 1.25 0 0 1-1.25-1.25v-8a1.25 1.25 0 0 1 1.25-1.25M4.5 6a1 1 0 1 0 2 0a1 1 0 1 0-2 0M2.25 11.5l3-2.75 2.25 2 3-3.25 3.25 3.25',
);
export const MonitorIcon = icon(
  'M3.25 2.75h9.5a1.25 1.25 0 0 1 1.25 1.25v5.75a1.25 1.25 0 0 1-1.25 1.25h-9.5a1.25 1.25 0 0 1-1.25-1.25v-5.75a1.25 1.25 0 0 1 1.25-1.25M5.75 13.75h4.5M8 11v2.75',
);
export const MoonIcon = icon('M13.25 9.6A5.6 5.6 0 1 1 6.4 2.75a4.5 4.5 0 0 0 6.85 6.85Z');
export const NoteIcon = icon('M3 4h10M3 8h10M3 12h5.5');
export const PaperclipIcon = icon(
  'm13.25 7.5-5.3 5.3a3.2 3.2 0 0 1-4.5-4.5l5.6-5.6a2.1 2.1 0 0 1 3 3L6.5 11.25a1.05 1.05 0 0 1-1.5-1.5L10 4.75',
);
export const PencilIcon = icon(
  'M10.6 2.9a1.6 1.6 0 0 1 2.3 0l.2.2a1.6 1.6 0 0 1 0 2.3l-7.6 7.6-3 .5.5-3 7.6-7.6ZM9.25 4.25l2.5 2.5',
);
export const SearchIcon = icon('M2.5 7a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0M10.5 10.5l3 3');
export const SignOutIcon = icon(
  'M6.25 13.5H3.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h2.75M10.5 11l3-3-3-3M13.25 8H6.25',
);
export const SunIcon = icon(
  'M5.25 8a2.75 2.75 0 1 0 5.5 0a2.75 2.75 0 1 0-5.5 0M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9',
);
export const TrashIcon = icon(
  'M2.75 4.25h10.5M6 4.25V3a.75.75 0 0 1 .75-.75h2.5A.75.75 0 0 1 10 3v1.25M4 4.25l.6 8.3a1 1 0 0 0 1 .95h4.8a1 1 0 0 0 1-.95l.6-8.3',
);
export const UploadIcon = icon(
  'M8 10.25v-7.5M4.75 6 8 2.75 11.25 6M2.5 11.25v1.25a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.25',
);
