import { getLocale, locales, localizeHref, m } from '@c3/web-i18n';
import { SegmentedItem, segmentedTrack } from '@c3/web-ui/segmented';
import { useRouterState } from '@tanstack/react-router';

/** Links to this page in each language, each named in its own language. */
export function LanguageSwitcher() {
  // Without the hash, which the server never sees.
  const path = useRouterState({
    select: ({ location: { pathname, searchStr } }) => pathname + searchStr,
  });
  const current = getLocale();

  return (
    <nav aria-label={m.layout_language()} className={segmentedTrack}>
      {locales.map((locale) => (
        <SegmentedItem key={locale} asChild>
          {/* Not a <Link>: a language is loaded with its document, and routes know nothing of it. */}
          <a
            href={localizeHref(path, { locale })}
            hrefLang={locale}
            lang={locale}
            aria-current={locale === current ? 'true' : undefined}
          >
            <span aria-hidden="true" className="uppercase sm:hidden">
              {locale}
            </span>
            <span className="max-sm:sr-only">
              {new Intl.DisplayNames([locale], { type: 'language' }).of(locale)}
            </span>
          </a>
        </SegmentedItem>
      ))}
    </nav>
  );
}
