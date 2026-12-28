import type { Action, CalendarCard } from '@murphy/shared';

import {
  calendarCard,
  calendarStruck,
  doneText,
  calendarEdit,
  calendarForm,
  endDateAfterMove,
  frenchDateLong,
  frenchDateShort,
  frenchTime,
  MAX_EVENT_TITLE_LENGTH,
  overlapsLine,
  repeatAfterMove,
  repeatEdit,
  repeatForm,
  slotLong,
  slotShort,
  uncheckedLine,
  type CalendarForm,
  type RepeatForm,
} from '../../src/format/calendarCard';
import { actionContent } from '../../src/format/actionCard';
import {
  CALENDAR_REF,
  calendarAction,
  calendarDeleteAction,
  calendarRepeatAction,
  calendarUpdateAction,
  createdEvent,
  OTHER_CALENDAR_REF,
  recurringDeleteAction,
} from '../fakeServer';

/** The card of the agenda the action carries, failing the test when it holds none. */
function cardOf(action: Action): CalendarCard {
  const card = action.proposal.calendar;
  if (card === undefined) throw new Error('Aucune carte d’agenda.');
  return card;
}

describe('heures et dates en français', () => {
  it('dit les heures comme la maquette, sans zéro inutile', () => {
    expect(frenchTime('2026-12-08T14:30')).toBe('14 h 30');
    expect(frenchTime('2026-12-08T09:00')).toBe('9 h');
    expect(frenchTime('2026-12-08T00:30')).toBe('0 h 30');
  });

  it('dit les dates courtes pour l’œil, longues pour les lecteurs d’écran', () => {
    expect(frenchDateShort('2026-12-08')).toBe('mar. 8 déc.');
    expect(frenchDateLong('2026-12-08')).toBe('mardi 8 décembre');
    expect(frenchDateShort('2027-01-01')).toBe('ven. 1 janv.');
    expect(frenchDateLong('2026-02-14')).toBe('samedi 14 février');
  });

  it('dit le créneau d’un événement horaire, puis d’une journée entière', () => {
    expect(slotShort({ start: '2026-12-08T14:30', end: '2026-12-08T15:30', allDay: false })).toBe(
      'mar. 8 déc. · 14 h 30–15 h 30',
    );
    expect(slotShort({ start: '2026-12-08', end: '2026-12-08', allDay: true })).toBe(
      'mar. 8 déc. · toute la journée',
    );
    expect(slotShort({ start: '2026-12-08', end: '2026-12-10', allDay: true })).toBe(
      'du mar. 8 déc. au jeu. 10 déc. · toute la journée',
    );
    expect(slotLong({ start: '2026-12-08T14:30', end: '2026-12-08T15:30', allDay: false })).toBe(
      'mardi 8 décembre, de 14 h 30 à 15 h 30',
    );
    expect(slotLong({ start: '2026-12-08', end: '2026-12-08', allDay: true })).toBe(
      'mardi 8 décembre, toute la journée',
    );
  });

  it('un événement horaire sur plusieurs jours porte ses deux jours, à l’œil et à voix haute', () => {
    expect(slotShort({ start: '2026-12-11T18:00', end: '2026-12-13T20:00', allDay: false })).toBe(
      'du ven. 11 déc. 18 h au dim. 13 déc. 20 h',
    );
    expect(slotLong({ start: '2026-12-11T18:00', end: '2026-12-13T20:00', allDay: false })).toBe(
      'du vendredi 11 décembre 18 h au dimanche 13 décembre 20 h',
    );
  });

  it('un événement qui finit à minuit pile le lendemain reste sur un seul jour', () => {
    expect(slotShort({ start: '2026-12-11T23:00', end: '2026-12-12T00:00', allDay: false })).toBe(
      'ven. 11 déc. · 23 h–0 h',
    );
    expect(slotLong({ start: '2026-12-11T23:00', end: '2026-12-12T00:00', allDay: false })).toBe(
      'vendredi 11 décembre, de 23 h à 0 h',
    );
  });

  it('un créneau de 0 h à 0 h le lendemain est une plage de vingt-quatre heures, pas « 0 h–0 h »', () => {
    expect(slotShort({ start: '2026-12-08T00:00', end: '2026-12-09T00:00', allDay: false })).toBe(
      'du mar. 8 déc. 0 h au mer. 9 déc. 0 h',
    );
    expect(slotLong({ start: '2026-12-08T00:00', end: '2026-12-09T00:00', allDay: false })).toBe(
      'du mardi 8 décembre 0 h au mercredi 9 décembre 0 h',
    );
  });

  it('dit le chevauchement en toutes lettres, un ou plusieurs', () => {
    const one: CalendarCard['overlaps'] = {
      count: 1,
      items: [{ title: 'Dentiste', start: '2026-12-08T14:00', end: '2026-12-08T15:00' }],
    };
    expect(overlapsLine(one)).toBe('Chevauche : Dentiste 14 h–15 h');
    const two: CalendarCard['overlaps'] = {
      count: 2,
      items: [
        { title: 'Dentiste', start: '2026-12-08T14:00', end: '2026-12-08T15:00' },
        { title: 'Natation', start: '2026-12-08T08:30', end: '2026-12-08T09:30' },
      ],
    };
    expect(overlapsLine(two)).toBe('Chevauche : Dentiste 14 h–15 h et 1 autre');
    expect(overlapsLine({ count: 7, items: two.items })).toBe(
      'Chevauche : Dentiste 14 h–15 h et 6 autres',
    );
  });

  it('dit le jour du chevauchement, pour un événement qui se répète', () => {
    const one: CalendarCard['overlaps'] = {
      count: 2,
      items: [{ title: 'Dentiste', start: '2026-12-21T18:00', end: '2026-12-21T19:00' }],
    };
    expect(overlapsLine(one, true)).toBe('Chevauche : Dentiste lun. 21 déc. 18 h–19 h et 1 autre');
  });
});

