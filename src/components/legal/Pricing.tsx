import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowRight, ArrowUpRight, Check, Minus } from 'lucide-react';
import { SubscriptionTier } from 'onehook-api-client';
import { SiteHeader, STORY_PAGE_TITLES } from '../common/SiteHeader';
import { SiteFooter } from '../common/SiteFooter';
import { GetAppLink } from '../common/GetAppLink';
import { Seo } from '../common/Seo';
import { ROUTE_SEO } from '../../config/seo-routes';
import { hideMrOneHook } from '../Chatbot/ChatbotWidget';
import { Accent } from '../science/ScienceUi';
import {
  ANNUAL_DISCOUNT_LABEL,
  DISCOVERY_PLAN_COPY,
  FEATURE_GROUPS,
  MEMBERSHIP_TIERS,
  formatInr,
  priceLabel,
  type BillingPeriod,
  type FeatureValue,
  type MembershipTier,
} from '../../config/membership.config';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import './Pricing.css';

const PLAN_ART = {
  [SubscriptionTier.MUST]: 'heart',
  [SubscriptionTier.SUPER]: 'spark',
  [SubscriptionTier.INFINITY]: 'infinity',
} as const;

// The two edges of the same ribbon cross behind the plans, clear of the headline.
function Ribbon() {
  return (
    <svg
      className="pricing-ribbon"
      viewBox="0 0 1440 520"
      preserveAspectRatio="none"
      fill="none"
      aria-hidden="true"
    >
      {Array.from({ length: 38 }, (_, i) => (
        <path
          key={i}
          stroke="currentColor"
          strokeWidth=".7"
          d={`M-40 ${84 + i * 6} C180 ${225 - i * 4} 390 ${400 + i * 3} 730 ${375 + i * 3} S1170 ${32 + i * 9} 1480 ${214 - i * 4}`}
        />
      ))}
    </svg>
  );
}

