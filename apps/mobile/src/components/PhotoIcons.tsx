import Svg, { Circle, Path } from 'react-native-svg';

/** The icons of the photos (mockup of step 7), drawn on a 24 × 24 grid, for the eye only. */
interface IconProps {
  size: number;
  color: string;
}

const hidden = {
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants',
} as const;

/** « + », to add a photo. */
export function PlusIcon({ size, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" {...hidden}>
      <Path d="M12 5v14M5 12h14" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
    </Svg>
  );
}

/** The camera. */
export function CameraIcon({ size, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" {...hidden}>
      <Path
        d="M3.5 8h3.5l2-3h6l2 3h3.5v11.5h-17z"
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinejoin="round"
      />
      <Circle cx={12} cy={13.3} r={3.5} fill="none" stroke={color} strokeWidth={2} />
    </Svg>
  );
}

/** The gallery: a picture with a mountain and a sun. */
export function GalleryIcon({ size, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" {...hidden}>
      <Path
        d="M5.5 4.5h13a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2z"
        fill="none"
        stroke={color}
        strokeWidth={2}
      />
      <Circle cx={9} cy={9.5} r={1.6} fill={color} />
      <Path
        d="M4 17.5l5-5 4 4 2.5-2.5 4.5 4.5"
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** « × », to remove a photo. */
export function CloseIcon({ size, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" {...hidden}>
      <Path d="M6 6l12 12M18 6L6 18" stroke={color} strokeWidth={2.6} strokeLinecap="round" />
    </Svg>
  );
}
