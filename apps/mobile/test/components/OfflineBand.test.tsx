import { render, screen } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';

import { OfflineBand } from '../../src/components/OfflineBand';
import { colors } from '../../src/theme';

describe('bandeau « Hors connexion » (#463)', () => {
  it('dit « Hors connexion », seul', async () => {
    await render(<OfflineBand />);

    const band = screen.getByTestId('offline-band');
    expect(band).toHaveTextContent('Hors connexion');
    expect(band).toHaveProp('accessibilityLabel', 'Hors connexion');
  });

  it('complété selon l’écran', async () => {
    await render(<OfflineBand detail="3 séries en attente" />);

    const band = screen.getByTestId('offline-band');
    expect(band).toHaveTextContent('Hors connexion · 3 séries en attente');
    expect(band).toHaveProp('accessibilityLabel', 'Hors connexion, 3 séries en attente');
  });

  it('est discret : jaune d’attention sur son fond, annoncé poliment', async () => {
    await render(<OfflineBand />);

    const band = screen.getByTestId('offline-band');
    expect(StyleSheet.flatten(band.props['style'] as ViewStyle)).toMatchObject({
      backgroundColor: colors.warningBackground,
    });
    expect(band).toHaveProp('accessibilityLiveRegion', 'polite');
  });
});
