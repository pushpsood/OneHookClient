import { QRCodeSVG } from 'qrcode.react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  inviterOf,
  invitationLink,
  placesLine,
  validUntil,
  type InvitationContent,
} from '../../lib/invitation';

const INK = '#0e0b10';
const GOLD = '#e8c77a';
const GOLD_DEEP = '#b88a3b';
const CREAM = '#faf2e6';
const PINK = '#ff8fc7';
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const SERIF = "'New York', 'Iowan Old Style', Georgia, 'Times New Roman', serif";
const MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";

/** Breaks the code into lines of `per` characters (codes are long: 256-bit). */
function codeLines(code: string, per = 30): string[] {
  const out: string[] = [];
  for (let i = 0; i < code.length; i += per) out.push(code.slice(i, i + per));
  return out;
}

/**
 * The invitation card: a dark "private invitation" with a gold edge and a centered ticket
 * with the QR (the redeem link), the code and the deadline. SVG on a 400×500 canvas, so the same markup
 * previews on the page and rasterises to a 1080×1350 share image (`invitationCardSvg`).
 */
export function InvitationCard({
  content,
  className,
  width = 400,
}: {
  content: InvitationContent;
  className?: string;
  /** Rendered width; the height follows the 4:5 canvas. */
  width?: number;
}) {
  const link = invitationLink(content.code, content.inviterName);
  const from = Array.from(inviterOf(content));
  const byline = (from.length > 24 ? from.slice(0, 23).join('') + '…' : from.join('')) + ' saved you a place on OneHook.';
  return (
    <svg
      viewBox="0 0 400 500"
      width={width}
      height={(width * 5) / 4}
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label={`OneHook invitation from ${inviterOf(content)}. Code ${content.code}. ${validUntil(content.expiresAt)}, ${placesLine(content)}.`}
    >
      <defs>
        <radialGradient id="ohInvGlow" cx="0.9" cy="0" r="0.9">
          <stop offset="0" stopColor={PINK} stopOpacity="0.32" />
          <stop offset="1" stopColor={PINK} stopOpacity="0" />
        </radialGradient>
        <linearGradient id="ohInvGold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={GOLD} />
          <stop offset="0.5" stopColor={GOLD_DEEP} />
          <stop offset="1" stopColor={GOLD} />
        </linearGradient>
      </defs>
      <rect width="400" height="500" fill={INK} />
      <rect width="400" height="500" fill="url(#ohInvGlow)" />
      <rect x="10" y="10" width="380" height="480" rx="24" fill="none" stroke="url(#ohInvGold)" strokeWidth="1.5" />

      <text x="28" y="50" fill={CREAM} fontFamily={SANS} fontWeight="900" fontSize="15" letterSpacing="-0.6">
        ONEHOOK.
      </text>
      <text x="372" y="49" textAnchor="end" fill={GOLD} fontFamily={SANS} fontWeight="900" fontSize="9.5" letterSpacing="2.2">
        PRIVATE INVITATION
      </text>

      <text x="200" y="102" textAnchor="middle" fill={CREAM} fontFamily={SERIF} fontWeight="800" fontSize="36">
        You&rsquo;re invited.
      </text>
      <text x="200" y="129" textAnchor="middle" fill={GOLD} fontFamily={SERIF} fontStyle="italic"
        fontSize={from.length > 14 ? 13 : 15}
        textLength={from.length > 14 ? 330 : undefined} lengthAdjust="spacingAndGlyphs">
        {byline}
      </text>

      <rect x="112" y="150" width="176" height="176" rx="14" fill="#fff" />
      <QRCodeSVG value={link} x={124} y={162} size={152} level="Q" bgColor="#fff" fgColor={INK} />
      <text x="200" y="349" textAnchor="middle" fill={CREAM} fillOpacity="0.8" fontFamily={SANS} fontSize="13">
        Scan to claim your place
      </text>
      <path d="M28 368H372" stroke={GOLD} strokeOpacity="0.35" />
      <text x="200" y="393" textAnchor="middle" fill={GOLD} fontFamily={SANS} fontWeight="900" fontSize="10" letterSpacing="1.8">
        YOUR INVITE CODE
      </text>
      {codeLines(content.code).map((line, i) => (
        <text key={i} x="200" y={414 + i * 18} textAnchor="middle" fill={CREAM} fontFamily={MONO} fontWeight="600" fontSize="14">
          {line}
        </text>
      ))}
      <text x="200" y="460" textAnchor="middle" fill={GOLD} fontFamily={SANS} fontWeight="600" fontSize="13">
        {validUntil(content.expiresAt)} · {placesLine(content)}
      </text>
    </svg>
  );
}

/** The card's standalone SVG markup (for rasterising to the share image). */
export function invitationCardSvg(content: InvitationContent): string {
  return renderToStaticMarkup(<InvitationCard content={content} width={1080} />);
}
