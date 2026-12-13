import { render, screen } from '@testing-library/react-native';
import { SvgXml } from 'react-native-svg';

import { cropViewBox, prepareDrawing } from '../../src/format/exerciseDrawing';
import { colors } from '../../src/theme';
import { drawing } from '../exerciseFixtures';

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
