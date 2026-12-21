import type { ReactNode } from 'react';

interface PageProps {
  /** For a page that holds a single column, such as a form. */
  readonly narrow?: boolean;
  /** How the page lays out its children. */
  readonly className: string;
  readonly children: ReactNode;
}

/** The main region of a page, as wide as the header above it unless it is `narrow`. */
export function Page({ narrow = false, className, children }: PageProps) {
  return (
    <main
      className={`mx-auto w-full px-4 pt-8 pb-24 sm:px-6 sm:pt-12 ${narrow ? 'max-w-3xl' : 'max-w-6xl'} ${className}`}
    >
      {children}
    </main>
  );
}