function BillingToggle({
  period,
  onChange,
}: {
  period: BillingPeriod;
  onChange: (p: BillingPeriod) => void;
}) {
  return (
    <div className="pricing-period" role="group" aria-label="Billing period">
      {(['monthly', 'annual'] as const).map((p) => (
        <button
          key={p}
          type="button"
          aria-pressed={period === p}
          onClick={() => onChange(p)}
          {...trackProps(UiElement.LANDING_PRICING_PERIOD_SELECT)}
        >
          {p === 'monthly' ? (
            'Monthly'
          ) : (
            <>
              Annual <span>{ANNUAL_DISCOUNT_LABEL}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}

function DownloadCta() {
  return (
    <GetAppLink className="pricing-download">
      Get the app <ArrowRight aria-hidden="true" size={16} />
    </GetAppLink>
  );
}

function TierCard({ tier, period }: { key?: string; tier: MembershipTier; period: BillingPeriod }) {
  const art = PLAN_ART[tier.wire];
  const saving = tier.pricing.monthly * 12 - tier.pricing.annual;
  const title = `plan-${tier.wire}`;
  return (
    <article
      aria-labelledby={title}
      className="pricing-plan"
      data-art={art}
      data-popular={tier.mostPopular}
    >
      <div className="pricing-plan-top">
        <img src={`/media/pricing/${art}.png`} alt="" width="320" height="320" />
        <h2 id={title}>{tier.displayName}</h2>
        {tier.mostPopular && <span className="pricing-badge whitespace-nowrap">Most popular</span>}
        <p className="pricing-price" aria-live="polite" aria-atomic>
          {tier.priceLabelOverride ?? (
            <>
              {formatInr(tier.pricing[period])}{' '}
              <span>/ {period === 'monthly' ? 'month' : 'year'}</span>
            </>
          )}
        </p>
        <p className="pricing-saving">
          {tier.pricing.monthly === 0
            ? 'No subscription needed'
            : period === 'annual'
              ? `Save ${formatInr(saving)} vs. paying monthly`
              : `Or ${formatInr(tier.pricing.annual)} for a full year`}
        </p>
      </div>
      <DownloadCta />
      <div className="pricing-benefits">
        <h3>
          {tier.inheritsFrom ? `Everything in ${tier.inheritsFrom}, plus` : 'What’s included'}
        </h3>
        <ul>
          {tier.highlights.map((item) => (
            <li key={item}>
              <Check size={16} aria-hidden="true" />
              {item}
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}

function FeatureCell({ value }: { value: FeatureValue }) {
  if (typeof value === 'string') return value;
  const Icon = value ? Check : Minus;
  return (
    <>
      <Icon size={18} className={value ? 'text-[#1f3a6b]' : 'text-[#a3abb8]'} aria-hidden="true" />
      <span className="sr-only">{value ? 'Included' : 'Not included'}</span>
    </>
  );
}

function Comparison({ period }: { period: BillingPeriod }) {
  const [differences, setDifferences] = useState(false);
  return (
    <section
      className="pricing-compare pricing-width"
      id="compare"
      aria-labelledby="compare-title"
      tabIndex={-1}
    >
      <div className="pricing-compare-heading">
        <h2 id="compare-title">
          Compare <Accent>plans.</Accent>
        </h2>
        <label>
          <input
            type="checkbox"
            role="switch"
            checked={differences}
            onChange={(e) => setDifferences(e.target.checked)}
          />
          Show differences only
        </label>
      </div>
      <table
        aria-labelledby="compare-title"
        className="w-full min-w-[560px] table-fixed border-separate border-spacing-0"
      >
        <thead>
          <tr>
            <th scope="col">Features</th>
            {MEMBERSHIP_TIERS.map((tier) => (
              <th key={tier.wire} scope="col" data-popular={tier.mostPopular}>
                {tier.displayName}
                <span>{priceLabel(tier, period)}</span>
              </th>
            ))}
          </tr>
        </thead>
        {FEATURE_GROUPS.map((group) => {
          const rows = differences
            ? group.rows.filter((row) => new Set(Object.values(row.values)).size > 1)
            : group.rows;
          if (!rows.length) return null;
          return (
            <tbody key={group.title}>
              <tr>
                <th scope="rowgroup" colSpan={MEMBERSHIP_TIERS.length + 1}>
                  {group.title}
                </th>
              </tr>
              {rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  {MEMBERSHIP_TIERS.map((tier) => (
                    <td key={tier.wire} data-popular={tier.mostPopular}>
                      <FeatureCell value={row.values[tier.wire]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          );
        })}
      </table>
      <p className="pricing-legend">
        <span>
          <Check size={16} aria-hidden="true" /> Included
        </span>
        <span>
          <Minus size={16} aria-hidden="true" /> Not included
        </span>
        <span>
          <span aria-hidden="true">∞</span> Unlimited
        </span>
      </p>
    </section>
  );
}

export function Pricing() {
  const [period, setPeriod] = useState<BillingPeriod>('monthly');

  return (
    <div className="min-h-screen bg-white">
      <Seo {...ROUTE_SEO['/pricing']} path="/pricing" />
      <SiteHeader pageTitle="Pricing" fitTitles={STORY_PAGE_TITLES} />
      <main className="pricing-page">
        <div className="pricing-overview" {...hideMrOneHook}>
          <Ribbon />
          <section className="pricing-width" aria-labelledby="pricing-title">
            <div className="pricing-intro">
              <h1 id="pricing-title">
                Three plans. <Accent>One connection.</Accent>
              </h1>
              <p className="pricing-lede">
                Focus on one person at a time.{' '}
                <Link
                  to="/messenger"
                  {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'messenger' })}
                >
                  OneHook Messenger
                  <ArrowUpRight size={14} aria-hidden="true" />
                </Link>{' '}
                is free forever.
              </p>
              <BillingToggle period={period} onChange={setPeriod} />
              <a
                href="#compare"
                className="pricing-jump"
                {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'pricing' })}
              >
                Compare all features <ArrowDown size={14} aria-hidden="true" />
              </a>
            </div>
            <div className="pricing-plans grid lg:grid-cols-3">
              {MEMBERSHIP_TIERS.map((tier) => (
                <TierCard key={tier.wire} tier={tier} period={period} />
              ))}
            </div>
          </section>
        </div>
        <section className="pricing-width py-5 text-center" aria-label="Mr OneHook plans">
          <h2 className="text-lg font-semibold">Mr OneHook Pro</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-relaxed">
            Infinity includes Pro. You can also subscribe to Pro separately for chat features.{' '}
            {DISCOVERY_PLAN_COPY}
          </p>
          <a
            href="https://mr.onehook.club/pricing"
            className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold hover:underline"
            {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'pricing' })}
          >
            Compare Mr.OneHook plans <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </section>
        <Comparison period={period} />
        <section className="pricing-close" {...hideMrOneHook}>
          <Ribbon />
          <div className="pricing-width">
            <h2>
              Start <Accent dark>for free.</Accent>
            </h2>
            <p>
              Manage your membership in the OneHook app. <br />
              All prices are in Indian rupees (₹).
            </p>
            <DownloadCta />
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
