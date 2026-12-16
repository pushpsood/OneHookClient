import { useTheme } from '../../lib/theme';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { themeOptions } from './theme-options';

export function AppearanceCard() {
  const { theme, setTheme, resolvedTheme } = useTheme();

  return (
    <section className="bg-surface-card border border-border p-4 sm:p-6 rounded-2xl space-y-4">
      <div>
        <h3 id="appearance-heading" className="text-base font-semibold text-text">
          Display &amp; Appearance
        </h3>
        <p className="text-xs text-text-secondary mt-1">
          {theme === 'system'
            ? `Following your device’s ${resolvedTheme} mode.`
            : 'This setting applies only to the app.'}
        </p>
      </div>
      <div role="group" aria-labelledby="appearance-heading" className="grid grid-cols-3 gap-2">
        {themeOptions.map(({ value, label, icon: Icon }) => (
          <button
            key={value}
            type="button"
            aria-pressed={theme === value}
            onClick={() => setTheme(value)}
            {...trackProps(UiElement.SETTINGS_THEME_SELECT, { value })}
            className="flex flex-col min-[440px]:flex-row items-center justify-center gap-2 py-3 rounded-xl border border-border text-xs sm:text-sm font-medium cursor-pointer transition-colors hover:bg-surface-hover aria-pressed:bg-accent aria-pressed:text-bg aria-pressed:border-accent"
          >
            <Icon aria-hidden="true" className="size-4" />
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}