describe('la carte d’agenda d’une action', () => {
  it('les trois outils d’écriture portent leur carte, les autres non', () => {
    expect(calendarCard(calendarAction())).not.toBeNull();
    expect(calendarCard(calendarDeleteAction())).not.toBeNull();
    expect(calendarCard({ ...calendarAction(), proposal: { title: 'T', detail: 'd' } })).toBeNull();
  });

  it('une création : en-tête, boutons, créneau, sans modification pour une suppression', () => {
    const content = actionContent(calendarAction());
    expect(content).toMatchObject({
      heading: 'Nouvel événement',
      headerLabel:
        'Nouvel événement : Garagiste : révision de la voiture, mardi 8 décembre, de 14 h 30 à 15 h 30',
      notice: null,
      confirmLabel: 'Créer',
      runningText: 'Création dans Google Agenda…',
      linkLabel: 'Voir dans Google Agenda',
      cancelledText: 'Tu as annulé. Rien n’a été ajouté à ton agenda.',
      editable: true,
    });
    const deleted = actionContent(calendarDeleteAction());
    expect(deleted).toMatchObject({
      heading: 'Supprimer un événement',
      headerLabel: 'Supprimer un événement : Dîner chez Léa, samedi 12 décembre, de 20 h à 23 h',
      confirmLabel: 'Supprimer',
      runningText: 'Suppression dans Google Agenda…',
      cancelledText: 'Tu as annulé. L’événement est toujours dans ton agenda.',
      editable: false,
    });
  });

  it('une modification : « Appliquer », et l’en-tête dit le passage de l’avant à l’après', () => {
    const content = actionContent(calendarUpdateAction());
    expect(content).toMatchObject({
      heading: 'Modifier un événement',
      headerLabel:
        'Modifier un événement : Dentiste, de mardi 8 décembre, de 14 h à 15 h à vendredi 11 décembre, de 9 h à 10 h',
      confirmLabel: 'Appliquer',
      runningText: 'Modification dans Google Agenda…',
      cancelledText: 'Tu as annulé. L’événement n’a pas bougé.',
      editable: true,
    });
  });

  it('sans agenda où écrire dans la carte : pas de « Modifier »', () => {
    const action = calendarAction({
      proposal: {
        ...calendarAction().proposal,
        calendar: { ...cardOf(calendarAction()), writableCalendars: undefined },
      },
    });
    expect(actionContent(action).editable).toBe(false);
  });
});

