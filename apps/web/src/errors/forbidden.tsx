import { m } from '@c3/web-i18n';
import { Button } from '@c3/web-ui/button';
import { ErrorPage } from '@c3/web-ui/error-page';
import { Link } from '@tanstack/react-router';

/** Shown when the API answers 403 Forbidden. */
export function Forbidden({ requestId }: { readonly requestId?: string }) {
  return (
    <ErrorPage
      title={m.forbidden_title()}
      description={m.forbidden_description()}
      requestId={requestId}
    >
      <Button asChild variant="outline">
        <Link to="/notes">{m.forbidden_back()}</Link>
      </Button>
    </ErrorPage>
  );
}
