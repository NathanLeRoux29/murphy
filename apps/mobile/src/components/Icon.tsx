import type { LucideIcon } from 'lucide-react-native';

import { ICON_STROKE } from '../theme';
import { HIDDEN } from './common';

export interface IconProps {
  /** The Lucide icon to draw. */
  icon: LucideIcon;
  /** In px, from `iconSize` of the theme. */
  size: number;
  color: string;
  /** The theme's stroke, unless the icon asks otherwise. */
  strokeWidth?: number;
  /**
   * The stroke is drawn at `strokeWidth` px on screen, instead of scaled with the size: the tiny
   * icons keep the line the drawings they replace had.
   */
  nonScalingStroke?: boolean;
  /** The testID of the drawn `Svg`, for tests. */
  testID?: string;
}

/**
 * One Lucide icon (issue #273), decorative: screen readers skip it, the pressable around it says
 * what it does. Size and color come from the call, the stroke from the theme.
 */
export function Icon({
  icon: IconComponent,
  size,
  color,
  strokeWidth = ICON_STROKE,
  nonScalingStroke = false,
  testID,
}: IconProps) {
  return (
    <IconComponent
      size={size}
      color={color}
      strokeWidth={strokeWidth}
      {...(nonScalingStroke && { nonScalingStroke: true })}
      {...(testID !== undefined && { testID })}
      {...HIDDEN}
    />
  );
}