describe('les agendas non vérifiés', () => {
  it.each([
    [{ count: 1, names: ['Famille'] }, 'dans l’agenda Famille.'],
    [{ count: 2, names: ['Famille', 'Sport'] }, 'dans les agendas Famille et Sport.'],
    [{ count: 4, names: ['A', 'B', 'C'] }, 'dans les agendas A, B, C et 1 autre.'],
    [{ count: 24, names: ['A', 'B', 'C'] }, 'dans les agendas A, B, C et 21 autres.'],
  ])('%j : « Chevauchements non vérifiés %s »', (unchecked, end) => {
    expect(uncheckedLine(unchecked)).toBe(`Chevauchements non vérifiés ${end}`);
  });
});

describe('les lignes repliées des cartes de l’agenda', () => {
  it('créé : « ✓ Créé · titre, créneau › », annoncé « Événement créé »', () => {
    const content = actionContent(createdEvent());
    expect(content.line).toEqual({
      mark: 'done',
      lead: 'Créé',
      label:
        'Créé : Garagiste : révision de la voiture, mardi 8 décembre, de 14 h 30 à 15 h 30. Ouvrir le détail',
    });
    expect(content.announcement).toBe('Événement créé');
  });

  it('dit la répétition d’une création qui se répète, dans la ligne comme dans l’en-tête', () => {
    const content = actionContent(calendarRepeatAction({ state: 'done' }));
    expect(content.line?.label).toBe(
      'Créé : Sport, à partir du mardi 8 décembre, de 18 h à 21 h 30 · ' +
        'Chaque semaine, le mardi · sans fin. Ouvrir le détail',
    );
    expect(content.headerLabel).toBe(
      'Nouvel événement : Sport, à partir du mardi 8 décembre, de 18 h à 21 h 30 · ' +
        'Chaque semaine, le mardi · sans fin',
    );
  });

  it('ne double pas le « du » d’une création sur plusieurs jours qui se répète', () => {
    const action = calendarRepeatAction({ state: 'done' });
    const card = cardOf(action);
    const content = actionContent({
      ...action,
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-11', end: '2026-12-13', allDay: true },
        },
      },
    });
    expect(content.line?.label).toBe(
      'Créé : Sport, à partir du vendredi 11 décembre au dimanche 13 décembre, toute la journée · ' +
        'Chaque semaine, le mardi · sans fin. Ouvrir le détail',
    );
  });

  it('modifié et supprimé, avec le créneau visé, annoncé comme la maquette', () => {
    expect(actionContent(calendarUpdateAction({ state: 'done' })).line).toMatchObject({
      lead: 'Modifié',
      label: 'Modifié : Dentiste, vendredi 11 décembre, de 9 h à 10 h. Ouvrir le détail',
    });
    expect(actionContent(calendarUpdateAction({ state: 'done' })).announcement).toBe(
      'Événement modifié',
    );
    expect(actionContent(calendarDeleteAction({ state: 'done' })).line).toMatchObject({
      lead: 'Supprimé',
      label: 'Supprimé : Dîner chez Léa, samedi 12 décembre, de 20 h à 23 h. Ouvrir le détail',
    });
    expect(actionContent(calendarDeleteAction({ state: 'done' })).announcement).toBe(
      'Événement supprimé',
    );
  });

  it('annulé : titre barré, sauf pour une suppression où l’événement reste', () => {
    expect(actionContent(calendarAction({ state: 'cancelled' })).line).toMatchObject({
      mark: 'cancelled',
      lead: 'Annulé',
      label:
        'Annulé : Garagiste : révision de la voiture, mardi 8 décembre, de 14 h 30 à 15 h 30. Ouvrir le détail',
    });
    expect(actionContent(calendarDeleteAction({ state: 'cancelled' })).line).toMatchObject({
      lead: 'Suppression annulée',
      label:
        'Suppression annulée : Dîner chez Léa, samedi 12 décembre, de 20 h à 23 h. Ouvrir le détail',
    });
    expect(actionContent(calendarUpdateAction({ state: 'cancelled' })).announcement).toBe('Annulé');
    expect(actionContent(calendarDeleteAction({ state: 'cancelled' })).announcement).toBe(
      'Suppression annulée',
    );
  });
});

