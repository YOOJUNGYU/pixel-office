import type { OfficesState } from '../../../core/src/messages.js';
import { Button } from '../components/ui/Button.js';
import { t, useLang } from '../i18n.js';
import { transport } from '../transport/index.js';
import { switcherItems } from './offices.js';
import { confirmHandover } from './roomsModel.js';
import { switchViewMode } from './viewMode.js';

/**
 * Top-centre office tabs: [📊 usage mode] | 🏠 personal + 🌐 public + 🔒 each team. This PC's browser only.
 */
export function OfficeSwitcher({ state }: { state: Omit<OfficesState, 'type'> }) {
  useLang();
  return (
    <div
      role="tablist"
      data-tour="switcher"
      aria-label={t('office.label')}
      className="absolute mobile-safe-top left-1/2 -translate-x-1/2 z-10 pixel-panel p-4 flex flex-wrap justify-center gap-4 max-w-[calc(100%-180px)]"
    >
      <Button
        size="sm"
        data-view-mode="usage"
        title={t('viewMode.toUsageTip')}
        className="whitespace-nowrap"
        onClick={() => switchViewMode('usage')}
      >
        {`📊 ${t('viewMode.toUsage')}`}
      </Button>
      <span aria-hidden className="w-2 self-stretch bg-border" />
      {switcherItems(state).map((item) => (
        // aria-disabled, not disabled: a disabled button shows no tooltip in some browsers.
        <Button
          key={item.view}
          role="tab"
          size="sm"
          aria-selected={item.active}
          aria-disabled={item.disabled}
          title={
            item.disabled
              ? t('office.publicDisabled')
              : item.isPersonal
                ? t('office.personalHint')
                : undefined
          }
          variant={item.active ? 'active' : item.disabled ? 'disabled' : 'default'}
          className="whitespace-nowrap"
          onClick={() => {
            if (item.disabled || item.active) return;
            const ok = confirmHandover(state);
            if (ok) transport.send({ type: 'setActiveView', view: item.view, ...ok });
          }}
        >
          {item.isPublic
            ? t('office.public')
            : item.isPersonal
              ? t('office.personal')
              : `🔒 ${item.name || t('office.unnamed')}`}
        </Button>
      ))}
    </div>
  );
}
