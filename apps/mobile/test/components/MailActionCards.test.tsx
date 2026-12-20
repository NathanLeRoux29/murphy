import type { Action } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import {
  AccessibilityInfo,
  Linking,
  StyleSheet,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActionCards } from '../../src/components/ActionCards';
import type { ActionCardHandlers, ActionOutcome } from '../../src/state/actionCard';
import { colors, MIN_TOUCH } from '../../src/theme';
import { ACTION_ID } from '../fakeServer';
import {
  draftCard,
  listedMails,
  MAIL_NOW,
  mailAction,
  organizeCard,
  sendCard,
} from '../mailFixtures';

function fakeHandlers(outcome: ActionOutcome = { ok: true }) {
  return {
    confirm: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
    cancel: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
    edit: jest.fn<Promise<ActionOutcome>, Parameters<ActionCardHandlers['edit']>>(() =>
      Promise.resolve(outcome),
    ),
    review: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
  };
}

/** A phone with a status bar and a gesture bar: the panels need their sizes. */
function Phone({ children }: { children: ReactNode }) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 320, height: 640 },
        insets: { top: 24, bottom: 16, left: 0, right: 0 },
      }}
    >
      {children}
    </SafeAreaProvider>
  );
}

async function renderCards(
  actions: readonly Action[],
  handlers: ReturnType<typeof fakeHandlers> = fakeHandlers(),
) {
  const view = await render(<ActionCards actions={actions} handlers={handlers} />, {
    wrapper: Phone,
  });
  return {
    handlers,
    update: (next: readonly Action[], sending: Record<string, 'confirm'> = {}) =>
      view.rerender(<ActionCards actions={next} handlers={handlers} sending={sending} />),
  };
}

function flatStyle(element: { props: Record<string, unknown> }): ViewStyle & TextStyle {
  return StyleSheet.flatten(element.props['style'] as ViewStyle & TextStyle) ?? {};
}

function button(name: string | RegExp) {
  return screen.getByRole('button', { name });
}

/** The names of the buttons of the card, in order. */
function buttonNames(): string[] {
  return within(screen.getByTestId('action-card'))
    .getAllByRole('button')
    .map((element) => element.props['accessibilityLabel'] as string);
}

/** The title of a tidying is said by the heading of the card: hidden from screen readers. */
const HIDDEN_TOO = { includeHiddenElements: true };

const announcePolitely = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');
const openURL = jest.spyOn(Linking, 'openURL');

const DRAFTS = 'https://mail.google.com/mail/?authuser=moi%40example.com#drafts';
const THREAD = 'https://mail.google.com/mail/?authuser=moi%40example.com#all/18c0devis';