describe('les échecs par motif', () => {
  it('Google ne répond pas : le texte de la maquette, « Réessayer » annoncé', () => {
    const content = actionContent(calendarAction({ state: 'failed', failure: 'outage' }));
    expect(content).toMatchObject({
      failedText: 'Google Agenda ne répond pas. Ta proposition est gardée.',
      failedAnnouncement: 'Google Agenda ne répond pas, ta proposition est gardée',
      line: null,
    });
  });

  it('accès retiré : reconnecter dans Réglages › Google, puis réessayer (#570)', () => {
    const content = actionContent(calendarAction({ state: 'failed', failure: 'disconnected' }));
    expect(content.failedText).toBe(
      'Murphy n’a plus accès à ton agenda Google. Reconnecte Google dans Réglages › Google, puis réessaie.',
    );
  });

  it('changé entre-temps : le texte court, « Revoir » ensuite', () => {
    const content = actionContent(calendarAction({ state: 'failed', failure: 'changed' }));
    expect(content).toMatchObject({
      failedText: 'L’événement a changé depuis la proposition.',
      failedAnnouncement: 'L’événement a changé depuis la proposition',
      line: null,
    });
  });

  it('plus là : la carte se réduit à une ligne grise, au titre barré, sans mot hors maquette', () => {
    const content = actionContent(calendarAction({ state: 'failed', failure: 'gone' }));
    expect(content.line).toEqual({
      mark: 'cancelled',
      lead: 'Cet événement n’est plus dans ton agenda',
      label:
        'Cet événement n’est plus dans ton agenda : Garagiste : révision de la voiture, mardi 8 décembre, de 14 h 30 à 15 h 30. Ouvrir le détail',
    });
    expect(content.lineStruck).toBe(true);
    expect(content.lineGrey).toBe(true);
    expect(content.announcement).toBe('Cet événement n’est plus dans ton agenda');
  });

  it('sans motif connu : le texte générique des cartes', () => {
    const content = actionContent(calendarAction({ state: 'failed' }));
    expect(content).toMatchObject({
      failedText: 'Le résultat n’est pas confirmé. Ta proposition est gardée.',
      failedAnnouncement: 'Le résultat n’est pas confirmé, réessaie.',
    });
    const odd = actionContent(
      calendarAction({ state: 'failed', failure: 'postponed' as 'outage' }),
    );
    expect(odd.failedText).toBe('Le résultat n’est pas confirmé. Ta proposition est gardée.');
  });

  it('la série déjà coupée : la carte ajoute ce que le drapeau du serveur dit', () => {
    const half = calendarUpdateAction({ state: 'failed', failure: 'outage', halfDone: true });
    expect(actionContent(half).notice).toBe(
      'La série est déjà coupée dans Google Agenda : réessaie pour créer la suite, sinon les ' +
        'prochaines occurrences manqueront.',
    );
    // Rien à ajouter sur une carte en attente, ni sans drapeau.
    expect(actionContent(calendarUpdateAction()).notice).toBeNull();
    expect(actionContent({ ...half, halfDone: undefined }).notice).toBeNull();
  });
});

