import { NavLink } from 'react-router-dom';
import { UiElement, trackProps } from '../../lib/analytics/analytics';

const science = (
  <span>
    <small>Dating</small>Science
  </span>
);
const mr = (
  <span>
    <small>Mr.</small>OneHook
  </span>
);
const messenger = (
  <span>
    <small>Private</small>Messenger
  </span>
);

export function MrOneHookLink({ className }: { className: string }) {
  return (
    <a
      href="https://mr.onehook.club/"
      aria-label="Mr.OneHook"
      {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'mascot' })}
      className={className}
    >
      {mr}
    </a>
  );
}

// Use the same labels for width measurement without duplicating focusable links.
export function ProductMenu({ measure = false }: { measure?: boolean }) {
  const segment = 'oh-chrome-seg';
  return (
    <div className="oh-product-menu oh-chrome-pill">
      {measure ? (
        <>
          <span className={segment}>{science}</span>
          <span className={segment}>{mr}</span>
          <span className={segment}>{messenger}</span>
        </>
      ) : (
        <>
          <span
            aria-hidden="true"
            className="oh-chrome-shine pointer-events-none absolute inset-y-0 -left-1/2 w-1/3"
          />
          <NavLink
            to="/science"
            className={segment}
            aria-label="Dating Science"
            {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'science' })}
          >
            {science}
          </NavLink>
          <MrOneHookLink className={segment} />
          <NavLink
            to="/messenger"
            className={segment}
            aria-label="Private Messenger"
            {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'messenger' })}
          >
            {messenger}
          </NavLink>
        </>
      )}
    </div>
  );
}
