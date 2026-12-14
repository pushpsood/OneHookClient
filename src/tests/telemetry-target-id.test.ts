/**
 * `ui_interaction.targetId` guard (erasure-reliability-and-lake-privacy.md, Phase B1).
 *
 * `targetId` reaches the analytics lake, so it may only carry an opaque id of the entity acted on
 * (user / match / request id). It must never carry a profile choice (gender, interested-in,
 * languages, interests, other answers), a device id, or free text.
 *
 * The scanner parses every product source file with the TypeScript compiler API, finds every
 * `trackProps(...)` / `trackUi(...)` call whose options set `targetId` (anywhere in the options
 * expression, including spreads and shorthand), and checks it against the pinned table below:
 *  - a new or changed `targetId` site fails until it is reviewed and classified here;
 *  - the elements that used to leak personal values must not set `targetId` at all;
 *  - an expression that names a device, a profile field, an input value or text fails outright.
 */
import ts from 'typescript';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAT_SETTING_TELEMETRY_KEY } from '../components/chat/ChatSettingsSheet';
import { CHAT_WALLPAPERS } from '../lib/chat-appearance';
import { CONVERSATION_SORTS } from '../lib/chat-sort';

const SRC_ROOT = new URL('../', import.meta.url).pathname;

export interface TargetIdSite {
  file: string;
  /** `UiElement` member name, e.g. `SEARCH_RESULT_OPEN`. */
  element: string;
  /** Source text of the `targetId` value expression. */
  expr: string;
}

/**
 * `user` / `match` / `request`: opaque entity ids.
 * `app_key`: a fixed, non-personal key from a code constant (sort option, wallpaper, careers role,
 * chat-setting key). Not an entity id; kept until the backend catalog gives these elements an id
 * kind of `none` or a value set (backend branch `feat/erasure-lake`).
 */
type Kind = 'user' | 'match' | 'request' | 'app_key';

const ALLOWED: ReadonlyArray<TargetIdSite & { kind: Kind }> = [
  { file: 'app/SearchDrawer.tsx', element: 'SEARCH_RESULT_OPEN', expr: 'candidate.id', kind: 'user' },
  { file: 'features/discovery/LikesYouView.tsx', element: 'LIKES_YOU_PROFILE_OPEN', expr: 'like.fromUserId', kind: 'user' },
  { file: 'features/chat/ChatView.tsx', element: 'CHAT_CONVERSATION_SWITCH', expr: 'row.id', kind: 'match' },
  { file: 'features/chat/KeepHooksChooser.tsx', element: 'CHAT_KEEP_HOOK_TOGGLE', expr: 'matchId', kind: 'match' },
  { file: 'features/chat/HookRequestsSheet.tsx', element: 'HOOK_REQUESTS_CANCEL', expr: 'String(r.requestId)', kind: 'request' },
  { file: 'features/chat/HookRequestsSheet.tsx', element: 'HOOK_REQUESTS_ACCEPT', expr: 'requestId', kind: 'request' },
  { file: 'features/chat/HookRequestsSheet.tsx', element: 'HOOK_REQUESTS_DECLINE', expr: 'requestId', kind: 'request' },
  { file: 'features/chat/HookRequestsSheet.tsx', element: 'HOOK_REQUESTS_BLOCK', expr: 'requestId', kind: 'request' },
  { file: 'features/chat/ChatView.tsx', element: 'CHAT_CONVERSATION_SORT', expr: 'opt.id', kind: 'app_key' },
  { file: 'features/chat/ArchivedChatsDialog.tsx', element: 'CHAT_CONVERSATION_SORT', expr: 'opt.id', kind: 'app_key' },
  { file: 'components/chat/WallpaperGrid.tsx', element: 'CHAT_SETTINGS_WALLPAPER_SELECT', expr: 'w.id', kind: 'app_key' },
  { file: 'components/careers/Careers.tsx', element: 'LANDING_CAREERS_APPLY', expr: 'role.id', kind: 'app_key' },
  { file: 'components/chat/ChatSettingsSheet.tsx', element: 'CHAT_SETTINGS_NOTIFICATION_TOGGLE', expr: 'CHAT_SETTING_TELEMETRY_KEY[s.key]', kind: 'app_key' },
  { file: 'components/chat/ChatSettingsSheet.tsx', element: 'CHAT_SETTINGS_NOTIFICATION_TOGGLE|CHAT_SETTINGS_PRIVACY_TOGGLE', expr: 'CHAT_SETTING_TELEMETRY_KEY[t.key]', kind: 'app_key' },
];

/** Elements whose `targetId` used to carry a profile choice, a language or a device id. */
const NO_TARGET_ID_ELEMENTS = [
  'PROFILE_EDIT_CHOICE_SELECT', // gender, interested-in, languages, interests
  'CALL_CAPTION_LANGUAGE_SELECT', // chosen caption language
  'CHAT_HISTORY_RECOVER_METHOD', // source device id
  'SETTINGS_DEVICE_REVOKE', // device id
  'SETTINGS_DEVICE_REVOKE_CONFIRM', // device id
];

