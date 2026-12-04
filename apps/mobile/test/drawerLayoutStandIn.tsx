/// <reference types="node" />
import path from 'node:path';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

/**
 * Jest setup file. The side menu of Expo Router (`expo-router/drawer`) draws its panel with
 * `react-native-drawer-layout`, whose native panel is animated by Reanimated 4 and Gesture
 * Handler: under Jest with pnpm it fails to render (`useSharedValue is not a function`).
 *
 * Only that panel is replaced, by a plain view: the rest is the real menu of Expo Router (its
 * router, `openDrawer`/`closeDrawer`, `useDrawerStatus`, `backBehavior`, the screens declared by
 * the layout). Like the native panel, the stand-in always renders the menu content, and hides it
 * while the menu is closed: queries only find it once open. It applies `drawerStyle` to the panel,
 * as the native one does, and, like it, covers the screen with a button that closes the menu,
 * labelled `overlayAccessibilityLabel`. A hidden button, `drawer-edge-swipe`, stands for the swipe
 * from the edge that opens it, for the screens that have no ☰. The gesture options it does not use (`swipeEdgeWidth`) are
 * left on the panel, for the tests to read. Gestures and animations are checked on the phone and
 * with Maestro.
 */

interface PanelProps {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  renderDrawerContent: () => ReactNode;
  drawerStyle?: StyleProp<ViewStyle>;
  overlayAccessibilityLabel?: string;
  swipeEdgeWidth?: number;
  children: ReactNode;
}

function StandInPanel({
  open,
  onOpen,
  onClose,
  renderDrawerContent,
  drawerStyle,
  overlayAccessibilityLabel,
  swipeEdgeWidth,
  children,
}: PanelProps) {
  return (
    <View style={styles.fill}>
      <View style={styles.fill}>{children}</View>
      {/* The swipe from the left edge, which opens the menu: hidden, for the tests to press. */}
      <Pressable
        testID="drawer-edge-swipe"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onPress={onOpen}
      />
      {open && (
        <Pressable
          testID="drawer-overlay"
          accessibilityRole="button"
          accessibilityLabel={overlayAccessibilityLabel}
          onPress={onClose}
        />
      )}
      <View
        testID="drawer-panel"
        // Not a prop of a view: only kept for the tests to read.
        {...{ swipeEdgeWidth }}
        style={[drawerStyle, !open && styles.hidden]}
      >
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
