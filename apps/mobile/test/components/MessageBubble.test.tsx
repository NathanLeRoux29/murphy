import { fireEvent, render, screen, within } from '@testing-library/react-native';

import { MessageBubble } from '../../src/components/MessageBubble';
import { colors, MIN_TOUCH, radii } from '../../src/theme';

describe('bulle de l’utilisateur', () => {
  it('est à droite, sur le fond des bulles, avec le texte tel quel', async () => {
    await render(<MessageBubble content="Du **texte** brut" onCopy={jest.fn()} />);

    expect(screen.getByTestId('user-message')).toHaveStyle({
      alignSelf: 'flex-end',
      backgroundColor: colors.userBubble,
      borderRadius: radii.bubble,
    });
    expect(screen.getByText('Du **texte** brut')).toHaveStyle({ color: colors.text });
  });

  it('copie le texte sur un appui long', async () => {
    const onCopy = jest.fn();
    await render(<MessageBubble content="Une question" onCopy={onCopy} />);

    await fireEvent(screen.getByTestId('user-message'), 'longPress');

    expect(onCopy).toHaveBeenCalledWith('Une question');
  });

  it('n’affiche rien de plus pour un message envoyé', async () => {
    await render(<MessageBubble content="Une question" onCopy={jest.fn()} />);

    expect(screen.queryByText(/Non envoyé/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Réessayer/ })).toBeNull();
  });

  it('un message non envoyé affiche « Non envoyé · Réessayer », et le bouton relance l’envoi', async () => {
    const onResend = jest.fn();
    await render(<MessageBubble content="Une question" onCopy={jest.fn()} onResend={onResend} />);

    expect(screen.getByText('Non envoyé ·')).toHaveStyle({ color: colors.textSecondary });
    const button = screen.getByRole('button', { name: 'Réessayer l’envoi' });
    expect(within(button).getByText('Réessayer')).toHaveStyle({ color: colors.accent });
    expect(button).toHaveStyle({ minHeight: MIN_TOUCH });

    await fireEvent.press(button);

    expect(onResend).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Une question')).toBeOnTheScreen();
  });
});
