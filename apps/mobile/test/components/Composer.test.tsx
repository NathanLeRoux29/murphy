import { MAX_MESSAGE_LENGTH, type DocumentFile } from '@murphy/shared';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { Composer } from '../../src/components/Composer';
import type { LocalPhoto } from '../../src/photos/files';
import { colors, MIN_TOUCH } from '../../src/theme';

interface Options {
  replying?: boolean;
  onSend?: jest.Mock<boolean, [string, readonly LocalPhoto[], readonly DocumentFile[]]>;
  onStop?: jest.Mock;
}

async function renderComposer({
  replying = false,
  onSend = jest.fn<boolean, [string, readonly LocalPhoto[], readonly DocumentFile[]]>(() => true),
  onStop = jest.fn(),
}: Options = {}) {
  await render(<Composer replying={replying} onSend={onSend} onStop={onStop} />);
  return { onSend, onStop };
}

function field() {
  return screen.getByLabelText('Message pour Murphy');
}

async function type(text: string): Promise<void> {
  await fireEvent.changeText(field(), text);
}

function sendButton() {
  return screen.getByRole('button', { name: 'Envoyer' });
}

describe('barre de saisie', () => {
  it('propose un champ sur plusieurs lignes, limité en hauteur, avec « Écris à Murphy… »', async () => {
    await renderComposer();

    expect(field().props).toMatchObject({ multiline: true, placeholder: 'Écris à Murphy…' });
    expect(field()).toHaveStyle({ maxHeight: expect.any(Number) as number });
  });

  it('a un bouton d’envoi blanc d’au moins 44 px', async () => {
    await renderComposer();
    await type('Bonjour');

    expect(sendButton()).toHaveStyle({
      backgroundColor: colors.primaryButton,
      minWidth: MIN_TOUCH,
      minHeight: MIN_TOUCH,
    });
  });

  it.each([
    ['vide', ''],
    ['fait d’espaces', '  \n '],
    ['trop long', 'a'.repeat(MAX_MESSAGE_LENGTH + 1)],
    ['trop long en emojis', '😀'.repeat(MAX_MESSAGE_LENGTH + 1)],
  ])('désactive l’envoi quand le texte est %s', async (_case, text) => {
    const { onSend } = await renderComposer();
    await type(text);

    expect(sendButton()).toBeDisabled();
    await fireEvent.press(sendButton());
    expect(onSend).not.toHaveBeenCalled();
  });

  it('active l’envoi pour un message de la longueur maximale, espaces autour compris', async () => {
    await renderComposer();
    await type(` ${'😀'.repeat(MAX_MESSAGE_LENGTH)} `);

    expect(sendButton()).toBeEnabled();
  });

  it('envoie le texte puis vide le champ', async () => {
    const { onSend } = await renderComposer();
    await type('Bonjour Murphy');

    await fireEvent.press(sendButton());

    expect(onSend).toHaveBeenCalledWith('Bonjour Murphy', [], []);
    expect(field()).toHaveDisplayValue('');
  });

  it('garde le texte quand l’envoi est refusé', async () => {
    const { onSend } = await renderComposer({
      onSend: jest.fn<boolean, [string, readonly LocalPhoto[], readonly DocumentFile[]]>(
        () => false,
      ),
    });
    await type('Bonjour Murphy');

    await fireEvent.press(sendButton());

    expect(onSend).toHaveBeenCalled();
    expect(field()).toHaveDisplayValue('Bonjour Murphy');
  });

  it('signale chaque changement du texte, quand on le lui demande', async () => {
    const onTextChange = jest.fn();
    await render(
      <Composer
        replying={false}
        onSend={() => true}
        onStop={jest.fn()}
        onTextChange={onTextChange}
      />,
    );

    await type('Bon');

    expect(onTextChange).toHaveBeenCalledWith('Bon');
    expect(field()).toHaveDisplayValue('Bon');
  });

  it('pendant la réponse, le bouton devient stop et arrête la réponse', async () => {
    const { onSend, onStop } = await renderComposer({ replying: true });
    await type('La suite');

    expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Arrêter la réponse' }));

    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
    // On peut préparer le message suivant pendant que Murphy répond.
    expect(field()).toHaveDisplayValue('La suite');
  });
});
