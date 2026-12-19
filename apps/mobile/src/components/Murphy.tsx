import { memo, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Animated, View, type ViewStyle } from 'react-native';
import Svg, { Circle, Ellipse, G, Path } from 'react-native-svg';

import type { MurphyAccessory } from '../format/activity';
import { mascotColors } from '../theme';
import { useReducedMotion } from './useReducedMotion';

/** The moods of the mascot (spec §3.1), `travaille` while a tool works (#103), `ecrit` while
 * the reply comes in (#261), and the faces of the hands-free mode (#415): `ecoute`, `parle`,
 * `ravi` (a card confirmed), `perplexe` (an answer not understood) and `desole` (an error). */
export type MurphyMood =
  | 'content'
  | 'reflechit'
  | 'ecrit'
  | 'oups'
  | 'dodo'
  | 'travaille'
  | 'ecoute'
  | 'parle'
  | 'ravi'
  | 'perplexe'
  | 'desole';

export interface MurphyProps {
  mood: MurphyMood;
  /** Width and height, in px: the mascot is square. */
  size: number;
  /**
   * `true` (the default) when the mascot stands alone: it is an image that says its mood. `false`
   * when what holds it already speaks for Murphy (a reply): it is then hidden from screen readers.
   */
  accessible?: boolean;
  /** What it holds while it works (`travaille` only): a magnifier by default. */
  accessory?: MurphyAccessory | undefined;
  /**
   * How far the mouth of `parle` opens, from 0 (closed) to 1 (wide open): the volume of the
   * sound played, driven outside (#415). Without it, the mouth stays half open.
   */
  mouth?: Animated.Value | undefined;
}

/** What a screen reader says of the mascot, by mood. */
export const MURPHY_LABELS: Readonly<Record<MurphyMood, string>> = Object.freeze({
  content: 'Murphy est content',
  reflechit: 'Murphy réfléchit',
  ecrit: 'Murphy écrit',
  oups: 'Murphy a eu un souci',
  dodo: 'Murphy fait dodo',
  travaille: 'Murphy travaille',
  ecoute: 'Murphy écoute',
  parle: 'Murphy parle',
  ravi: 'Murphy est ravi',
  perplexe: 'Murphy est perplexe',
  desole: 'Murphy est désolé',
});

// Drawn on a 100 × 100 grid: a rounded bubble with a tail at the bottom left, centred, its face
// centred on x = 50. Strokes and eyes are thick enough to read at 24 px.
const VIEW_BOX = '0 0 100 100';
// The « z » of `dodo` sits above the bubble: the grid grows upwards (and sideways, to stay square).
const DODO_VIEW_BOX = '-9 -18 118 118';
// The thought bubble of `reflechit` (#261) sits above too: three grey dots, and the eyes of the
// look that travels under them. Square as well, wide enough for the dots on the right.
const REFLECHIT_VIEW_BOX = '-14 -26 128 128';
// Its grid, and where it starts on the left: a unit of it is `size / 128` px.
const REFLECHIT_GRID = 128;
const REFLECHIT_LEFT = -14;

const STROKE = {
  stroke: mascotColors.face,
  strokeWidth: 6.5,
  strokeLinecap: 'round',
  fill: 'none',
} as const;

/** Two round eyes, the left one at (x, y), 24 apart. */
function eyes(x: number, y: number, r: number): ReactElement {
  return (
    <>
      <Circle cx={x} cy={y} r={r} fill={mascotColors.face} />
      <Circle cx={x + 24} cy={y} r={r} fill={mascotColors.face} />
    </>
  );
}

const cheeks = (
  <>
    <Circle cx={25} cy={50} r={6} fill={mascotColors.cheek} />
    <Circle cx={75} cy={50} r={6} fill={mascotColors.cheek} />
  </>
);

/** The face of a Murphy busy with his hand: at work, or writing (#261). */
const WORKING_FACE = (
  <G>
    {eyes(42, 41, 6.5)}
    <Path d="M47 55 Q52 59 57 55" {...STROKE} />
    {cheeks}
  </G>
);