/** Expressions that are never an opaque entity id. */
const FORBIDDEN_EXPR =
  /device|gender|interest|lang|locale|\.value\b|\.target\b|label|name|text|bio|answer|prompt|email|phone|location|city|school|job|work|religion|politic|drink|smok|drug|^['"`]/i;

const TRACK_FNS = new Set(['trackProps', 'trackUi']);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'tests' || p.includes('/lib/analytics/generated')) continue;
      out.push(...sourceFiles(p));
    } else if (/\.(tsx?|jsx?)$/.test(name) && !/\.(spec|test)\.[jt]sx?$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

/** Every `targetId` set inside a `trackProps` / `trackUi` options argument in `code`. */
export function scanTargetIds(file: string, code: string): TargetIdSite[] {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const sites: TargetIdSite[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && TRACK_FNS.has(node.expression.text)) {
      const [el, opts] = node.arguments;
      // `UiElement.X`, or every `UiElement.*` a conditional element expression can pick, joined by `|`.
      const names: string[] = [];
      const collect = (n: ts.Node) => {
        if (ts.isPropertyAccessExpression(n) && n.expression.getText(sf) === 'UiElement') names.push(n.name.text);
        ts.forEachChild(n, collect);
      };
      if (el) collect(el);
      const element = names.length ? [...new Set(names)].sort().join('|') : (el?.getText(sf) ?? '?');
      const findTarget = (n: ts.Node) => {
        if (ts.isPropertyAssignment(n) && n.name.getText(sf) === 'targetId') {
          sites.push({ file, element, expr: n.initializer.getText(sf) });
        } else if (ts.isShorthandPropertyAssignment(n) && n.name.text === 'targetId') {
          sites.push({ file, element, expr: 'targetId' });
        }
        ts.forEachChild(n, findTarget);
      };
      if (opts) findTarget(opts);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return sites;
}

function violations(sites: TargetIdSite[]): string[] {
  const key = (s: TargetIdSite) => `${s.file} ${s.element} ${s.expr}`;
  const allowed = new Set(ALLOWED.map(key));
  const out: string[] = [];
  for (const s of sites) {
    if (s.element.split('|').some((e) => NO_TARGET_ID_ELEMENTS.includes(e))) out.push(`${key(s)}: this element must not set targetId`);
    else if (FORBIDDEN_EXPR.test(s.expr)) out.push(`${key(s)}: not an opaque entity id`);
    else if (!allowed.has(key(s))) out.push(`${key(s)}: unreviewed targetId (classify it in ALLOWED)`);
  }
  return out;
}

describe('ui_interaction.targetId carries only opaque ids', () => {
  const sites = sourceFiles(SRC_ROOT).flatMap((f) => scanTargetIds(relative(SRC_ROOT, f), readFileSync(f, 'utf8')));

  it('every targetId site is a reviewed entity id or app key', () => {
    expect(violations(sites)).toEqual([]);
  });

  it('the pinned table matches the code exactly (no stale entries)', () => {
    const found = sites.map((s) => `${s.file} ${s.element} ${s.expr}`).sort();
    const pinned = ALLOWED.map((s) => `${s.file} ${s.element} ${s.expr}`).sort();
    expect([...new Set(found)]).toEqual(pinned);
  });

  it('app-key targetIds come from fixed, non-personal snake_case constants', () => {
    const keys = [
      ...Object.values(CHAT_SETTING_TELEMETRY_KEY),
      ...CONVERSATION_SORTS.map((o) => o.id),
      ...CHAT_WALLPAPERS.map((w) => w.id),
    ];
    for (const k of keys) expect(k).toMatch(/^[a-z0-9_]+$/);
  });
});

describe('targetId scanner self-tests', () => {
  // Scanned as a reviewed file, so a failure here comes from the rule under test, not "unreviewed".
  const scan = (code: string) => violations(scanTargetIds('app/SearchDrawer.tsx', `export const C = () => (${code});`));
  const NO_TARGET = 'this element must not set targetId';
  const NOT_ID = 'not an opaque entity id';

  it.each([
    ['gender / interested-in choice', '<b {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT, { targetId: g.value })} />', NO_TARGET],
    ['interest choice', '<b {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT, { targetId: interest })} />', NO_TARGET],
    ['device id', '<b {...trackProps(UiElement.SETTINGS_DEVICE_REVOKE, { targetId: device.deviceId })} />', NO_TARGET],
    ['recovery device id', "<b {...trackProps(UiElement.CHAT_HISTORY_RECOVER_METHOD, { value: 'device', targetId: d.id })} />", NO_TARGET],
    ['caption language', 'trackUi(UiElement.CALL_CAPTION_LANGUAGE_SELECT, { targetId: code })', NO_TARGET],
    ['device id on another element', '<b {...trackProps(UiElement.SEARCH_RESULT_OPEN, { targetId: d.deviceId })} />', NOT_ID],
    ['input value', 'trackUi(UiElement.SEARCH_RESULT_OPEN, { targetId: e.target.value })', NOT_ID],
    ['language field', 'trackUi(UiElement.SEARCH_RESULT_OPEN, { targetId: lang.value })', NOT_ID],
    ['free-text literal', "trackUi(UiElement.SEARCH_RESULT_OPEN, { targetId: 'hello there' })", NOT_ID],
    ['profile field', 'trackUi(UiElement.SEARCH_RESULT_OPEN, { targetId: profile.bio })', NOT_ID],
    ['an unreviewed expression in a spread', 'trackProps(UiElement.SEARCH_RESULT_OPEN, { ...(x ? { targetId } : {}) })', 'unreviewed'],
    ['an unreviewed id', 'trackProps(UiElement.SEARCH_RESULT_OPEN, { targetId: other.id })', 'unreviewed'],
  ])('fails on %s', (_name, code, reason) => {
    const v = scan(code);
    expect(v).toHaveLength(1);
    expect(v[0]).toContain(reason);
  });

  it('passes a reviewed entity id, the element id alone, and a catalog value without targetId', () => {
    expect(scan('trackProps(UiElement.SEARCH_RESULT_OPEN, { index: i, targetId: candidate.id })')).toEqual([]);
    expect(scan('trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT)')).toEqual([]);
    expect(scan("trackProps(UiElement.SETTINGS_DEVICE_REVOKE_CONFIRM, { value: 'remove' })")).toEqual([]);
  });
});
