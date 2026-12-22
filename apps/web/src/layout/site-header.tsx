import { m } from '@c3/web-i18n';
import { BrandMark } from '@c3/web-ui/brand-mark';
import { ThemeSwitcher } from '@c3/web-ui/theme-switcher';
import { Link } from '@tanstack/react-router';

import { AuthControls } from '../auth/auth-controls';
import { LanguageSwitcher } from '../i18n/language-switcher';

/** A floating bar that stays within reach while a long Note scrolls under it. */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-20 px-2 pt-2 sm:px-4 sm:pt-3">
      <div className="bg-card/90 shadow-raised mx-auto flex h-13 max-w-6xl items-center justify-between gap-2 rounded-full border pr-2 pl-2.5 backdrop-blur-md sm:gap-3 sm:pl-3">
        <div className="flex items-center gap-1 sm:gap-2">
          <Link
            to="/notes"
            className="focus-ring flex items-center gap-2.5 rounded-full py-1 pr-3 pl-1 text-sm font-semibold tracking-tight"
          >
            <BrandMark />
            <span className="max-sm:sr-only">{m.layout_title()}</span>
          </Link>
          <nav aria-label={m.layout_nav_label()} className="flex items-center gap-1">
            <Link
              to="/notes"
              className="focus-ring text-muted-foreground hover:text-foreground inline-flex items-center rounded-full px-3 py-1.5 text-sm font-medium transition-colors"
              activeProps={{ className: 'bg-muted text-foreground' }}
            >
              {m.layout_notes_nav()}
            </Link>
            <Link
              to="/agents"
              className="focus-ring text-muted-foreground hover:text-foreground inline-flex items-center rounded-full px-3 py-1.5 text-sm font-medium transition-colors"
              activeProps={{ className: 'bg-muted text-foreground' }}
            >
              {m.layout_agents_nav()}
            </Link>
          </nav>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2">
          <LanguageSwitcher />
          <ThemeSwitcher />
          <AuthControls />
        </div>
      </div>
    </header>
  );
}
