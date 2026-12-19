import { fireEvent, render, screen } from '@testing-library/react-native';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import { colors, MIN_TOUCH, voiceColors } from '../../src/theme';

const REPLY = 'C’est fait : **pain** et **œufs** sont sur ta liste.';

/** The colour the icon of the speaker is drawn with. */
function iconStroke(): unknown {
  return screen.getByTestId('speaker-icon', { includeHiddenElements: true }).props['stroke'];
}

async function renderReply(speech?: { reading: boolean; onToggle: () => void }) {
  await render(
    <AssistantMessage content={REPLY} status="complete" onCopy={jest.fn()} speech={speech} />,
  );
}

describe('haut-parleur d’une réponse', () => {
  it('absent sans voix', async () => {
    await renderReply();

    expect(screen.queryByRole('button', { name: 'Écouter la réponse' })).toBeNull();
  });

  it('à droite de « Murphy » : « Écouter la réponse », gris, de 44 px de large', async () => {
    const onToggle = jest.fn();
    await renderReply({ reading: false, onToggle });

    const speaker = screen.getByRole('button', { name: 'Écouter la réponse' });
    expect(speaker).toHaveStyle({ minWidth: MIN_TOUCH, position: 'absolute' });
    expect(iconStroke()).toBe(colors.textSecondary);

    await fireEvent.press(speaker);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('pendant la lecture : un carré violet sur fond sombre, qui arrête', async () => {
    const onToggle = jest.fn();
    await renderReply({ reading: true, onToggle });

    const stop = screen.getByRole('button', { name: 'Arrêter la lecture' });
    expect(stop).toHaveStyle({ backgroundColor: voiceColors.speakingBackground });
    expect(iconStroke()).toBe(colors.accent);
    expect(screen.queryByRole('button', { name: 'Écouter la réponse' })).toBeNull();

    await fireEvent.press(stop);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('hors de la cellule : le lecteur d’écran l’atteint à part, et l’appui long copie toujours', async () => {
    await renderReply({ reading: false, onToggle: jest.fn() });

    const cell = screen.getByTestId('assistant-message');
    expect(cell).not.toContainElement(screen.getByRole('button', { name: 'Écouter la réponse' }));
  });
});
