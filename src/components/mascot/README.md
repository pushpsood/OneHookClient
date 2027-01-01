# OneHook mascot

Mr.OneHook is the pink, egg-shaped character with a raised hand. The artwork to edit depends on where it appears.

| Surface | Source |
| --- | --- |
| Landing page, science page and Messenger | [AlienScanner.tsx](AlienScanner.tsx) draws the character as an inline SVG. |
| Chat launcher and member chat | [Chatbot/Mascot.tsx](../Chatbot/Mascot.tsx) draws a separate character with five moods. |
| Mr.OneHook introduction, pricing and public chat | The [standalone site](../../mr-onehook/) loads [hello.webp](../../mr-onehook/public/hello.webp). Its [favicons](../../mr-onehook/public/) also live there. |
| SVG exports for mobile and marketing | [onehook-alien-mascot.svg](onehook-alien-mascot.svg) is the source for the static files. |

## React usage

[The module entry point](index.ts) exports `AlienScanner`, `ALIEN_MASCOT_SVG`, `MASCOT_COLOR_VARIANTS` and `generateCustomMascotSVG`. Import [MascotReveal](MascotReveal.tsx) and [AiSparkle](AiSparkle.tsx) directly from their files.

```tsx
import { AlienScanner } from '@/components/mascot';

export function MascotExamples({ openVideo }: { openVideo: () => void }) {
  return (
    <>
      <AlienScanner size={150} onClick={openVideo} />
      <AlienScanner size={34} bare />
      <div className="size-24">
        <AlienScanner bare portrait className="size-full" />
      </div>
    </>
  );
}
```

The full version includes a paintbrush, bucket, ground shadow and silver sparkle ring. Allow space around the character for the ring, which measures 320% of the wrapper. The SVG stays horizontally centered and bottom-aligned with `preserveAspectRatio="xMidYMax meet"`.

### AlienScanner props

All props are optional.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `size` | `number` | Unset | Sets width and height in pixels. Omit it to size the wrapper with CSS. |
| `className` | `string` | Unset | Adds classes to the wrapper `div`. |
| `style` | `React.CSSProperties` | Unset | Applies inline styles to the wrapper, overriding `size` where specified. |
| `primaryColor` | `string` | `#ff69b4` | Colors the body, limbs and paint. |
| `scanColor` | `string` | `#0052CC` | Colors the irises. |
| `bare` | `boolean` | `false` | Removes the tools, shadow and silver ring. Both hands remain visible. |
| `portrait` | `boolean` | `false` | Stops idle animation, pointer tracking and excitement, and hides the silver ring. Use with `bare` to remove the tools and shadow too. |
| `settled` | `boolean` | `false` | Shows the completed silver ring immediately. Has no effect with `bare` or `portrait`. |
| `onClick` | `() => void` | Unset | Wraps the character in a button and calls the handler on activation. |
| `hoverLabel` | `string` | `Click to watch Mr.OneHook explain more about onehook.club` | Supplies the button's accessible name and the tooltip text. |
| `forceExcited` | `boolean` | `false` | Holds the excited state when `onClick` is set and `portrait` is off. |
| `hideTooltips` | `boolean` | `false` | Hides both the tooltip and the social links. The button keeps its accessible name. |

### Motion and interaction

- **Idle.** The raised arm sways on a four-second loop, the body breathes, the mouth moves and the eyes follow the cursor. A bare character still animates.
- **Excited.** With `onClick` set and `portrait` off, mouse hover, keyboard focus matching `:focus-visible` or `forceExcited` triggers a bounce, a swinging lower arm, wider eyes, a broader smile, faster breathing and three gold sparkles. The tooltip appears above the button unless hidden.
- **Social links.** Hovering an interactive wrapper also reveals Instagram and YouTube links below it, even in portrait mode. Keyboard focus and `forceExcited` alone leave them hidden. The button and links use `trackProps` with `LANDING_DEMO_INTERACT` and `LANDING_SOCIAL_LINK`, respectively.
- **Reduced motion.** [AiSparkle.css](AiSparkle.css) displays the finished ring immediately under `prefers-reduced-motion: reduce`. The character has its own motion settings. Use `portrait` for a still character.

## Where the React components appear

[Landing](../Landing.tsx) passes `focusGalaxy` to [MascotReveal](MascotReveal.tsx) when the “Explore the science” button is hovered or focused. [ScienceOrbitBackdrop](../science/ScienceOrbitBackdrop.tsx) places a `bare portrait` inside the science disc. The reveal draws its own four paths using the icons and labels from `DEFAULT_BRANCHES` in [AiSparkle.tsx](AiSparkle.tsx).

The introduction plays once when its marker enters view. Keyboard entry or reduced motion skips it. The portrait and watch button open the same video dialog. While the revealed portrait is in view, `mrOneHookPortraitToggle` tells [ChatbotWidget](../Chatbot/ChatbotWidget.tsx) to show a compact chat launcher. [The reveal tests](../../tests/mascot-reveal.test.tsx) cover these interactions.

[ScienceProcess](../science/ScienceProcess.tsx) uses a decorative `bare portrait` during the `mr-onehook` chapter. [Messenger](../messenger/Messenger.tsx) uses bare animated characters and a 108 px version with the full ring. On a revisit, `settled` lets the full ring appear immediately.

[ChatbotWidget](../Chatbot/ChatbotWidget.tsx) and [ChatView](../../features/chat/ChatView.tsx) use the separate [chat mascot](../Chatbot/Mascot.tsx). Its `mood` accepts `Happy`, `Neutral`, `Thinking`, `Sad` or `Excited`.

## Static SVG and color variants

[AlienMascot.svg.ts](AlienMascot.svg.ts) imports the [120 × 120 SVG](onehook-alien-mascot.svg) as text through Vite's `?raw` import. This version has a raised hand and ground shadow, with no paint tools or silver ring. Its default irises are sky blue (`#87ceeb`). The React component uses `#0052CC`.

```ts
import { ALIEN_MASCOT_SVG, MASCOT_COLOR_VARIANTS, generateCustomMascotSVG } from '@/components/mascot';

const original = ALIEN_MASCOT_SVG;
const { primaryColor, scanColor } = MASCOT_COLOR_VARIANTS.accent;
const accent = generateCustomMascotSVG(primaryColor, scanColor);
```

| Variant | Body and limbs | Irises |
| --- | --- | --- |
| `default` | `#ff69b4` | `#87ceeb` |
| `dark` | `#ff1493` | `#4682b4` |
| `light` | `#ffb6c1` | `#b0e0e6` |
| `accent` | `#ff0088` | `#00bfff` |

Both [the TypeScript helper](AlienMascot.svg.ts) and [the Node exporter](export-mascot.js) define these variants and replace the literal colors `#ff69b4` and `#87ceeb`. Keep both implementations in sync when changing the palette or the source SVG.

### Export files

Run the exporter from the OneHookClient root. With no arguments it exports all three sets, just like `--all`.

```sh
node src/components/mascot/export-mascot.js --all
```

Each platform flag below writes five SVG files under `src/components/mascot/exports/`. The script creates the directories as needed and overwrites matching filenames.

| Flag | Directory | Files |
| --- | --- | --- |
| `--ios` | `ios/` | `onehook-alien-mascot.svg` and four `onehook-alien-mascot-<variant>.svg` files |
| `--android` | `android/` | `onehook_alien_mascot.svg` and four `onehook_alien_mascot_<variant>.svg` files |
| `--marketing` | `marketing/` | Four `onehook-alien-<variant>.svg` files and `onehook-alien-highres.svg` with 1024 × 1024 dimensions and the original viewBox |
