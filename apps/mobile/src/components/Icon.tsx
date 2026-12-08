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
  testID,
}: IconProps) {
  return (
    <IconComponent
      size={size}
      color={color}
      strokeWidth={strokeWidth}
      {...(testID !== undefined && { testID })}
      {...HIDDEN}
    />
  );
}