beforeEach(() => {
  // The dates of the mails are read against « now »: the maquette's.
  jest.useFakeTimers({ now: MAIL_NOW });
  announcePolitely.mockClear();
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('carte d’un brouillon (#441)', () => {
  it('la maquette : le fil, À avec nom et adresse, l’objet, le texte, le rappel', async () => {
    await renderCards([mailAction(draftCard())]);

    const card = screen.getByTestId('action-card');
    expect(
      screen.getByRole('header', {
        name: 'Nouveau brouillon dans Gmail : à Claire, objet Re : Dîner samedi ?',
      }),
    ).toBeOnTheScreen();
    expect(within(card).getByText('Nouveau brouillon dans Gmail')).toBeOnTheScreen();
    expect(within(card).getByText('Réponse dans le fil « Dîner samedi ? »')).toBeOnTheScreen();
    expect(within(card).getByText('Claire')).toBeOnTheScreen();
    expect(within(card).getByText('claire@example.com')).toBeOnTheScreen();
    expect(within(card).getByText('Re : Dîner samedi ?')).toBeOnTheScreen();
    expect(screen.getByTestId('action-card-mail-text')).toHaveTextContent(/^Coucou Claire,/);
    expect(
      within(card).getByText('Rien n’est envoyé : le brouillon attend dans Gmail.'),
    ).toBeOnTheScreen();
  });

  it('chaque ligne se lit d’un bloc : « À : Claire, claire@example.com »', async () => {
    await renderCards([mailAction(draftCard())]);

    const to = screen.getByTestId('action-card-mail-to');
    expect(to.props['accessible']).toBe(true);
    expect(to.props['accessibilityLabel']).toBe('À : Claire, claire@example.com');
    expect(screen.getByTestId('action-card-mail-subject').props['accessibilityLabel']).toBe(
      'Objet : Re : Dîner samedi ?',
    );
    expect(screen.queryByTestId('action-card-mail-cc')).toBeNull();
  });

  it('le texte sur 3 lignes, que « Lire tout » déplie', async () => {
    await renderCards([mailAction(draftCard())]);

    const text = () => screen.getByTestId('action-card-mail-text');
    expect(text().props['numberOfLines']).toBe(3);
    await fireEvent.press(button('Lire tout'));
    expect(text().props['numberOfLines']).toBeUndefined();
    await fireEvent.press(button('Réduire'));
    expect(text().props['numberOfLines']).toBe(3);
  });

  it('« Enregistrer » et « Annuler », sans « Modifier »', async () => {
    const { handlers } = await renderCards([mailAction(draftCard())]);

    expect(buttonNames()).toEqual(['Lire tout', 'Enregistrer', 'Annuler']);
    await fireEvent.press(button('Enregistrer'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });

  it('un nouveau brouillon, sans fil : pas de ligne du fil', async () => {
    const card = draftCard();
    if (card.kind !== 'draft') throw new Error('Pas un brouillon.');
    delete card.thread;
    await renderCards([mailAction(card)]);

    expect(screen.queryByText(/fil/)).toBeNull();
  });

  it('enregistré : la carte reste entière, « Brouillon enregistré dans Gmail », « Ouvrir dans Gmail »', async () => {
    const result = { label: 'Brouillon enregistré dans Gmail', url: DRAFTS };
    const { update } = await renderCards([mailAction(draftCard())]);

    await update([mailAction(draftCard(), { state: 'done', result })]);

    expect(screen.queryByTestId('action-line')).toBeNull();
    const card = screen.getByTestId('action-card');
    expect(
      screen.getByRole('header', {
        name: 'Brouillon enregistré dans Gmail : à Claire, objet Re : Dîner samedi ?',
      }),
    ).toBeOnTheScreen();
    expect(within(card).getByText('Re : Dîner samedi ?')).toBeOnTheScreen();
    expect(screen.getByTestId('action-card-mail-text').props['numberOfLines']).toBe(2);
    expect(within(card).queryByText(/Rien n’est envoyé/)).toBeNull();
    expect(within(card).queryByText('Réponse dans le fil « Dîner samedi ? »')).toBeNull();
    expect(within(card).queryAllByRole('button')).toEqual([]);
    expect(announcePolitely).toHaveBeenCalledWith('Brouillon enregistré dans Gmail', {
      queue: true,
    });
    const open = within(card).getByRole('link', { name: 'Ouvrir dans Gmail' });
    expect(open.props['testID']).toBe('action-card-open');
    expect(flatStyle(open).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    await fireEvent.press(open);
    expect(openURL).toHaveBeenCalledWith(DRAFTS);
  });

  it('n’ouvre qu’un lien de Gmail : un autre lien https ne montre pas « Ouvrir dans Gmail »', async () => {
    const result = {
      label: 'Brouillon enregistré dans Gmail',
      url: 'https://example.org/brouillon',
    };
    await renderCards([mailAction(draftCard(), { state: 'done', result })]);

    expect(screen.getByTestId('action-card')).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card-open')).toBeNull();
  });

  it('annulé : la ligne « Annulé · Re : Dîner samedi ? »', async () => {
    await renderCards([mailAction(draftCard(), { state: 'cancelled' })]);

    const line = screen.getByTestId('action-line');
    expect(line).toHaveTextContent('Annulé· Re : Dîner samedi ?');
    expect(line.props['accessibilityLabel']).toBe('Annulé : Re : Dîner samedi ?. Ouvrir le détail');
  });
});

describe('carte d’un envoi (#441)', () => {
  it('la maquette : « Envoyer un mail », À et Cc avec nom et adresse, objet, texte entier', async () => {
    await renderCards([mailAction(sendCard())]);

    const card = screen.getByTestId('action-card');
    expect(
      screen.getByRole('header', {
        name: 'Envoyer un mail : à Syndic Exemple, objet Assemblée générale du 12 janvier',
      }),
    ).toBeOnTheScreen();
    expect(screen.getByTestId('action-card-mail-to').props['accessibilityLabel']).toBe(
      'À : Syndic Exemple, contact@syndic.example.com',
    );
    expect(screen.getByTestId('action-card-mail-cc').props['accessibilityLabel']).toBe(
      'Cc : Claire, claire@example.com',
    );
    const text = screen.getByTestId('action-card-mail-text');
    expect(text.props['numberOfLines']).toBeUndefined();
    expect(text).toHaveTextContent(/Bien cordialement,/);
    expect(within(card).queryByRole('button', { name: 'Lire tout' })).toBeNull();
    expect(
      within(card).getByText('Le mail part tout de suite et ne pourra pas être rappelé.'),
    ).toBeOnTheScreen();
    expect(buttonNames()).toEqual(['Envoyer', 'Annuler']);
  });

  it('le texte défile dans son cadre, de hauteur bornée', async () => {
    await renderCards([mailAction(sendCard({ body: 'Ligne.\n'.repeat(400).trim() }))]);

    const frame = screen.getByTestId('action-card-mail-scroll');
    expect(frame.props['nestedScrollEnabled']).toBe(true);
    expect(flatStyle(frame).maxHeight).toBe(196);
  });

  it('une personne sans nom : son adresse seule', async () => {
    await renderCards([
      mailAction(sendCard({ to: [{ address: 'contact@syndic.example.com' }], cc: [] })),
    ]);

    expect(screen.getByTestId('action-card-mail-to').props['accessibilityLabel']).toBe(
      'À : contact@syndic.example.com',
    );
    expect(screen.getByRole('header').props['accessibilityLabel']).toBe(
      'Envoyer un mail : à contact@syndic.example.com, objet Assemblée générale du 12 janvier',
    );
  });

  it('une réponse : « Répondre à un mail », « Dans le fil « … » · 2 mails »', async () => {
    await renderCards([
      mailAction(
        sendCard({
          to: [{ name: 'Menuiserie Exemple', address: 'devis@menuiserie.example.com' }],
          cc: [],
          subject: 'Re : Devis cuisine – réf. 2026-118',
          thread: { subject: 'Devis cuisine', count: 2 },
        }),
      ),
    ]);

    const card = screen.getByTestId('action-card');
    expect(within(card).getByText('Répondre à un mail')).toBeOnTheScreen();
    expect(within(card).getByText('Dans le fil « Devis cuisine » · 2 mails')).toBeOnTheScreen();
  });

  it('pendant l’envoi : « Envoi par Gmail… », boutons désactivés, sans le rappel', async () => {
    const { update } = await renderCards([mailAction(sendCard())]);

    await update([mailAction(sendCard())], { [ACTION_ID]: 'confirm' });

    expect(screen.getByTestId('action-card-status')).toHaveTextContent('Envoi par Gmail…');
    expect(button('Envoyer')).toBeDisabled();
    expect(screen.queryByText(/ne pourra pas être rappelé/)).toBeNull();
  });

  it('envoyé : la carte se replie en « Envoyé · objet », qui rouvre le détail', async () => {
    const result = { label: 'Envoyé', url: THREAD };
    const { update } = await renderCards([mailAction(sendCard())]);

    await update([mailAction(sendCard(), { state: 'done', result })]);

    expect(screen.queryByTestId('action-card')).toBeNull();
    const line = screen.getByTestId('action-line');
    expect(line).toHaveTextContent('Envoyé· Assemblée générale du 12 janvier');
    expect(line.props['accessibilityLabel']).toBe(
      'Envoyé : Assemblée générale du 12 janvier. Ouvrir le détail',
    );
    expect(announcePolitely).toHaveBeenCalledWith('Envoyé', { queue: true });

    await fireEvent.press(line);
    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByTestId('action-detail-mail-to').props['accessibilityLabel']).toBe(
      'À : Syndic Exemple, contact@syndic.example.com',
    );
    expect(within(panel).getByTestId('action-detail-mail-text')).toHaveTextContent(
      /Bien cordialement,/,
    );
    expect(within(panel).getByTestId('action-detail-done')).toHaveTextContent('Envoyé');
    await fireEvent.press(within(panel).getByRole('link', { name: 'Ouvrir dans Gmail' }));
    expect(openURL).toHaveBeenCalledWith(THREAD);
  });

  it('le détail d’un envoi n’ouvre qu’un lien de Gmail', async () => {
    const result = { label: 'Envoyé', url: 'https://example.org/fil' };
    await renderCards([mailAction(sendCard(), { state: 'done', result })]);

    await fireEvent.press(screen.getByTestId('action-line'));

    expect(screen.getByTestId('action-detail-sheet')).toBeOnTheScreen();
    expect(screen.queryByTestId('action-detail-link')).toBeNull();
  });

  it('Gmail injoignable : le texte de la maquette, « Réessayer » et « Annuler »', async () => {
    const { handlers } = await renderCards([
      mailAction(sendCard(), { state: 'failed', failure: 'outage' }),
    ]);

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(
      'Gmail ne répond pas. Ta proposition est gardée.',
    );
    expect(
      flatStyle(within(screen.getByTestId('action-card-status')).getByText(/Gmail/)).color,
    ).toBe(colors.danger);
    expect(buttonNames()).toEqual(['Réessayer', 'Annuler']);
    await fireEvent.press(button('Réessayer'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });

  it.each([
    [
      'sending_limit',
      'Gmail a refusé l’envoi : la limite d’envoi du jour est atteinte. Rien n’est parti.',
    ],
    ['address', 'Gmail a refusé l’envoi : adresse refusée. Rien n’est parti.'],
    ['other', 'Gmail a refusé l’envoi. Rien n’est parti.'],
    [undefined, 'Gmail a refusé l’envoi. Rien n’est parti.'],
  ] as const)('refusé (%s) : le texte, et seulement « Annuler »', async (refusal, text) => {
    const { update } = await renderCards([mailAction(sendCard())]);

    await update([
      mailAction(sendCard(), {
        state: 'failed',
        failure: 'refused',
        ...(refusal === undefined ? {} : { refusal }),
      }),
    ]);

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(text);
    expect(buttonNames()).toEqual(['Annuler']);
    expect(screen.queryByTestId('action-card-confirm')).toBeNull();
    expect(announcePolitely).toHaveBeenCalledTimes(1);
  });

  it('accès expiré : la phrase de l’accès, et « Réessayer » après la reconnexion', async () => {
    await renderCards([mailAction(sendCard(), { state: 'failed', failure: 'disconnected' })]);

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(
      'Murphy n’a plus accès à Gmail : refais la connexion Google depuis le PC, avec le guide ' +
        'd’installation, puis réessaie.',
    );
    expect(buttonNames()).toEqual(['Réessayer', 'Annuler']);
  });

  it('le compte a changé : « Revoir » refait la carte', async () => {
    const { handlers } = await renderCards([
      mailAction(sendCard(), { state: 'failed', failure: 'changed' }),
    ]);

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(
      'Le compte Google a changé depuis la proposition.',
    );
    expect(buttonNames()).toEqual(['Revoir', 'Annuler']);
    await fireEvent.press(button('Revoir'));
    expect(handlers.review).toHaveBeenCalledWith(ACTION_ID);
  });

  it('revue : la carte refaite le dit, et garde le rappel de l’envoi', async () => {
    const { update } = await renderCards([
      mailAction(sendCard(), { state: 'failed', failure: 'changed' }),
    ]);

    await fireEvent.press(button('Revoir'));
    await update([mailAction(sendCard())]);

    expect(
      screen.getByText(
        'Refaite pour le compte Google connecté. Le mail part tout de suite et ne pourra pas ' +
          'être rappelé.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/Google Agenda/)).toBeNull();
  });

  it('le mail auquel on répond a disparu : le dire, et seulement « Annuler »', async () => {
    await renderCards([mailAction(sendCard(), { state: 'failed', failure: 'gone' })]);

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(
      'Le mail auquel tu réponds n’est plus dans Gmail. Rien n’est parti.',
    );
    expect(buttonNames()).toEqual(['Annuler']);
  });
});

describe('carte de rangement (#441)', () => {
  it('archiver : « Ranger dans Gmail », le titre, les mails, le rappel, « Archiver »', async () => {
    const { handlers } = await renderCards([mailAction(organizeCard())]);

    const card = screen.getByTestId('action-card');
    expect(
      screen.getByRole('header', { name: 'Ranger dans Gmail : Archiver 3 mails' }),
    ).toBeOnTheScreen();
    // Dit par l’en-tête, pas une seconde fois.
    expect(within(card).queryByText('Archiver 3 mails')).toBeNull();
    expect(within(card).getByText('Archiver 3 mails', HIDDEN_TOO)).toBeOnTheScreen();
    const rows = within(card).getAllByTestId(/^action-card-mail-row-\d+$/);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Rando Exemple18 déc.Les sorties de janvier');
    expect(rows[0]?.props['accessibilityLabel']).toBe(
      'Rando Exemple, 18 décembre : Les sorties de janvier',
    );
    expect(
      within(card).getByText(
        'Ils quittent la boîte de réception ; tu les retrouves dans « Tous les messages ».',
      ),
    ).toBeOnTheScreen();
    expect(buttonNames()).toEqual(['Archiver', 'Annuler']);
    await fireEvent.press(button('Archiver'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });

  it('un seul mail archivé : au singulier', async () => {
    await renderCards([mailAction(organizeCard({ mails: listedMails(1) }))]);

    expect(
      screen.getByText(
        'Il quitte la boîte de réception ; tu le retrouves dans « Tous les messages ».',
      ),
    ).toBeOnTheScreen();
  });

  it('la corbeille : le liseré et le bouton rouges, et les 30 jours de Gmail', async () => {
    await renderCards([mailAction(organizeCard({ action: 'trash', mails: listedMails(2) }))]);

    const card = screen.getByTestId('action-card');
    expect(flatStyle(card).borderColor).toBe(colors.dangerBorder);
    expect(within(card).getByText('Mettre 2 mails à la corbeille', HIDDEN_TOO)).toBeOnTheScreen();
    expect(
      within(card).getByText(
        'Gmail les efface pour de bon au bout de 30 jours ; d’ici là, ils restent dans la corbeille.',
      ),
    ).toBeOnTheScreen();
    const confirm = button('Mettre à la corbeille');
    expect(flatStyle(confirm).backgroundColor).toBe(colors.dangerBackground);
  });

  it.each([
    [
      { action: 'label', label: { name: 'Maison', create: false }, mails: listedMails(2) },
      'Ajouter le libellé « Maison » à 2 mails',
      'Ajouter le libellé',
    ],
    [
      { action: 'label', label: { name: 'Maison', create: true }, mails: listedMails(2) },
      'Créer le libellé « Maison » et l’ajouter à 2 mails',
      'Ajouter le libellé',
    ],
    [{ action: 'read', mails: listedMails(4) }, 'Marquer 4 mails comme lus', 'Marquer comme lus'],
    [{ action: 'read', mails: listedMails(1) }, 'Marquer 1 mail comme lu', 'Marquer comme lu'],
  ] as const)('%#. « %s »', async (more, title, confirm) => {
    await renderCards([mailAction(organizeCard(more))]);

    expect(
      within(screen.getByTestId('action-card')).getByText(title, HIDDEN_TOO),
    ).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: `Ranger dans Gmail : ${title}` })).toBeOnTheScreen();
    expect(buttonNames()).toEqual([confirm, 'Annuler']);
  });

  it('au-delà de 5 mails : « et 4 autres », que « Lire tout » déplie', async () => {
    await renderCards([mailAction(organizeCard({ mails: listedMails(9) }))]);

    const rows = () => screen.getAllByTestId(/^action-card-mail-row-\d+$/);
    expect(rows()).toHaveLength(5);
    expect(screen.getByText('et 4 autres')).toBeOnTheScreen();
    await fireEvent.press(button('Lire tout'));
    expect(rows()).toHaveLength(9);
    expect(screen.queryByText('et 4 autres')).toBeNull();
    await fireEvent.press(button('Réduire'));
    expect(rows()).toHaveLength(5);
  });

  it('6 mails : « et 1 autre »', async () => {
    await renderCards([mailAction(organizeCard({ mails: listedMails(6) }))]);

    expect(screen.getByText('et 1 autre')).toBeOnTheScreen();
  });

  it('un mail sans date : sa ligne sans date', async () => {
    await renderCards([
      mailAction(organizeCard({ mails: [{ from: 'Boutique Exemple', subject: 'Promo' }] })),
    ]);

    expect(screen.getByTestId('action-card-mail-row-1').props['accessibilityLabel']).toBe(
      'Boutique Exemple : Promo',
    );
  });

  it('fait : la ligne « Archivés · 3 mails », et son détail', async () => {
    const { update } = await renderCards([mailAction(organizeCard())]);

    await update([
      mailAction(organizeCard(), { state: 'done', result: { label: 'Archivés · 3 mails' } }),
    ]);

    const line = screen.getByTestId('action-line');
    expect(line).toHaveTextContent('Archivés· 3 mails');
    expect(announcePolitely).toHaveBeenCalledWith('Archivés · 3 mails', { queue: true });
    await fireEvent.press(line);
    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getAllByTestId(/^action-detail-mail-row-\d+$/)).toHaveLength(3);
    expect(within(panel).getByTestId('action-detail-done')).toHaveTextContent('Archivés · 3 mails');
    expect(within(panel).queryByTestId('action-detail-link')).toBeNull();
  });

  it('annulé : « Annulé · Archiver 3 mails »', async () => {
    await renderCards([mailAction(organizeCard(), { state: 'cancelled' })]);

    expect(screen.getByTestId('action-line')).toHaveTextContent('Annulé· Archiver 3 mails');
  });

  it('en échec après une partie : la carte le dit, et « Réessayer » finit le travail', async () => {
    await renderCards([
      mailAction(organizeCard({ action: 'trash', mails: listedMails(2) }), {
        state: 'failed',
        failure: 'outage',
        halfDone: true,
      }),
    ]);

    const card = screen.getByTestId('action-card');
    expect(
      within(card).getByText('Une partie est déjà faite dans Gmail : réessaie pour finir.'),
    ).toBeOnTheScreen();
    expect(within(card).queryByText(/30 jours/)).toBeNull();
    expect(buttonNames()).toEqual(['Réessayer', 'Annuler']);
  });

  it('un mail disparu : le dire, et seulement « Annuler »', async () => {
    await renderCards([mailAction(organizeCard(), { state: 'failed', failure: 'gone' })]);

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(
      'Un de ces mails n’est plus dans Gmail.',
    );
    expect(buttonNames()).toEqual(['Annuler']);
  });
});

describe('carrousel des cartes de Gmail (#441)', () => {
  it('plusieurs cartes d’un coup : le carrousel d’aujourd’hui, sans « Tout créer »', async () => {
    await renderCards([
      mailAction(organizeCard()),
      mailAction(organizeCard({ action: 'trash', mails: listedMails(2) }), {
        id: '9c8b7a6d-5e4f-4a3b-8c2d-1e0f00000002',
      }),
    ]);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId('action-carousel')).toBeOnTheScreen();
    expect(screen.queryByTestId('action-cards-all')).toBeNull();
  });
});