describe('le détail d’une carte décidée', () => {
  it('dit ce que l’écriture a laissé, et quand le titre se lit barré', () => {
    const created = cardOf(createdEvent());
    expect(doneText(created)).toBe('Créé dans Perso');
    expect(doneText(cardOf(calendarUpdateAction()))).toBe('Modifié');
    expect(doneText(cardOf(calendarDeleteAction()))).toBe('Supprimé');

    expect(calendarStruck(createdEvent(), created)).toBe(false);
    expect(
      calendarStruck(calendarDeleteAction({ state: 'done' }), cardOf(calendarDeleteAction())),
    ).toBe(true);
    expect(calendarStruck(calendarAction({ state: 'cancelled' }), cardOf(calendarAction()))).toBe(
      true,
    );
    // Une suppression annulée : l'événement est toujours dans l'agenda, rien n'est barré.
    expect(
      calendarStruck(calendarDeleteAction({ state: 'cancelled' }), cardOf(calendarDeleteAction())),
    ).toBe(false);
    expect(
      calendarStruck(
        calendarAction({ state: 'failed', failure: 'gone' }),
        cardOf(calendarAction()),
      ),
    ).toBe(true);
  });
});

describe('formulaire « Modifier » de l’agenda', () => {
  const CARD = cardOf(calendarAction());

  it('reprend les valeurs de l’événement proposé, l’agenda où il va', () => {
    expect(calendarForm(CARD)).toEqual({
      title: 'Garagiste : révision de la voiture',
      date: '2026-12-08',
      endDate: '2026-12-08',
      allDay: false,
      start: '14:30',
      end: '15:30',
      location: 'Garage du centre',
      description: '',
      calendar: CALENDAR_REF,
    });
    expect(calendarForm(cardOf(calendarDeleteAction()))).toBeNull();
  });

  it('sans agenda où écrire dans la carte : pas de formulaire', () => {
    expect(calendarForm({ ...CARD, writableCalendars: undefined })).toBeNull();
  });

  it('une journée entière : les heures par défaut, prêtes si l’interrupteur revient', () => {
    const allDay = {
      ...CARD,
      event: { ...CARD.event, allDay: true, start: '2026-12-08', end: '2026-12-08' },
    };
    expect(calendarForm(allDay)).toEqual({
      title: 'Garagiste : révision de la voiture',
      date: '2026-12-08',
      endDate: '2026-12-08',
      allDay: true,
      start: '09:00',
      end: '10:00',
      location: 'Garage du centre',
      description: '',
      calendar: CALENDAR_REF,
    });
  });

  it('envoie les arguments d’une création, nettoyés, avec l’agenda choisi', () => {
    const before = calendarForm(CARD) ?? fail();
    const form: CalendarForm = {
      ...before,
      title: ' Garagiste mardi ',
      // Le panneau reporte la fin avec le jour du début qu'il déplace (`carriedEndDate`) : ce
      // qu'il envoie ici est déjà le formulaire porté.
      date: '2026-12-09',
      endDate: '2026-12-09',
      start: '10:30',
      end: '11:30',
      location: ' Garage du centre ',
      description: ' Avec la facture ',
      calendar: OTHER_CALENDAR_REF,
    };
    expect(calendarEdit(CARD, calendarAction().args, before, form)).toEqual({
      args: {
        title: 'Garagiste mardi',
        start: '2026-12-09T10:30',
        end: '2026-12-09T11:30',
        allDay: false,
        location: 'Garage du centre',
        description: 'Avec la facture',
        calendar: OTHER_CALENDAR_REF,
      },
      changed: true,
      valid: true,
      problem: null,
    });
  });

  it('envoie les arguments d’une modification, l’agenda visé partant dans `moveTo`', () => {
    const action = calendarUpdateAction();
    const before = calendarForm(cardOf(action)) ?? fail();
    const form = { ...before, start: '09:00', end: '10:00', calendar: OTHER_CALENDAR_REF };
    // La partie des arguments que le panneau ne touche pas reste, l'événement part en entier.
    expect(calendarEdit(cardOf(action), action.args, before, form)).toEqual({
      args: {
        calendar: CALENDAR_REF,
        eventId: 'evt-dentiste',
        title: 'Dentiste',
        start: '2026-12-11T09:00',
        end: '2026-12-11T10:00',
        allDay: false,
        location: '',
        description: '',
        moveTo: OTHER_CALENDAR_REF,
      },
      changed: true,
      valid: true,
      problem: null,
    });
  });

  it('une journée entière : les dates seules, le même jour au départ et à la fin', () => {
    const before = calendarForm(CARD) ?? fail();
    const form = { ...before, allDay: true };
    expect(calendarEdit(CARD, calendarAction().args, before, form)).toEqual({
      args: {
        title: 'Garagiste : révision de la voiture',
        start: '2026-12-08',
        end: '2026-12-08',
        allDay: true,
        location: 'Garage du centre',
        description: '',
        calendar: CALENDAR_REF,
      },
      changed: true,
      valid: true,
      problem: null,
    });
  });

  it('un titre vide, une fin avant le début : rien à enregistrer, et pourquoi', () => {
    const before = calendarForm(CARD) ?? fail();
    expect(MAX_EVENT_TITLE_LENGTH).toBe(120);
    expect(calendarEdit(CARD, calendarAction().args, before, { ...before, title: '   ' })).toEqual({
      args: expect.any(Object) as unknown,
      changed: true,
      valid: false,
      problem: 'title',
    });
    expect(calendarEdit(CARD, calendarAction().args, before, { ...before, end: '14:00' })).toEqual({
      args: expect.any(Object) as unknown,
      changed: true,
      valid: false,
      problem: 'end',
    });
    expect(
      calendarEdit(CARD, calendarAction().args, before, {
        ...before,
        start: '15:30',
        end: '15:30',
      }),
    ).toEqual({ args: expect.any(Object) as unknown, changed: true, valid: false, problem: 'end' });
    expect(calendarEdit(CARD, calendarAction().args, before, before).changed).toBe(false);
  });

  it('un titre trop long : son propre blocage, distinct du titre vide', () => {
    const before = calendarForm(CARD) ?? fail();
    expect(
      calendarEdit(CARD, calendarAction().args, before, {
        ...before,
        title: 'a'.repeat(MAX_EVENT_TITLE_LENGTH + 1),
      }),
    ).toEqual({
      args: expect.any(Object) as unknown,
      changed: true,
      valid: false,
      problem: 'titleLength',
    });
  });

  it('une journée entière sur plusieurs jours : la fin garde son jour', () => {
    const card = cardOf(calendarAction());
    const span = {
      ...card,
      event: { ...card.event, allDay: true, start: '2026-12-08', end: '2026-12-10' },
    };
    const before = calendarForm(span) ?? fail();
    const form = { ...before, title: 'Séjour' };
    expect(calendarEdit(span, calendarAction().args, before, form)).toMatchObject({
      args: { start: '2026-12-08', end: '2026-12-10', allDay: true, title: 'Séjour' },
      changed: true,
      valid: true,
      problem: null,
    });
  });

  it('un événement qui finit après minuit : la fin porte le lendemain', () => {
    const card = cardOf(calendarAction());
    const night = {
      ...card,
      event: {
        ...card.event,
        start: '2026-12-08T23:30',
        end: '2026-12-09T00:30',
      },
    };
    const before = calendarForm(night) ?? fail();
    expect(before).toMatchObject({
      date: '2026-12-08',
      endDate: '2026-12-09',
      start: '23:30',
      end: '00:30',
    });
    const form = { ...before, title: 'Veillée' };
    expect(calendarEdit(night, calendarAction().args, before, form)).toMatchObject({
      args: { start: '2026-12-08T23:30', end: '2026-12-09T00:30' },
      changed: true,
      valid: true,
      problem: null,
    });
  });

  it('lieu et description retirés : une chaîne vide, que le serveur prend pour un retrait', () => {
    const card = cardOf(calendarUpdateAction());
    const withPlace = {
      ...card,
      event: { ...card.event, location: 'Cabinet dentaire', description: 'Venir à jeun.' },
    };
    const before = calendarForm(withPlace) ?? fail();
    const form = { ...before, location: ' ', description: '' };
    expect(calendarEdit(withPlace, calendarUpdateAction().args, before, form)).toMatchObject({
      args: { location: '', description: '' },
      changed: true,
      valid: true,
    });
    // Sans changement réel (des espaces seulement) : rien à enregistrer.
    const same = { ...before, location: ' Cabinet dentaire ' };
    expect(calendarEdit(withPlace, calendarUpdateAction().args, before, same).changed).toBe(false);
  });
});

