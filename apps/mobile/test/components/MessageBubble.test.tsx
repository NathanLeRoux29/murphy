import { fireEvent, render, screen } from '@testing-library/react-native';

import { MessageBubble } from '../../src/components/MessageBubble';
import { colors, radii } from '../../src/theme';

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
});
