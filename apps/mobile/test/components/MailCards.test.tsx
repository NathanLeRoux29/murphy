import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { Linking, StyleSheet, type TextStyle, type ViewStyle } from 'react-native';

import { MailCards } from '../../src/components/MailCards';
import { colors, MIN_TOUCH } from '../../src/theme';
import { MAIL_NOW, mailShowCard, shownMail, unreadMails } from '../mailFixtures';

function flatStyle(element: { props: Record<string, unknown> }): ViewStyle & TextStyle {
  return StyleSheet.flatten(element.props['style'] as ViewStyle & TextStyle) ?? {};
}

/** The paperclip and the dot are for the eye: the label of the card says them. */
const HIDDEN_TOO = { includeHiddenElements: true };

const openURL = jest.spyOn(Linking, 'openURL');

beforeEach(() => {
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
});

describe('la carte d’un mail (#441)', () => {
  it('la maquette : expéditeur, date, objet, trombone, résumé, « Ouvrir dans Gmail »', async () => {
    await render(<MailCards cards={[mailShowCard()]} now={MAIL_NOW} />);

    const card = screen.getByTestId('mail-card-1');
    expect(within(card).getByText('Menuiserie Exemple')).toBeOnTheScreen();
    expect(within(card).getByText('16 déc.')).toBeOnTheScreen();
    expect(within(card).getByText('Devis cuisine – réf. 2026-118')).toBeOnTheScreen();
    expect(within(card).getByTestId('mail-card-1-attachment', HIDDEN_TOO)).toBeOnTheScreen();
    expect(
      within(card).getByText('Le devis de la cuisine, pose comprise, valable un mois.'),
    ).toBeOnTheScreen();
    expect(within(card).getByText('Ouvrir dans Gmail')).toBeOnTheScreen();
  });

  it('se lit d’un bloc : expéditeur, date, objet, pièce jointe, résumé', async () => {
    await render(<MailCards cards={[mailShowCard()]} now={MAIL_NOW} />);

    const content = screen.getByTestId('mail-card-1-content');
    expect(content.props['accessible']).toBe(true);
    expect(content.props['accessibilityLabel']).toBe(
      'Mail de Menuiserie Exemple, 16 décembre : Devis cuisine – réf. 2026-118, avec une pièce ' +
        'jointe. Le devis de la cuisine, pose comprise, valable un mois.',
    );
  });

  it('sans pièce jointe, pas de trombone', async () => {
    await render(
      <MailCards cards={[mailShowCard([shownMail({ attachment: false })])]} now={MAIL_NOW} />,
    );

    expect(screen.queryByTestId('mail-card-1-attachment', HIDDEN_TOO)).toBeNull();
    expect(screen.getByTestId('mail-card-1-content').props['accessibilityLabel']).not.toMatch(
      /pièce jointe/,
    );
  });

  it('« Ouvrir dans Gmail » ouvre le fil par son lien, l’appli Gmail ou le navigateur', async () => {
    await render(<MailCards cards={[mailShowCard()]} now={MAIL_NOW} />);

    const open = screen.getByRole('link', {
      name: 'Ouvrir dans Gmail : Devis cuisine – réf. 2026-118',
    });
    expect(flatStyle(open).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    await fireEvent.press(open);

    expect(openURL).toHaveBeenCalledWith(shownMail().url);
  });

  it('un lien que rien n’ouvre ne casse rien', async () => {
    openURL.mockRejectedValue(new Error('No activity'));
    await render(<MailCards cards={[mailShowCard()]} now={MAIL_NOW} />);

    await fireEvent.press(screen.getByTestId('mail-card-1-open'));

    expect(openURL).toHaveBeenCalledTimes(1);
  });

  it('sans date lisible, la carte ne montre pas de date', async () => {
    await render(<MailCards cards={[mailShowCard([shownMail({ date: null })])]} now={MAIL_NOW} />);

    expect(screen.getByTestId('mail-card-1-content').props['accessibilityLabel']).toMatch(
      /^Mail de Menuiserie Exemple : Devis/,
    );
  });
});

describe('la liste des mails (#441)', () => {
  it('la maquette : « 4 mails non lus », une ligne par mail, le point violet des non-lus', async () => {
    await render(<MailCards cards={[mailShowCard(unreadMails())]} now={MAIL_NOW} />);

    const list = screen.getByTestId('mail-list-1');
    expect(within(list).getByText('4 mails non lus')).toBeOnTheScreen();
    expect(within(list).getAllByTestId(/^mail-list-1-row-\d$/)).toHaveLength(4);
    const first = screen.getByTestId('mail-list-1-row-1');
    expect(within(first).getByText('Claire')).toBeOnTheScreen();
    expect(within(first).getByText('9 h 42')).toBeOnTheScreen();
    expect(within(first).getByText('Dîner samedi ?')).toBeOnTheScreen();
    expect(within(screen.getByTestId('mail-list-1-row-3')).getByText('hier')).toBeOnTheScreen();
    expect(
      flatStyle(within(list).getByTestId('mail-list-1-unread-1', HIDDEN_TOO)).backgroundColor,
    ).toBe(colors.accent);
    expect(screen.getByTestId('mail-list-1-row-2-attachment', HIDDEN_TOO)).toBeOnTheScreen();
  });

  it('un mail lu n’a pas de point', async () => {
    const [first, second] = unreadMails();
    if (first === undefined || second === undefined) throw new Error('Pas de mails.');
    await render(
      <MailCards cards={[mailShowCard([first, { ...second, unread: false }])]} now={MAIL_NOW} />,
    );

    expect(screen.getByTestId('mail-list-1-unread-1', HIDDEN_TOO)).toBeOnTheScreen();
    expect(screen.queryByTestId('mail-list-1-unread-2', HIDDEN_TOO)).toBeNull();
    expect(screen.getByText('2 mails, dont 1 non lu')).toBeOnTheScreen();
  });

  it('toucher une ligne ouvre ce mail dans Gmail', async () => {
    await render(<MailCards cards={[mailShowCard(unreadMails())]} now={MAIL_NOW} />);

    await fireEvent.press(screen.getByTestId('mail-list-1-row-3'));

    expect(openURL).toHaveBeenCalledWith(unreadMails()[2]?.url);
  });

  it('chaque ligne est un lien qui dit le mail : non lu, expéditeur, date, objet, résumé', async () => {
    await render(<MailCards cards={[mailShowCard(unreadMails())]} now={MAIL_NOW} />);

    const row = screen.getByTestId('mail-list-1-row-2');
    expect(row.props['accessibilityRole']).toBe('link');
    expect(row.props['accessibilityLabel']).toBe(
      'Non lu. Banque Exemple, aujourd’hui à 8 h 05 : Votre relevé de décembre, avec une pièce ' +
        'jointe. Relevé disponible, rien d’inhabituel.',
    );
    expect(row.props['accessibilityHint']).toBe('Ouvre le mail dans Gmail');
    expect(flatStyle(row).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
  });

  it('plusieurs cartes dans une réponse : chacune à sa place', async () => {
    await render(
      <MailCards cards={[mailShowCard(), mailShowCard(unreadMails())]} now={MAIL_NOW} />,
    );

    expect(screen.getByTestId('mail-card-1')).toBeOnTheScreen();
    expect(screen.getByTestId('mail-list-2')).toBeOnTheScreen();
  });

  it('rien sans carte', async () => {
    await render(<MailCards cards={[]} now={MAIL_NOW} />);

    expect(screen.queryByTestId('mail-cards')).toBeNull();
  });
});
