import { ArrowUpRight, Check } from 'lucide-react';
import { UiElement } from '../lib/analytics/generated/telemetryCatalog';
import { trackProps } from '../lib/analytics/uiTracking';

// Public INR prices from MR_ONEHOOK_PRO_PRICES. The authenticated app checks
// purchase availability and gets the member's current offers at checkout.
const monthly = 799;
const yearly = 5999;
const inr = (amount: number) => '₹' + amount.toLocaleString('en-IN');

export function Pricing() {
  return (
    <main className="pricing">
      <img src="/hello.webp" alt="" width="106" height="106" />
      <h1>
        Mr.OneHook pricing<span className="dot">.</span>
      </h1>
      <p>Free with Must and Super. Pro is included with Infinity.</p>
      <div className="plans">
        <section aria-labelledby="free">
          <h2 id="free">Free</h2>
          <p className="rate">
            <strong>₹0</strong> / month
          </p>
          <p>Included with Must and Super</p>
          <ul>
            <li>
              <Check aria-hidden />
              10 messages a day
            </li>
            <li>
              <Check aria-hidden />1 saved chat
            </li>
            <li>
              <Check aria-hidden />
              Text only
            </li>
          </ul>
          <p className="limits">Your message limit resets at midnight UTC.</p>
        </section>
        <section aria-labelledby="pro" className="pro">
          <h2 id="pro">Pro</h2>
          <p className="rate">
            <strong>{inr(monthly)}</strong> / month
          </p>
          <p>
            or {inr(yearly)} / year{' '}
            <span className="saving">Save {inr(monthly * 12 - yearly)}</span>
          </p>
          <ul>
            <li>
              <Check aria-hidden />
              Unlimited messages
            </li>
            <li>
              <Check aria-hidden />3 saved chats
            </li>
            <li>
              <Check aria-hidden />
              Photos, documents, voice notes and videos
            </li>
          </ul>
          <p className="limits">
            Up to 3 files per message, 5 MB each. A monthly file processing allowance applies.
          </p>
        </section>
      </div>
      <div className="plan-actions">
        <p>Check your plan and upgrade availability in OneHook under Settings → Mr OneHook Pro.</p>
        <a
          className="pill dark"
          href="https://onehook.club/login"
          {...trackProps(UiElement.LANDING_LOGIN)}
        >
          Sign in to OneHook <ArrowUpRight aria-hidden size={17} />
        </a>
        <p>Pro upgrades Mr.OneHook chat. Discover requires Infinity.</p>
        <a
          className="membership"
          href="https://onehook.club/pricing"
          {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'pricing' })}
        >
          Compare OneHook memberships <ArrowUpRight aria-hidden size={16} />
        </a>
      </div>
    </main>
  );
}
