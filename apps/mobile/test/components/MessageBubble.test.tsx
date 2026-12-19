import type { DocumentFile } from '@murphy/shared';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { PhotoSource } from '../../src/api/photos';
import { MessageBubble } from '../../src/components/MessageBubble';
import { colors, MIN_TOUCH, radii, spacing } from '../../src/theme';

const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

/** What screen readers were told, in order. */
function announced(): string[] {
  return announce.mock.calls.map(([text]) => text);
}

beforeEach(() => {
  announce.mockClear();
});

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

  it('toucher « Réessayer » dit « Nouvel essai » au lecteur d’écran, une seule fois', async () => {
    const onResend = jest.fn();
    await render(<MessageBubble content="Une question" onCopy={jest.fn()} onResend={onResend} />);

    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer l’envoi' }));

    expect(announced()).toEqual(['Nouvel essai']);
    expect(onResend).toHaveBeenCalledTimes(1);
  });
});

describe('bulle de l’utilisateur avec des photos', () => {
  const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
  const HEADERS = { Authorization: 'Bearer code-de-test' };

  function photos(count: number, prefix = 'p'): PhotoSource[] {
    return Array.from({ length: count }, (_, index) => ({
      uri: `http://h:3000/photos/${prefix}${String(index + 1)}`,
      headers: HEADERS,
    }));
  }

  function inSafeArea(bubble: ReactElement) {
    return (
      <SafeAreaProvider
        initialMetrics={{ frame: { x: 0, y: 0, width: 400, height: 800 }, insets: INSETS }}
      >
        {bubble}
      </SafeAreaProvider>
    );
  }

  async function renderBubble(
    props: Partial<Parameters<typeof MessageBubble>[0]> & { photos: readonly PhotoSource[] },
  ) {
    const onCopy = jest.fn();
    await render(inSafeArea(<MessageBubble content="" onCopy={onCopy} {...props} />));
    return onCopy;
  }

  function thumbnail(index: number, count: number) {
    return screen.getByRole('button', {
      name: `Photo ${String(index + 1)} sur ${String(count)}, la voir en grand`,
    });
  }

  it('garde le fond et le rayon des bulles, à 85 % de large, les photos à 4 px du bord', async () => {
    await renderBubble({ photos: photos(2), content: 'Lequel a le moins de sucre ?' });

    // Each side set: `paddingHorizontal` of a text bubble would win over a plain `padding`.
    expect(screen.getByTestId('user-message')).toHaveStyle({
      alignSelf: 'flex-end',
      width: '85%',
      paddingHorizontal: spacing[1],
      paddingVertical: spacing[1],
      backgroundColor: colors.userBubble,
      borderRadius: radii.bubble,
    });
  });

  it('met la grille au-dessus du texte, dans la même bulle', async () => {
    await renderBubble({ photos: photos(3), content: 'Laquelle en fond d’écran ?' });

    const bubble = screen.getByTestId('user-message');
    expect(within(bubble).getByTestId('photo-grid')).toBeOnTheScreen();
    expect(within(bubble).getByText('Laquelle en fond d’écran ?')).toBeOnTheScreen();
    const tree = JSON.stringify(screen.toJSON());
    expect(tree.indexOf('photo-grid')).toBeLessThan(tree.indexOf('Laquelle en fond d’écran ?'));
    expect(within(bubble).getAllByRole('button', { name: /la voir en grand$/ })).toHaveLength(3);
  });

  it('pendant l’envoi des photos, une roue sur chacune', async () => {
    await renderBubble({ photos: photos(2), sending: true });

    expect(within(screen.getByTestId('user-message')).getAllByTestId('photo-busy')).toHaveLength(2);
  });

  it('une photo seule : la bulle ne contient que la grille', async () => {
    await renderBubble({ photos: photos(1) });

    const bubble = screen.getByTestId('user-message');
    expect(within(bubble).getByTestId('photo-grid')).toBeOnTheScreen();
    expect(within(bubble).queryAllByText(/./)).toHaveLength(0);
  });

  it('un appui long sur le texte le copie', async () => {
    const onCopy = await renderBubble({ photos: photos(1), content: 'Combien de calories ?' });

    await fireEvent(screen.getByText('Combien de calories ?'), 'longPress');

    expect(onCopy).toHaveBeenCalledWith('Combien de calories ?');
  });

  it('un appui long sur une photo ne copie rien, ni n’ouvre la photo', async () => {
    const onCopy = await renderBubble({ photos: photos(2), content: 'Lequel ?' });

    await fireEvent(thumbnail(0, 2), 'longPress');

    expect(onCopy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('photo-viewer')).toBeNull();
  });

  it('sans texte, un appui long sur la bulle ne copie rien', async () => {
    const onCopy = await renderBubble({ photos: photos(1) });

    await fireEvent(screen.getByTestId('user-message'), 'longPress');

    expect(onCopy).not.toHaveBeenCalled();
  });

  it('toucher une photo l’ouvre en grand, à sa place ; la croix la ferme', async () => {
    await renderBubble({ photos: photos(3), content: 'Laquelle ?' });

    await fireEvent.press(thumbnail(1, 3));

    expect(screen.getByTestId('photo-viewer')).toBeOnTheScreen();
    expect(screen.getByText('2/3')).toBeOnTheScreen();
    expect(screen.getByTestId('photo-viewer-image-1').props).toMatchObject({
      source: { uri: 'http://h:3000/photos/p2', headers: HEADERS },
    });

    await fireEvent.press(screen.getByRole('button', { name: 'Fermer la photo' }));

    expect(screen.queryByTestId('photo-viewer')).toBeNull();
  });

  it('le retour d’Android ferme la photo en grand', async () => {
    await renderBubble({ photos: photos(1) });
    await fireEvent.press(thumbnail(0, 1));

    await fireEvent(screen.getByTestId('photo-viewer'), 'requestClose');

    expect(screen.queryByTestId('photo-viewer')).toBeNull();
  });

  it('les mêmes photos relues du serveur, dans un nouveau tableau, gardent la photo en grand', async () => {
    await renderBubble({ photos: photos(2) });
    await fireEvent.press(thumbnail(1, 2));

    await screen.rerender(
      inSafeArea(<MessageBubble content="" onCopy={jest.fn()} photos={photos(2)} />),
    );

    expect(screen.getByTestId('photo-viewer')).toBeOnTheScreen();
    expect(screen.getByText('2/2')).toBeOnTheScreen();
  });

  it('le même message, passé des copies du téléphone à celles du serveur, garde la photo en grand', async () => {
    const local = [1, 2].map((n) => ({ uri: `file:///cache/reduite-${String(n)}.jpg` }));
    await renderBubble({ photos: local, messageKey: 'local-user-1' });
    await fireEvent.press(thumbnail(1, 2));

    await screen.rerender(
      inSafeArea(
        <MessageBubble
          content=""
          onCopy={jest.fn()}
          photos={photos(2)}
          messageKey="local-user-1"
        />,
      ),
    );

    expect(screen.getByTestId('photo-viewer')).toBeOnTheScreen();
    expect(screen.getByText('2/2')).toBeOnTheScreen();
  });

  it('une cellule recyclée pour un autre message, aux mêmes adresses, ne garde pas la photo en grand', async () => {
    await renderBubble({ photos: photos(2), messageKey: 'm1' });
    await fireEvent.press(thumbnail(0, 2));

    await screen.rerender(
      inSafeArea(
        <MessageBubble content="" onCopy={jest.fn()} photos={photos(2)} messageKey="m2" />,
      ),
    );

    expect(screen.queryByTestId('photo-viewer')).toBeNull();
  });

  it('une cellule recyclée vers un autre message puis rendue au premier ne rouvre pas la photo', async () => {
    await renderBubble({ photos: photos(2) });
    await fireEvent.press(thumbnail(0, 2));

    await screen.rerender(
      inSafeArea(<MessageBubble content="" onCopy={jest.fn()} photos={photos(2, 'autre')} />),
    );
    await screen.rerender(
      inSafeArea(<MessageBubble content="" onCopy={jest.fn()} photos={photos(2)} />),
    );

    expect(screen.queryByTestId('photo-viewer')).toBeNull();
  });

  it('une vignette en échec revient quand la photo a pu se charger en grand', async () => {
    await renderBubble({ photos: photos(2) });
    await fireEvent(screen.getByTestId('photo-image-0'), 'error');
    expect(screen.queryByTestId('photo-image-0')).toBeNull();

    await fireEvent.press(
      screen.getByRole('button', { name: 'Photo 1 sur 2, indisponible, la voir en grand' }),
    );
    await fireEvent(screen.getByTestId('photo-viewer-image-0'), 'load');
    await fireEvent.press(screen.getByRole('button', { name: 'Fermer la photo' }));

    expect(screen.getByTestId('photo-image-0')).toBeOnTheScreen();
    expect(thumbnail(0, 2)).toBeOnTheScreen();
  });

  it('une cellule recyclée pour un autre message ne garde pas la photo en grand', async () => {
    await renderBubble({ photos: photos(2) });
    await fireEvent.press(thumbnail(0, 2));

    await screen.rerender(
      inSafeArea(<MessageBubble content="" onCopy={jest.fn()} photos={photos(2, 'autre')} />),
    );

    expect(screen.queryByTestId('photo-viewer')).toBeNull();
  });

  it('un message non envoyé garde « Non envoyé · Réessayer » sous la bulle', async () => {
    const onResend = jest.fn();
    await renderBubble({ photos: photos(1), onResend });

    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer l’envoi' }));

    expect(onResend).toHaveBeenCalledTimes(1);
  });

  it('toucher « Réessayer » d’un message avec photo dit « Nouvel essai », une seule fois', async () => {
    const onResend = jest.fn();
    await renderBubble({ photos: photos(1), onResend });

    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer l’envoi' }));

    expect(announced()).toEqual(['Nouvel essai']);
    expect(onResend).toHaveBeenCalledTimes(1);
  });
});

