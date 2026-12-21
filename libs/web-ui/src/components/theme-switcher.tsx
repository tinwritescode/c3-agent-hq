import { m } from '@c3/web-i18n';
import { cn } from 'cn';

import { MonitorIcon, MoonIcon, SunIcon } from '#components/icon';
import { SegmentedItem, segmentedTrack } from '#components/segmented';

import { THEME_PREFERENCES, type ThemePreference, useTheme } from '../theme';

export interface ThemeSwitcherProps {
  /** Overrides the active preference for controlled usage or documentation stories. */
  readonly preference?: ThemePreference;
  /** Called when the Owner picks a theme option in controlled mode. */
  readonly onPreferenceChange?: (preference: ThemePreference) => void;
  readonly className?: string;
}

const ICONS = { system: MonitorIcon, light: SunIcon, dark: MoonIcon } as const;

/** Lets the Owner follow the system theme or override it to light or dark. */
export function ThemeSwitcher({ preference, onPreferenceChange, className }: ThemeSwitcherProps) {
  const theme = useTheme();
  const active = preference ?? theme.preference;
  const select = onPreferenceChange ?? theme.setPreference;

  return (
    <fieldset data-slot="theme-switcher" className={cn(segmentedTrack, className)}>
      <legend className="sr-only">{m.theme_switcher_label()}</legend>
      {THEME_PREFERENCES.map((option) => {
        const Icon = ICONS[option];
        const label = labelFor(option);
        return (
          <SegmentedItem
            key={option}
            type="button"
            title={label}
            aria-pressed={active === option}
            className="px-1.5"
            onClick={() => {
              select(option);
            }}
          >
            <Icon />
            <span className="sr-only">{label}</span>
          </SegmentedItem>
        );
      })}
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
