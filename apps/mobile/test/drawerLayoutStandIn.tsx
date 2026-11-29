/// <reference types="node" />
import path from 'node:path';
import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

/**
 * Jest setup file. The side menu of Expo Router (`expo-router/drawer`) draws its panel with
 * `react-native-drawer-layout`, whose native panel is animated by Reanimated 4 and Gesture
 * Handler: under Jest with pnpm it fails to render (`useSharedValue is not a function`).
 *
 * Only that panel is replaced, by a plain view: the rest is the real menu of Expo Router (its
 * router, `openDrawer`/`closeDrawer`, `useDrawerStatus`, `backBehavior`, the screens declared by
 * the layout). Like the native panel, the stand-in always renders the menu content, and hides it
 * while the menu is closed: queries only find it once open. It applies `drawerStyle` to the panel,
 * as the native one does. Gestures and animations are checked on the phone and with Maestro.
 */

interface PanelProps {
  open: boolean;
  renderDrawerContent: () => ReactNode;
  drawerStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
}

function StandInPanel({ open, renderDrawerContent, drawerStyle, children }: PanelProps) {
  return (
    <View style={styles.fill}>
      <View style={styles.fill}>{children}</View>
      <View testID="drawer-panel" style={[drawerStyle, !open && styles.hidden]}>
        {renderDrawerContent()}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
});

// `react-native-drawer-layout` is a dependency of Expo Router, not of the app: it is found from
// Expo Router's folder (pnpm keeps each package's dependencies apart). Knip, which sees it named
// here, is told so in `knip.json` (`ignoreDependencies`).
const panelViews = path.join(
  path.dirname(
    require.resolve('react-native-drawer-layout/package.json', {
      paths: [path.dirname(require.resolve('expo-router/package.json'))],
    }),
  ),
  'lib',
  'module',
  'views',
);
const mockPanel = { Drawer: StandInPanel };
jest.doMock(path.join(panelViews, 'Drawer.native.js'), () => mockPanel);