describe('bulle de l’utilisateur avec des documents', () => {
  const PHOTO: PhotoSource = { uri: 'http://h:3000/photos/p1' };

  function doc(index: number, fields: Partial<DocumentFile> = {}): DocumentFile {
    return {
      id: `00000000-0000-4000-8000-00000000000${String(index)}`,
      name: `document-${String(index)}.pdf`,
      kind: 'pdf',
      bytes: 1200,
      pages: 12,
      ...fields,
    };
  }

  it('les photos, puis une carte par document, puis le texte, dans la même bulle', async () => {
    await render(
      <MessageBubble
        content="Résume-moi ce contrat"
        onCopy={jest.fn()}
        photos={[PHOTO]}
        documents={[doc(1), doc(2)]}
      />,
    );

    const bubble = screen.getByTestId('user-message');
    const tree = JSON.stringify(screen.toJSON());
    expect(within(bubble).getByTestId('photo-grid')).toBeOnTheScreen();
    expect(tree.indexOf('photo-grid')).toBeLessThan(tree.indexOf('document-1.pdf'));
    expect(tree.indexOf('document-1.pdf')).toBeLessThan(tree.indexOf('document-2.pdf'));
    expect(tree.indexOf('document-2.pdf')).toBeLessThan(tree.indexOf('Résume-moi ce contrat'));
    // 4 px between the pieces, as in the mockup of the documents.
    expect(bubble).toHaveStyle({ width: '85%', gap: spacing[1] });
  });

  it('un document seul, sans texte : la carte seule, à 85 % de large', async () => {
    await render(<MessageBubble content="" onCopy={jest.fn()} documents={[doc(1)]} />);

    const bubble = screen.getByTestId('user-message');
    expect(bubble).toHaveStyle({ width: '85%', paddingHorizontal: spacing[1] });
    expect(within(bubble).getByText('document-1.pdf')).toBeOnTheScreen();
    expect(screen.queryByTestId('photo-grid')).toBeNull();
  });

  it('toucher une carte l’ouvre avec ce que donne la liste', async () => {
    const onOpenDocument = jest.fn(() => Promise.resolve('opened' as const));
    await render(
      <MessageBubble
        content="Lis"
        onCopy={jest.fn()}
        documents={[doc(1)]}
        onOpenDocument={onOpenDocument}
      />,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'document-1.pdf, PDF, 12 pages' }));

    expect(onOpenDocument).toHaveBeenCalledWith(doc(1));
  });

  it('pendant l’envoi, une roue sur chaque carte', async () => {
    await render(
      <MessageBubble content="" onCopy={jest.fn()} documents={[doc(1), doc(2)]} sending />,
    );

    expect(screen.getAllByTestId('document-busy')).toHaveLength(2);
  });

  it('un appui long sur le texte le copie ; sur une carte, rien', async () => {
    const onCopy = jest.fn();
    await render(<MessageBubble content="Lis" onCopy={onCopy} documents={[doc(1)]} />);

    await fireEvent(screen.getByTestId('document-card-0'), 'longPress');
    expect(onCopy).not.toHaveBeenCalled();

    await fireEvent(screen.getByText('Lis'), 'longPress');
    expect(onCopy).toHaveBeenCalledWith('Lis');
  });

  it('une bulle de photos seules garde son écart d’avant', async () => {
    await render(<MessageBubble content="Lis" onCopy={jest.fn()} photos={[PHOTO]} />);

    expect(screen.getByTestId('user-message')).not.toHaveStyle({ gap: spacing[1] });
  });
});
