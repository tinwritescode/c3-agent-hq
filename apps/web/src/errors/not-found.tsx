import { m } from '@c3/web-i18n';
import { Button } from '@c3/web-ui/button';
import { ErrorPage } from '@c3/web-ui/error-page';
import { Link } from '@tanstack/react-router';

export function NotFound() {
  return (
    <ErrorPage title={m.not_found_title()} description={m.not_found_description()}>
      <Button asChild variant="outline">
        <Link to="/notes">{m.not_found_back()}</Link>
      </Button>
    </ErrorPage>
  );
}