describe('la date de fin quand le jour du début se déplace', () => {
  it('un événement d’un jour suit le jour du début', () => {
    const oneDay = { date: '2026-12-08', endDate: '2026-12-08' };
    expect(endDateAfterMove(oneDay, '2026-12-09', false)).toBe('2026-12-09');
    expect(endDateAfterMove(oneDay, '2026-12-01', false)).toBe('2026-12-01');
  });

  it('une soirée qui passe minuit garde sa durée, en arrière comme en avant', () => {
    const evening = { date: '2026-12-08', endDate: '2026-12-09' };
    expect(endDateAfterMove(evening, '2026-12-05', false)).toBe('2026-12-06');
    expect(endDateAfterMove(evening, '2026-12-09', false)).toBe('2026-12-10');
    expect(endDateAfterMove(evening, '2026-12-15', false)).toBe('2026-12-16');
  });

  it('un créneau de plusieurs jours garde sa longueur', () => {
    const weekend = { date: '2026-12-11', endDate: '2026-12-13' };
    expect(endDateAfterMove(weekend, '2026-12-18', false)).toBe('2026-12-20');
  });

  it('une journée entière de plusieurs jours garde sa longueur', () => {
    const span = { date: '2026-12-08', endDate: '2026-12-10' };
    expect(endDateAfterMove(span, '2026-12-20', false)).toBe('2026-12-22');
  });

  it('une date de fin posée par l’utilisateur ne bouge plus', () => {
    const oneDay = { date: '2026-12-08', endDate: '2026-12-08' };
    expect(endDateAfterMove(oneDay, '2026-12-20', true)).toBe('2026-12-08');
    const span = { date: '2026-12-08', endDate: '2026-12-10' };
    expect(endDateAfterMove(span, '2026-12-20', true)).toBe('2026-12-10');
  });

  it('le même jour ne déplace rien', () => {
    const span = { date: '2026-12-08', endDate: '2026-12-10' };
    expect(endDateAfterMove(span, '2026-12-08', false)).toBe('2026-12-10');
  });
});

