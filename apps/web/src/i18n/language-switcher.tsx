import { getLocale, locales, localizeHref, m } from '@c3/web-i18n';
import { Button } from '@c3/web-ui/button';
import { useRouterState } from '@tanstack/react-router';

/** Links to this page in each language, each named in its own language. */
export function LanguageSwitcher() {
  // Without the hash, which the server never sees.
  const path = useRouterState({
    select: ({ location: { pathname, searchStr } }) => pathname + searchStr,
  });
  const current = getLocale();

  return (
    <nav aria-label={m.layout_language()} className="flex gap-1">
      {locales.map((locale) => (
        <Button
          key={locale}
          asChild
          size="sm"
          variant="ghost"
          className="text-muted-foreground aria-[current]:text-foreground"
        >
          {/* Not a <Link>: a language is loaded with its document, and routes know nothing of it. */}
          <a
            href={localizeHref(path, { locale })}
            hrefLang={locale}
            lang={locale}
            aria-current={locale === current ? 'true' : undefined}
          >
            {new Intl.DisplayNames([locale], { type: 'language' }).of(locale)}
          </a>
        </Button>
      ))}
    </nav>
  );
}
