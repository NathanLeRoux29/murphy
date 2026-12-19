import { render, screen } from '@testing-library/react-native';
import { SvgXml } from 'react-native-svg';

import { ExercisePhotos } from '../../src/components/ExerciseDrawings';
import { cropViewBox, prepareDrawing } from '../../src/format/exerciseDrawing';
import { useSettingsStore } from '../../src/settings/store';
import { colors } from '../../src/theme';
import { drawing, EXERCISE_ID } from '../exerciseFixtures';

describe('dessin préparé, lu par react-native-svg', () => {
  it('se lit sans erreur, recadré', async () => {
    const onError = jest.fn();
    const prepared = prepareDrawing(drawing(100), colors.text);
    const viewBox = cropViewBox(prepared.bounds === undefined ? [] : [prepared.bounds]);
    await render(
      <SvgXml
        testID="dessin"
        xml={prepared.xml}
        width="100%"
        height="100%"
        onError={onError}
        {...(viewBox !== undefined && { viewBox })}
      />,
    );

    expect(onError).not.toHaveBeenCalled();
    expect(screen.getByTestId('dessin')).toBeOnTheScreen();
  });
});

describe('photos d’un étirement sans réglages', () => {
  afterEach(() => {
    useSettingsStore.setState({ settings: undefined });
  });

  it('les dit indisponibles, sans « Réessayer » qui ne pourrait jamais réussir', async () => {
    useSettingsStore.setState({ settings: null });
    await render(<ExercisePhotos exerciseId={EXERCISE_ID} />);

    expect(screen.getByText('Photos indisponibles.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });
});