/** The eyes of `reflechit`, drawn apart: `LookingEyes` moves them while he thinks. */
const THINKING_EYES = eyes(41, 33, 7);

/** The pencil of `ecrit`, held at the bottom right of the bubble, lead down and to the left. */
const PENCIL = (
  <G>
    <Path
      d="M64 92 L88 64"
      stroke={mascotColors.pencil}
      strokeWidth={9}
      strokeLinecap="round"
      fill="none"
    />
    <Path
      d="M64 92 L61 96"
      stroke={mascotColors.body}
      strokeWidth={5}
      strokeLinecap="round"
      fill="none"
    />
  </G>
);

/** The bubble with its tail, drawn on the screen of the startup wink. */
const bubble = (
  <>
    {/* A rounded rectangle, from (6, 6) to (94, 74), with corners of radius 26. */}
    <Path d="M32 6 H68 A26 26 0 0 1 94 32 V48 A26 26 0 0 1 68 74 H32 A26 26 0 0 1 6 48 V32 A26 26 0 0 1 32 6 Z" />
    <Path d="M22 66 L16 94 L46 72 Z" />
  </>
);

/** The sad eyebrows of `desole`, over the eyes of `oups`. */
const SAD_BROWS = (
  <Path
    d="M30 31 L44 26 M70 31 L56 26"
    stroke={mascotColors.face}
    strokeWidth={5}
    strokeLinecap="round"
    fill="none"
  />
);

/**
 * The faces of the hands-free mode that blink (#415): their eyes are drawn apart, by `BlinkingEyes`,
 * which closes them a moment now and then. `y` is the line of the eyes on the grid, where they
 * close.
 */
const BLINKING_EYES: Partial<Record<MurphyMood, { eyes: ReactElement; y: number }>> = {
  // Big attentive eyes, with a white shine.
  ecoute: {
    eyes: (
      <G>
        <Circle cx={37} cy={37} r={8} fill={mascotColors.face} />
        <Circle cx={63} cy={37} r={8} fill={mascotColors.face} />
        <Circle cx={39.5} cy={34.5} r={2.2} fill={mascotColors.shine} />
        <Circle cx={65.5} cy={34.5} r={2.2} fill={mascotColors.shine} />
      </G>
    ),
    y: 37,
  },
  parle: { eyes: eyes(38, 37, 7), y: 37 },
  // One eye wide, the other narrowed under a raised eyebrow.
  perplexe: {
    eyes: (
      <G>
        <Circle cx={38} cy={39} r={7} fill={mascotColors.face} />
        <Circle cx={63} cy={38} r={5} fill={mascotColors.face} />
      </G>
    ),
    y: 38.5,
  },
};

/** The mouth of `parle`, wide open: `TalkingMouth` closes it more or less with the sound. */
const TALKING_MOUTH = <Ellipse cx={50} cy={54} rx={9} ry={9} fill={mascotColors.face} />;

