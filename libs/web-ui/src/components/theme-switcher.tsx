import { m } from '@c3/web-i18n';
import { cn } from 'cn';

import { Button } from '#components/button';

import { THEME_PREFERENCES, type ThemePreference, useTheme } from '../theme';

export interface ThemeSwitcherProps {
  /** Overrides the active preference for controlled usage or documentation stories. */
  readonly preference?: ThemePreference;
  /** Called when the Owner picks a theme option in controlled mode. */
  readonly onPreferenceChange?: (preference: ThemePreference) => void;
  readonly className?: string;
}

/** Lets the Owner follow the system theme or override it to light or dark. */
export function ThemeSwitcher({ preference, onPreferenceChange, className }: ThemeSwitcherProps) {
  const theme = useTheme();
  const active = preference ?? theme.preference;
  const select = onPreferenceChange ?? theme.setPreference;

  return (
    <fieldset
      data-slot="theme-switcher"
      className={cn('inline-flex items-center gap-1 border-0 p-0', className)}
    >
      <legend className="sr-only">{m.theme_switcher_label()}</legend>
      {THEME_PREFERENCES.map((option) => (
        <Button
          key={option}
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={active === option}
          className="text-muted-foreground aria-[pressed=true]:bg-accent aria-[pressed=true]:text-accent-foreground"
          onClick={() => {
            select(option);
          }}
        >
          {labelFor(option)}
        </Button>
      ))}
    </fieldset>
  );
}

function labelFor(preference: ThemePreference): string {
  switch (preference) {
    case 'system':
      return m.theme_switcher_system();
    case 'light':
      return m.theme_switcher_light();
    case 'dark':
      return m.theme_switcher_dark();
    default: {
      const _exhaustive: never = preference;
      return _exhaustive;
    }
  }
}
