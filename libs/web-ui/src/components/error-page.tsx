import { m } from '@c3/web-i18n';
import type { ReactNode } from 'react';

interface ErrorPageProps {
  readonly title: string;
  readonly description: string;
  /** What support searches the API's logs for. */
  readonly requestId?: string | undefined;
  /** What the reader can do next, such as a "Try again" button. */
  readonly children?: ReactNode;
}

/** The page shown in place of one that could not be. */
export function ErrorPage({ title, description, requestId, children }: ErrorPageProps) {
  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-lg flex-col items-start justify-center gap-7 px-4 py-16 sm:px-6">
      <div role="alert" className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        <p className="text-muted-foreground text-base/relaxed text-pretty">{description}</p>
      </div>
      {children}
      {requestId === undefined ? null : (
        <p className="text-muted-foreground w-full border-t pt-4 text-xs/relaxed">
          {m.error_page_request_id()}{' '}
          <code className="text-foreground font-mono break-all">{requestId}</code>
        </p>
      )}
    </main>
  );
}