const FACES: Record<MurphyMood, ReactElement> = {
  content: (
    <G>
      {eyes(38, 38, 7)}
      <Path d="M41 50 Q50 60 59 50" {...STROKE} />
      {cheeks}
    </G>
  ),
  // Mouth flat, and the little dot against the bubble: thinking. The eyes travel above, drawn by
  // `LookingEyes` — the same eyes as here, but moving.
  reflechit: (
    <G>
      <Path d="M45 52 L55 52" {...STROKE} />
      {cheeks}
      <Circle cx={80} cy={0} r={2.6} fill={mascotColors.thought} />
    </G>
  ),
  // Smaller eyes, a frown, no cheeks.
  oups: (
    <G>
      {eyes(38, 40, 6)}
      <Path d="M41 57 Q50 48 59 57" {...STROKE} />
    </G>
  ),
  // Eyes down and to the right, towards what the hand does, a small smile: busy, or writing.
  travaille: WORKING_FACE,
  ecrit: WORKING_FACE,
  // Closed eyes, and a « z » above the bubble.
  dodo: (
    <G>
      <Path d="M30 39 Q38 46 46 39 M54 39 Q62 46 70 39" {...STROKE} />
      <Path d="M47 53 L53 53" {...STROKE} />
      {cheeks}
      <Path
        d="M86 -15 H101 L86 -1 H101"
        stroke={mascotColors.sleep}
        strokeWidth={5}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </G>
  ),
  // The eyes are drawn by `BlinkingEyes`, the mouth of `parle` by `TalkingMouth`.
  ecoute: (
    <G>
      <Path d="M43 51 Q50 57 57 51" {...STROKE} />
      {cheeks}
    </G>
  ),
  parle: cheeks,
  // Eyes squinted with pleasure, mouth wide open.
  ravi: (
    <G>
      <Path d="M30 40 Q38 31 46 40 M54 40 Q62 31 70 40" {...STROKE} />
      <Path
        d="M38 50 Q50 66 62 50 Z"
        fill={mascotColors.face}
        stroke={mascotColors.face}
        strokeWidth={4}
        strokeLinejoin="round"
      />
      {cheeks}
    </G>
  ),
  // A raised eyebrow, and a wavy mouth.
  perplexe: (
    <G>
      <Path
        d="M55 27 L70 23"
        stroke={mascotColors.face}
        strokeWidth={5}
        strokeLinecap="round"
        fill="none"
      />
      <Path d="M40 55 Q45 50 50 55 Q55 60 60 55" {...STROKE} strokeWidth={6} />
      {cheeks}
    </G>
  ),
  // `oups`, with sad eyebrows: sorry.
  desole: (
    <G>
      {eyes(38, 40, 6)}
      {SAD_BROWS}
      <Path d="M41 57 Q50 48 59 57" {...STROKE} />
    </G>
  ),
};

