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
    <main className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-6 px-6 py-16 text-center">
      <div role="alert" className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
        <p className="text-muted-foreground text-pretty">{description}</p>
      </div>
      {children}
      {requestId === undefined ? null : (
        <p className="text-muted-foreground text-sm">
          {m.error_page_request_id()}{' '}
          <code className="text-foreground font-mono break-all">{requestId}</code>
        </p>
      )}
    </main>
  );
}