describe('la portée d’un événement qui se répète', () => {
  it('la carte d’une suppression n’ouvre pas le panneau, et garde la portée de ses arguments', () => {
    const action = recurringDeleteAction();
    expect(actionContent(action).editable).toBe(false);
    // « Tous les suivants » part comme une modification des arguments, la portée avec eux.
    expect(
      recurringDeleteAction({ args: { ...recurringDeleteAction().args, scope: 'following' } }).args,
    ).toEqual({
      calendar: OTHER_CALENDAR_REF,
      eventId: 'serie-natation_20261208T073000Z',
      scope: 'following',
    });
  });
});

describe('la répétition d’une création', () => {
  const REPEAT = calendarRepeatAction();
  const CARD = cardOf(REPEAT);
  /** What the panel starts from on the sport, every Tuesday. */
  const WEEKLY: RepeatForm = {
    frequency: 'weekly',
    weekdays: [2],
    interval: 1,
    end: 'never',
    until: '2027-01-07',
    count: '10',
  };

  it('reprend les réglages des arguments, et des valeurs prêtes pour le reste', () => {
    expect(repeatForm(CARD, REPEAT.args)).toEqual(WEEKLY);
    expect(
      repeatForm(CARD, {
        ...REPEAT.args,
        repeat: { frequency: 'weekly', weekdays: [2, 4], interval: 2, until: '2027-03-31' },
      }),
    ).toEqual({ ...WEEKLY, weekdays: [2, 4], interval: 2, end: 'until', until: '2027-03-31' });
    expect(
      repeatForm(CARD, { ...REPEAT.args, repeat: { frequency: 'monthly', count: 6 } }),
    ).toEqual({ ...WEEKLY, frequency: 'monthly', end: 'count', count: '6' });
  });

  it('sans répétition, ou illisible : « Aucune », le jour de l’événement prêt', () => {
    const none = { ...WEEKLY, frequency: 'none' };
    expect(repeatForm(CARD, calendarAction().args)).toEqual(none);
    expect(repeatForm(CARD, { ...REPEAT.args, repeat: null })).toEqual(none);
    expect(repeatForm(CARD, { ...REPEAT.args, repeat: { frequency: 'hourly' } })).toEqual(none);
  });

  it('seule une création se répète : pas de réglage pour une modification', () => {
    const update = calendarUpdateAction();
    expect(repeatForm(cardOf(update), update.args)).toBeNull();
  });

  it('rien de changé : rien à envoyer de plus', () => {
    expect(repeatEdit(WEEKLY, WEEKLY, '2026-12-08')).toEqual({
      repeat: { frequency: 'weekly', weekdays: [2] },
      changed: false,
      problem: null,
    });
    const none: RepeatForm = { ...WEEKLY, frequency: 'none' };
    expect(repeatEdit(none, none, '2026-12-08')).toEqual({
      repeat: undefined,
      changed: false,
      problem: null,
    });
  });

  it('envoie les réglages choisis, jamais de règle, seulement ce qui sert', () => {
    expect(
      repeatEdit(
        { ...WEEKLY, weekdays: [4, 2], interval: 2, end: 'count', count: ' 6 ' },
        WEEKLY,
        '2026-12-08',
      ),
    ).toEqual({
      repeat: { frequency: 'weekly', weekdays: [2, 4], interval: 2, count: 6 },
      changed: true,
      problem: null,
    });
    expect(
      repeatEdit({ ...WEEKLY, frequency: 'monthly', end: 'until' }, WEEKLY, '2026-12-08'),
    ).toEqual({
      repeat: { frequency: 'monthly', until: '2027-01-07' },
      changed: true,
      problem: null,
    });
  });

  it('« Aucune » retire la répétition', () => {
    expect(repeatEdit({ ...WEEKLY, frequency: 'none' }, WEEKLY, '2026-12-08')).toEqual({
      repeat: null,
      changed: true,
      problem: null,
    });
  });

  it('ce qui ne va pas ensemble bloque « Enregistrer », et dit pourquoi', () => {
    expect(repeatEdit({ ...WEEKLY, weekdays: [] }, WEEKLY, '2026-12-08').problem).toBe('weekdays');
    expect(repeatEdit({ ...WEEKLY, weekdays: [4] }, WEEKLY, '2026-12-08').problem).toBe('startDay');
    expect(
      repeatEdit({ ...WEEKLY, end: 'until', until: '2026-12-07' }, WEEKLY, '2026-12-08').problem,
    ).toBe('until');
    for (const count of ['0', '731', 'dix', '2.5', '']) {
      expect(repeatEdit({ ...WEEKLY, end: 'count', count }, WEEKLY, '2026-12-08').problem).toBe(
        'count',
      );
    }
    // Les jours ne comptent que pour « Chaque semaine ».
    expect(
      repeatEdit({ ...WEEKLY, frequency: 'daily', weekdays: [] }, WEEKLY, '2026-12-08').problem,
    ).toBeNull();
  });

  it('la date déplacée emporte le jour de la semaine quand il était seul', () => {
    // Mardi 8 → jeudi 10 : « le mardi » devient « le jeudi ».
    expect(repeatAfterMove(WEEKLY, '2026-12-08', '2026-12-10').weekdays).toEqual([4]);
    // Plusieurs jours choisis : ils restent, le choix est celui du propriétaire.
    const two = { ...WEEKLY, weekdays: [2, 4] };
    expect(repeatAfterMove(two, '2026-12-08', '2026-12-09')).toBe(two);
    // Une fin à une date qui tomberait avant le nouveau début la suit.
    expect(
      repeatAfterMove({ ...WEEKLY, until: '2026-12-20' }, '2026-12-08', '2026-12-29').until,
    ).toBe('2027-01-28');
  });
});