/** The lines of an accessory: light, on the ground of the screen and on the bubble. */
const TOOL_STROKE = {
  stroke: mascotColors.tool,
  // As thick as the lines of the face, at least: they must read at 24 px.
  strokeWidth: STROKE.strokeWidth,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;
const TOOL_LINE = { ...TOOL_STROKE, fill: 'none' } as const;
/** A closed shape of an accessory: dark inside, so it stands out on the bubble. */
const TOOL_SHAPE = { ...TOOL_STROKE, fill: mascotColors.toolFill } as const;

/** A pair of glasses on the eyes of `travaille`: clear lenses, or dark ones in the sun. */
function glasses(lens: 'clear' | 'dark'): ReactElement {
  const frame = lens === 'clear' ? TOOL_LINE : TOOL_SHAPE;
  return (
    <G>
      <Circle cx={42} cy={41} r={11} {...frame} />
      <Circle cx={66} cy={41} r={11} {...frame} />
      <Path d="M53 40 Q54 37 55 40 M31 39 L20 35 M77 39 L88 35" {...TOOL_LINE} />
    </G>
  );
}

// Drawn at the bottom right of the bubble, where a hand would hold them, except the glasses.
const ACCESSORY_DRAWINGS: Record<MurphyAccessory, ReactElement> = {
  magnifier: (
    <G>
      <Circle cx={72} cy={66} r={13} {...TOOL_SHAPE} />
      <Path d="M81 75 L93 87" {...TOOL_LINE} strokeWidth={8} />
    </G>
  ),
  binoculars: (
    <G>
      <Path d="M64 62 H82" {...TOOL_LINE} strokeWidth={8} />
      <Circle cx={62} cy={76} r={10} {...TOOL_SHAPE} />
      <Circle cx={84} cy={76} r={10} {...TOOL_SHAPE} />
    </G>
  ),
  book: (
    <G>
      <Path d="M56 64 Q66 58 76 64 Q86 58 96 64 V88 Q86 82 76 88 Q66 82 56 88 Z" {...TOOL_SHAPE} />
      <Path d="M76 64 V88" {...TOOL_LINE} />
    </G>
  ),
  newspaper: (
    <G>
      {/* A page from (58, 56) to (94, 90), with corners of radius 4. */}
      <Path
        d="M62 56 H90 A4 4 0 0 1 94 60 V86 A4 4 0 0 1 90 90 H62 A4 4 0 0 1 58 86 V60 A4 4 0 0 1 62 56 Z"
        {...TOOL_SHAPE}
      />
      <Path d="M66 67 H86 M66 79 H79" {...TOOL_LINE} />
    </G>
  ),
  glasses: glasses('clear'),
  umbrella: (
    <G>
      <Path d="M56 72 A20 20 0 0 1 96 72 Z" {...TOOL_SHAPE} />
      <Path d="M76 72 V90 Q76 96 70 94" {...TOOL_LINE} />
    </G>
  ),
  cloud: (
    <Path
      d="M62 90 H88 A10 10 0 0 0 87 70 A13 13 0 0 0 63 73 A9 9 0 0 0 62 90 Z"
      {...TOOL_STROKE}
      fill={mascotColors.tool}
    />
  ),
  sunglasses: glasses('dark'),
  watch: (
    <G>
      <Path d="M76 52 V58 M76 88 V94" {...TOOL_LINE} strokeWidth={9} />
      <Circle cx={76} cy={73} r={15} {...TOOL_SHAPE} />
      <Path d="M76 66 V73 L81 76" {...TOOL_LINE} />
    </G>
  ),
  hourglass: (
    <G>
      <Path d="M65 56 H87 L76 74 L87 92 H65 L76 74 Z" {...TOOL_SHAPE} />
      <Path d="M60 56 H92 M60 92 H92" {...TOOL_LINE} />
      <Path d="M70 90 L76 83 L82 90 Z" fill={mascotColors.tool} />
    </G>
  ),
  wrench: (
    <G>
      <Path d="M62 92 L80 74" {...TOOL_LINE} strokeWidth={9} />
      <Path d="M78 60 A12 12 0 1 0 94 76" {...TOOL_LINE} strokeWidth={7} />
    </G>
  ),
  gear: (
    <G>
      <Path
        d="M78 56 V62 M78 86 V92 M60 74 H66 M90 74 H96 M65 61 L69 65 M87 83 L91 87 M65 87 L69 83 M87 65 L91 61"
        {...TOOL_LINE}
      />
      <Circle cx={78} cy={74} r={11} {...TOOL_SHAPE} />
      <Circle cx={78} cy={74} r={3.5} fill={mascotColors.tool} />
    </G>
  ),
};

/** How far the mascot tilts each way while it works, and how long one swing takes. */
const WOBBLE_DEGREES = 6;
const WOBBLE_MS = 450;
const WOBBLE_PAUSE_MS = 900;

/**
 * Tilts what it holds gently to and fro, again and again: the mascot at work. Still when the
 * system asks for fewer animations.
 */
function Wobble({ children }: { children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  const [turn] = useState(() => new Animated.Value(0));
  useEffect(() => {
    turn.setValue(0);
    if (reduceMotion) return undefined;
    const swing = (toValue: number, duration: number) =>
      Animated.timing(turn, { toValue, duration, useNativeDriver: true });
    const animation = Animated.loop(
      Animated.sequence([
        swing(1, WOBBLE_MS / 2),
        swing(-1, WOBBLE_MS),
        swing(0, WOBBLE_MS / 2),
        Animated.delay(WOBBLE_PAUSE_MS),
      ]),
    );
    animation.start();
    return () => {
      animation.stop();
    };
  }, [turn, reduceMotion]);
  const rotate = turn.interpolate({
    inputRange: [-1, 1],
    outputRange: [`-${String(WOBBLE_DEGREES)}deg`, `${String(WOBBLE_DEGREES)}deg`],
  });
  return <Animated.View style={{ transform: [{ rotate }] }}>{children}</Animated.View>;
}

/** How long a whole look around takes, how far the eyes go, how long a pulse and a scribble take,
 * all on the 100-unit grid of the drawing (mockup of #261, part 1 option A and part 2 option A). */
const LOOK_MS = 3200;
const LOOK_UNITS = 4;
const PULSE_MS = 1200;
const SCRIBBLE_MS = 700;

/** A part of the mascot drawn apart, over the drawing, in the same square grid: an absolutely
 * positioned view of the same size, so that its content stands where the grid puts it, and moves
 * as one view (transforms and opacity, native driver). One style object, not an array of them:
 * see `Animated.View`'s style. */
function Overlay({
  size,
  viewBox,
  style,
  testID,
  children,
}: {
  size: number;
  viewBox: string;
  style: Animated.WithAnimatedValue<ViewStyle>;
  testID?: string;
  children: ReactElement;
}) {
  return (
    <Animated.View
      testID={testID}
      style={{ position: 'absolute', width: size, height: size, ...style }}
    >
      <Svg width={size} height={size} viewBox={viewBox}>
        {children}
      </Svg>
    </Animated.View>
  );
}

/** The eyes of `reflechit`: they go up to the left, then up to the right, and come back, in a
 * loop of about 3.2 s — someone looking for an idea. Still when the system asks for fewer
 * animations, and stopped when the mascot unmounts. */
function LookingEyes({ size }: { size: number }) {
  const reduceMotion = useReducedMotion();
  const [look] = useState(() => new Animated.Value(0));
  useEffect(() => {
    look.setValue(0);
    if (reduceMotion) return undefined;
    const move = (toValue: number, duration: number) =>
      Animated.timing(look, { toValue, duration, useNativeDriver: true });
    // Holds at each end of the look, as in the mockup: a third of the loop at rest.
    const animation = Animated.loop(
      Animated.sequence([
        move(0, LOOK_MS * 0.12),
        move(1, LOOK_MS * 0.08),
        move(1, LOOK_MS * 0.18),
        move(2, LOOK_MS * 0.08),
        move(2, LOOK_MS * 0.18),
        move(3, LOOK_MS * 0.08),
        move(3, LOOK_MS * 0.28),
      ]),
    );
    animation.start();
    return () => {
      animation.stop();
    };
  }, [look, reduceMotion]);
  // Four units of the mockup's 100-unit grid: on this 128-unit one, a unit is size / 128.
  const unit = (size * LOOK_UNITS) / REFLECHIT_GRID;
  return (
    <Overlay
      size={size}
      viewBox={REFLECHIT_VIEW_BOX}
      style={{
        transform: [
          {
            translateX: look.interpolate({
              inputRange: [0, 1, 2, 3],
              outputRange: [0, -unit, unit, 0],
            }),
          },
          {
            translateY: look.interpolate({
              inputRange: [0, 1, 2, 3],
              outputRange: [0, -unit, -unit, 0],
            }),
          },
        ],
      }}
    >
      {THINKING_EYES}
    </Overlay>
  );
}

/** How far apart the three dots of the thought bubble start, one after the other (#261). */
const THOUGHT_DOT_GAP_MS = 200;

/** One grey dot of the thought bubble of `reflechit`, at `x` on the grid, pulsing with its own
 * value, `offsetMs` after the one before. Still (and shown) when the system asks for fewer
 * animations. */
function ThoughtDot({ size, x, offsetMs }: { size: number; x: number; offsetMs: number }) {
  const reduceMotion = useReducedMotion();
  const [pulse] = useState(() => new Animated.Value(1));
  useEffect(() => {
    pulse.setValue(1);
    if (reduceMotion) return undefined;
    const beat = (toValue: number, duration: number) =>
      Animated.timing(pulse, { toValue, duration, useNativeDriver: true });
    const animation = Animated.sequence([
      Animated.delay(offsetMs),
      Animated.loop(Animated.sequence([beat(1, PULSE_MS / 2), beat(0.25, PULSE_MS / 2)])),
    ]);
    animation.start();
    return () => {
      animation.stop();
    };
  }, [pulse, reduceMotion, offsetMs]);
  return (
    <Overlay
      size={size}
      viewBox={REFLECHIT_VIEW_BOX}
      style={{
        opacity: pulse,
        transform: [
          { scale: pulse.interpolate({ inputRange: [0.25, 1], outputRange: [0.85, 1] }) },
        ],
        // The dot breathes around itself, not around the middle of the drawing: its place in the
        // view, which starts `REFLECHIT_LEFT` units in.
        transformOrigin: `${(((x - REFLECHIT_LEFT) / REFLECHIT_GRID) * 100).toFixed(1)}% 9%`,
      }}
    >
      <Circle cx={x} cy={-14} r={4} fill={mascotColors.thought} />
    </Overlay>
  );
}

/** The thought bubble of `reflechit`: three grey dots that pulse above the bubble, one after the
 * other, as in the mockup. */
function ThoughtDots({ size }: { size: number }) {
  return (
    <>
      <ThoughtDot size={size} x={66} offsetMs={0} />
      <ThoughtDot size={size} x={78} offsetMs={THOUGHT_DOT_GAP_MS} />
      <ThoughtDot size={size} x={90} offsetMs={2 * THOUGHT_DOT_GAP_MS} />
    </>
  );
}

/** The pencil of `ecrit`: small scribbling movements, as if it wrote. Still when the system asks
 * for fewer animations. */
function ScribblingPencil({ size }: { size: number }) {
  const reduceMotion = useReducedMotion();
  const [scribble] = useState(() => new Animated.Value(0));
  useEffect(() => {
    scribble.setValue(0);
    if (reduceMotion) return undefined;
    const stroke = (toValue: number, duration: number) =>
      Animated.timing(scribble, { toValue, duration, useNativeDriver: true });
    const animation = Animated.loop(
      Animated.sequence([
        stroke(1, SCRIBBLE_MS / 4),
        stroke(2, SCRIBBLE_MS / 4),
        stroke(3, SCRIBBLE_MS / 4),
        stroke(4, SCRIBBLE_MS / 4),
      ]),
    );
    animation.start();
    return () => {
      animation.stop();
    };
  }, [scribble, reduceMotion]);
  const unit = size / 100;
  return (
    <Overlay
      size={size}
      viewBox={VIEW_BOX}
      style={{
        transform: [
          {
            translateX: scribble.interpolate({
              inputRange: [0, 1, 2, 3, 4],
              outputRange: [0, -3, 2, -1, 0].map((waves) => waves * unit),
            }),
          },
          {
            translateY: scribble.interpolate({
              inputRange: [0, 1, 2, 3, 4],
              outputRange: [0, 1, -1, 2, 0].map((waves) => waves * unit),
            }),
          },
          {
            rotate: scribble.interpolate({
              inputRange: [0, 1, 2, 3, 4],
              outputRange: ['0deg', '-8deg', '4deg', '-4deg', '0deg'],
            }),
          },
        ],
        // Around the lead of the pencil, where a hand would hold it.
        transformOrigin: '62% 94%',
      }}
    >
      {PENCIL}
    </Overlay>
  );
}

/** How often the eyes blink in the hands-free mode (#415), and how long they take to close and
 * to open again: about every four seconds, as in the mockup. */
const BLINK_EVERY_MS = 3600;
const BLINK_CLOSE_MS = 80;
const BLINK_OPEN_MS = 100;
/** How far closed eyes stay open: a thin line. */
const BLINK_SHUT = 0.12;

/** The eyes of a face of the hands-free mode: they close a moment now and then. Still (open)
 * when the system asks for fewer animations, and stopped when the mascot unmounts. */
function BlinkingEyes({ size, eyes: drawn, y }: { size: number; eyes: ReactElement; y: number }) {
  const reduceMotion = useReducedMotion();
  const [open] = useState(() => new Animated.Value(1));
  useEffect(() => {
    open.setValue(1);
    if (reduceMotion) return undefined;
    const animation = Animated.loop(
      Animated.sequence([
        Animated.delay(BLINK_EVERY_MS),
        Animated.timing(open, {
          toValue: BLINK_SHUT,
          duration: BLINK_CLOSE_MS,
          useNativeDriver: true,
        }),
        Animated.timing(open, { toValue: 1, duration: BLINK_OPEN_MS, useNativeDriver: true }),
      ]),
    );
    animation.start();
    return () => {
      animation.stop();
    };
  }, [open, reduceMotion]);
  return (
    <Overlay
      size={size}
      viewBox={VIEW_BOX}
      testID="murphy-eyes"
      // The eyes close on their own line, not on the middle of the drawing.
      style={{ transform: [{ scaleY: open }], transformOrigin: `50% ${String(y)}%` }}
    >
      {drawn}
    </Overlay>
  );
}

/** How open the mouth of `parle` is when closed (a thin line), and without any sound given. */
const MOUTH_CLOSED = 2 / 9;
const MOUTH_HALF_OPEN = 0.4;

/** The mouth of `parle`: it opens with `mouth`, from 0 (closed) to 1, on the native thread. */
function TalkingMouth({ size, mouth }: { size: number; mouth: Animated.Value | undefined }) {
  const [still] = useState(() => new Animated.Value(MOUTH_HALF_OPEN));
  const opening = mouth ?? still;
  return (
    <Overlay
      size={size}
      viewBox={VIEW_BOX}
      testID="murphy-mouth"
      style={{
        transform: [
          {
            scaleY: opening.interpolate({
              inputRange: [0, 1],
              outputRange: [MOUTH_CLOSED, 1],
              extrapolate: 'clamp',
            }),
          },
        ],
        // Around the middle of the mouth.
        transformOrigin: '50% 54%',
      }}
    >
      {TALKING_MOUTH}
    </Overlay>
  );
}

/**
 * The mascot: a purple speech bubble with a face for each mood. It is provisional (spec §3.1):
 * everything about it stays in this component, so it can be redrawn without touching the screens.
 * What moves while it thinks or writes (#261) is drawn apart, over the drawing, and hidden from
 * screen readers with the rest of it.
 */
export const Murphy = memo(function Murphy({
  mood,
  size,
  accessible = true,
  accessory = 'magnifier',
  mouth,
}: MurphyProps) {
  const blinking = BLINKING_EYES[mood];
  const viewBox =
    mood === 'dodo' ? DODO_VIEW_BOX : mood === 'reflechit' ? REFLECHIT_VIEW_BOX : VIEW_BOX;
  const drawing = (
    <Svg width={size} height={size} viewBox={viewBox}>
      <G fill={mascotColors.body}>
        {/* A rounded rectangle, from (6, 6) to (94, 74), with corners of radius 26. */}
        <Path d="M32 6 H68 A26 26 0 0 1 94 32 V48 A26 26 0 0 1 68 74 H32 A26 26 0 0 1 6 48 V32 A26 26 0 0 1 32 6 Z" />
        <Path d="M22 66 L16 94 L46 72 Z" />
      </G>
      {FACES[mood]}
      {mood === 'travaille' && (
        <G testID={`murphy-accessory-${accessory}`}>{ACCESSORY_DRAWINGS[accessory]}</G>
      )}
    </Svg>
  );
  return (
    <View
      testID={`murphy-${mood}`}
      {...(accessible
        ? { accessible, accessibilityRole: 'image', accessibilityLabel: MURPHY_LABELS[mood] }
        : {
            accessible,
            accessibilityElementsHidden: true,
            importantForAccessibility: 'no-hide-descendants',
          })}
      style={{ width: size, height: size }}
    >
      <View style={{ width: size, height: size }}>
        {mood === 'travaille' ? <Wobble>{drawing}</Wobble> : drawing}
        {/* Only what moves listens to the system's setting: a still mascot does not. */}
        {mood === 'reflechit' && <LookingEyes size={size} />}
        {mood === 'reflechit' && <ThoughtDots size={size} />}
        {mood === 'ecrit' && <ScribblingPencil size={size} />}
        {blinking !== undefined && <BlinkingEyes size={size} eyes={blinking.eyes} y={blinking.y} />}
        {mood === 'parle' && <TalkingMouth size={size} mouth={mouth} />}
      </View>
    </View>
  );
});

// The startup wink (issue #267), after the maquette of 2026-12-07: a still image for a moment
// (the maquette's « 0–0,5 s démarrage fixe »), the eye closes a moment, the smile widens, a small
// bounce, then the screen fades to the app. About 0.9 s added in total.
/** How long the drawn screen stays still once it replaced the native one, before the wink. */
export const STILL_MS = 300;
const BLINK_IN_MS = 100;
const BLINK_HOLD_MS = 150;
const BLINK_OUT_MS = 100;
/** When the eye is open again: what covers the mascot may start fading from then on. */
export const WINK_ENDS_MS = STILL_MS + BLINK_IN_MS + BLINK_HOLD_MS + BLINK_OUT_MS;
/** How much the mascot grows at the top of the wink, pivoting near its base (50 % 80 %). */
const BOUNCE_SCALE = 1.06;

/**
 * The mascot of the startup screen: the one of the native splash screen, drawn by the app, which
 * winks once as the app takes over (the right eye closes a moment, the smile widens, a small
 * bounce). Still when the system asks for fewer animations: only the fade remains.
 */
export const MurphyWink = memo(function MurphyWink({ size }: { size: number }) {
  const reduceMotion = useReducedMotion();
  const [winking, setWinking] = useState(false);
  const [bounce] = useState(() => new Animated.Value(1));
  useEffect(() => {
    bounce.setValue(1);
    if (reduceMotion) return undefined;
    const eyeTimer = setTimeout(() => {
      setWinking(true);
    }, STILL_MS + BLINK_IN_MS);
    // The bounce: it grows as the eye closes, and settles as it opens again. The JS driver: a
    // single one-shot animation, on one small view, for a fraction of a second (see `useFade`).
    const bounceAnimation = Animated.sequence([
      Animated.delay(STILL_MS),
      Animated.timing(bounce, {
        toValue: BOUNCE_SCALE,
        duration: BLINK_IN_MS + BLINK_HOLD_MS / 2,
        useNativeDriver: false,
      }),
      Animated.timing(bounce, {
        toValue: 1,
        duration: BLINK_HOLD_MS / 2 + BLINK_OUT_MS,
        useNativeDriver: false,
      }),
    ]);
    bounceAnimation.start();
    return () => {
      clearTimeout(eyeTimer);
      bounceAnimation.stop();
    };
  }, [bounce, reduceMotion]);
  // The eye opens again on its own, even if the reduced-motion answer arrives while it is closed:
  // this timer survives the stop of the wink above, which only holds the eye back from closing.
  useEffect(() => {
    if (!winking) return undefined;
    const eyeTimerBack = setTimeout(() => {
      setWinking(false);
    }, BLINK_HOLD_MS + BLINK_OUT_MS);
    return () => {
      clearTimeout(eyeTimerBack);
    };
  }, [winking]);
  return (
    <Animated.View
      testID="murphy-wink"
      style={{ transform: [{ scale: bounce }], transformOrigin: '50% 80%' }}
    >
      <Svg width={size} height={size} viewBox={VIEW_BOX}>
        <G fill={mascotColors.body}>{bubble}</G>
        <Circle cx={38} cy={38} r={7} fill={mascotColors.face} />
        {/* The right eye, closed as an arc while it winks, like the « content » mood otherwise. */}
        {winking ? (
          <Path
            d="M55 39 Q62 44 69 39"
            stroke={mascotColors.face}
            strokeWidth={6}
            strokeLinecap="round"
            fill="none"
          />
        ) : (
          <Circle cx={62} cy={38} r={7} fill={mascotColors.face} />
        )}
        {/* The smile, widened while it winks. */}
        <Path d={winking ? 'M40 49 Q50 63 60 49' : 'M41 50 Q50 60 59 50'} {...STROKE} />
        {cheeks}
      </Svg>
    </Animated.View>
  );
});
