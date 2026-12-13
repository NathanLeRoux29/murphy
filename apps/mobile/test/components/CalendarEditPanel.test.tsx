import { MAX_REPEAT_COUNT, type Action } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import {
  AccessibilityInfo,
  DeviceEventEmitter,
  ScrollView,
  StyleSheet,
  TextInput,
  type ScrollViewInstance,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActionCards } from '../../src/components/ActionCards';
import type { ActionCardHandlers, ActionOutcome } from '../../src/state/actionCard';
import {
  ACTION_ID,
  CALENDAR_REF,
  calendarAction,
  calendarRepeatAction,
  calendarUpdateAction,
  OTHER_CALENDAR_REF,
} from '../fakeServer';

// Le sélecteur de date et d'heure est un module natif : une doublure le remplace (voir le
// fichier partagé), qui répond ce que le téléphone donnerait.
import { mockGivenDate, mockGivenTime } from '../mockDateTimePicker';

jest.mock('@react-native-community/datetimepicker', () => {
  const { MockDateTimePicker } =
    jest.requireActual<typeof import('../mockDateTimePicker')>('../mockDateTimePicker');
  return { __esModule: true, default: MockDateTimePicker };
});

const UNAVAILABLE = 'Google Agenda ne répond pas. Réessaie dans un instant.';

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

function flatStyle(element: { props: Record<string, unknown> }): ViewStyle & TextStyle {
  return StyleSheet.flatten(element.props['style'] as ViewStyle & TextStyle) ?? {};
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

const announcePolitely = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

// The ScrollView of React Native's Jest preset is a class whose methods are mocks, shared by
// every instance.
const scrollTo = jest.mocked(
  (ScrollView as unknown as { prototype: Pick<ScrollViewInstance, 'scrollTo'> }).prototype.scrollTo,
);

/** Opens the keyboard over the bottom of an 800 px screen (Android listens to `did`). */
async function showKeyboard(height: number): Promise<void> {
  const event = {
    duration: 0,
    easing: 'keyboard',
    endCoordinates: { screenX: 0, screenY: 800 - height, width: 320, height },
    startCoordinates: { screenX: 0, screenY: 800, width: 320, height },
    isEventFromThisApp: true,
  };
  await act(async () => {
    DeviceEventEmitter.emit('keyboardWillShow', event);
    DeviceEventEmitter.emit('keyboardDidShow', event);
    await Promise.resolve();
  });
}

/** Lays an element out at a height of its parent, as the phone would. */
async function layOut(testID: string, y: number, height: number): Promise<void> {
  await fireEvent(screen.getByTestId(testID), 'layout', {
    nativeEvent: { layout: { x: 0, y, width: 320, height } },
    persist: () => undefined,
  });
}

// The keyboard of a test never stays open for the next one.
afterEach(async () => {
  const event = {
    duration: 0,
    easing: 'keyboard',
    endCoordinates: { screenX: 0, screenY: 800, width: 320, height: 0 },
    isEventFromThisApp: true,
  };
  await act(async () => {
    DeviceEventEmitter.emit('keyboardWillHide', event);
    DeviceEventEmitter.emit('keyboardDidHide', event);
    await Promise.resolve();
  });
});

beforeEach(() => {
  announcePolitely.mockClear();
  // La doublure répond la même chose à chaque test, quel que soit celui d'avant.
  mockGivenTime.current = new Date(2026, 11, 8, 16, 30, 0, 0);
  mockGivenDate.current = new Date(2026, 11, 9, 12, 0, 0, 0);
});

async function openEdit(action: Action = calendarAction(), handlers = fakeHandlers()) {
  await render(<ActionCards actions={[action]} handlers={handlers} />, { wrapper: Phone });
  await fireEvent.press(screen.getByRole('button', { name: 'Modifier' }));
  return handlers;
}

function picker() {
  return screen.getByTestId('action-edit-picker');
}

describe('le panneau « Modifier » de l’agenda', () => {
  it('reprend le titre avec son compteur, la date, les heures, le lieu, l’agenda, la description', async () => {
    await openEdit();

    const panel = screen.getByTestId('action-edit-sheet');
    expect(within(panel).getByText('Modifier l’événement')).toBeOnTheScreen();
    expect(screen.getByTestId('action-edit-title').props['value']).toBe(
      'Garagiste : révision de la voiture',
    );
    expect(screen.getByTestId('action-edit-count')).toHaveTextContent('34 / 120');
    expect(screen.getByTestId('action-edit-date')).toHaveTextContent('mardi 8 décembre');
    expect(screen.getByTestId('action-edit-start')).toHaveTextContent('14 h 30');
    expect(screen.getByTestId('action-edit-end')).toHaveTextContent('15 h 30');
    expect(screen.getByTestId('action-edit-location').props['value']).toBe('Garage du centre');
    expect(
      screen.getByTestId(`action-edit-calendar-${CALENDAR_REF}`).props['accessibilityState'],
    ).toMatchObject({ checked: true });
    expect(screen.getByTestId('action-edit-description').props['value']).toBe('');
    // Pas de rappel : rien ne le mentionne.
    expect(within(panel).queryByText(/rappel/i)).toBeNull();
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
  });

  it('la liste des agendas est celle de la carte, et dit ce qu’elle laisse de côté', async () => {
    await openEdit();

    expect(
      screen.getByTestId(`action-edit-calendar-${CALENDAR_REF}`).props['accessibilityLabel'],
    ).toBe('Perso');
    expect(
      screen.getByTestId(`action-edit-calendar-${OTHER_CALENDAR_REF}`).props['accessibilityLabel'],
    ).toBe('Famille');
    expect(
      screen.getByText('Les agendas en lecture seule ne sont pas dans la liste.'),
    ).toBeOnTheScreen();
  });

  it('« Toute la journée » cache les heures, et se dit activé ou désactivé', async () => {
    await openEdit();

    const allDay = screen.getByTestId('action-edit-allday');
    expect(allDay.props['accessibilityRole']).toBe('switch');
    expect(allDay.props['accessibilityState']).toMatchObject({ checked: false });
    expect(screen.getByTestId('action-edit-start')).toBeOnTheScreen();

    await fireEvent.press(allDay);

    expect(allDay.props['accessibilityState']).toMatchObject({ checked: true });
    expect(screen.queryByTestId('action-edit-start')).toBeNull();
    expect(screen.queryByTestId('action-edit-end')).toBeNull();

    await fireEvent.press(allDay);
    expect(screen.getByTestId('action-edit-start')).toBeOnTheScreen();
  });

  it('la date et les heures ouvrent les sélecteurs du téléphone, qui répondent', async () => {
    const handlers = await openEdit();

    await fireEvent.press(screen.getByTestId('action-edit-date'));
    expect(picker()).toBeOnTheScreen();
    expect(picker().props['accessibilityLabel']).toBe('picker date');
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));

    expect(screen.getByTestId('action-edit-date')).toHaveTextContent('mercredi 9 décembre');
    expect(screen.queryByTestId('action-edit-picker')).toBeNull();

    await fireEvent.press(screen.getByTestId('action-edit-start'));
    expect(picker().props['accessibilityLabel']).toBe('picker time');
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-start')).toHaveTextContent('16 h 30');

    // Le sélecteur refermé sans choisir ne change rien.
    await fireEvent.press(screen.getByTestId('action-edit-end'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-dismiss'));
    expect(screen.getByTestId('action-edit-end')).toHaveTextContent('15 h 30');

    // Le début choisi à 16 h 30, la fin se donne par la durée choisie : 1 h de plus.
    await fireEvent.press(screen.getByTestId('action-edit-endmode-dur'));
    await fireEvent.press(screen.getByTestId('action-edit-duration-60'));
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(ACTION_ID, {
      title: 'Garagiste : révision de la voiture',
      start: '2026-12-09T16:30',
      end: '2026-12-09T17:30',
      allDay: false,
      location: 'Garage du centre',
      description: '',
      calendar: CALENDAR_REF,
    });
  });

  it('la durée : 30 min, 1 h, 1 h 30, 2 h, et la fin se calcule du début choisi', async () => {
    const handlers = await openEdit();

    await fireEvent.press(screen.getByTestId('action-edit-endmode-dur'));
    expect(screen.queryByTestId('action-edit-end')).toBeNull();
    expect(screen.getByTestId('action-edit-duration-60').props['accessibilityState']).toMatchObject(
      {
        checked: true,
      },
    );

    await fireEvent.press(screen.getByTestId('action-edit-duration-120'));
    await fireEvent.press(screen.getByTestId('action-edit-endmode-end'));
    // Revenue à l'heure de fin, le champ prend ce que la durée donnait.
    expect(screen.getByTestId('action-edit-end')).toHaveTextContent('16 h 30');

    await fireEvent.press(screen.getByTestId('action-edit-endmode-dur'));
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-08T14:30', end: '2026-12-08T16:30' }) as unknown,
    );
  });

  it('un titre vide bloque « Enregistrer », et le dit', async () => {
    await openEdit();

    await fireEvent.changeText(screen.getByTestId('action-edit-title'), '   ');

    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
    expect(screen.getByTestId('action-edit-error')).toHaveTextContent(
      'Le titre ne peut pas être vide.',
    );
  });

  it('un titre trop long : son message à lui', async () => {
    await openEdit();

    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'a'.repeat(121));

    expect(screen.getByTestId('action-edit-error')).toHaveTextContent(
      'Le titre est trop long : 120 caractères au plus.',
    );
  });

  it('une journée entière sur plusieurs jours : le panneau garde la date de fin', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const span = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, allDay: true, start: '2026-12-08', end: '2026-12-10' },
        },
      },
    });
    const handlers = await openEdit(span);

    expect(screen.getByTestId('action-edit-date')).toHaveTextContent('mardi 8 décembre');
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('jeudi 10 décembre');
    // Les heures sont cachées, la date de fin reste.
    expect(screen.queryByTestId('action-edit-start')).toBeNull();

    await fireEvent.press(screen.getByTestId('action-edit-enddate'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-08', end: '2026-12-09', allDay: true }) as unknown,
    );
  });

  it('la durée qui franchit minuit porte la fin au lendemain', async () => {
    const handlers = await openEdit();
    mockGivenTime.current = new Date(2026, 11, 8, 23, 30, 0, 0);

    // Le début passe à 23 h 30, la durée de 1 h finit à 0 h 30 le lendemain : la date de fin
    // apparaît, portée au 9 décembre.
    await fireEvent.press(screen.getByTestId('action-edit-start'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    await fireEvent.press(screen.getByTestId('action-edit-endmode-dur'));
    await fireEvent.press(screen.getByTestId('action-edit-duration-60'));

    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('mercredi 9 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-08T23:30', end: '2026-12-09T00:30' }) as unknown,
    );
  });

  it('la date déplacée porte la fin avec elle : le champ Fin reste caché et l’envoi suit', async () => {
    const handlers = await openEdit();

    // La doublure donne le 9 décembre : l'événement d'un jour passe au 9, sa fin avec lui.
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));

    expect(screen.queryByTestId('action-edit-enddate')).toBeNull();

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-09T14:30', end: '2026-12-09T15:30' }) as unknown,
    );
  });

  it('le début ramené en arrière après une durée qui passait minuit : la fin redevient du même jour', async () => {
    const handlers = await openEdit();

    // Le début passe à 23 h 30, la durée de 1 h finit à 0 h 30 le 9 : la date de fin apparaît.
    mockGivenTime.current = new Date(2026, 11, 8, 23, 30, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-start'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    await fireEvent.press(screen.getByTestId('action-edit-endmode-dur'));
    await fireEvent.press(screen.getByTestId('action-edit-duration-60'));
    expect(screen.getByTestId('action-edit-enddate')).toBeOnTheScreen();

    // Le début repasse à 10 h : la durée de 1 h finit à 11 h le même jour, la date de fin s'en va.
    mockGivenTime.current = new Date(2026, 11, 8, 10, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-start'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));

    expect(screen.queryByTestId('action-edit-enddate')).toBeNull();

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-08T10:00', end: '2026-12-08T11:00' }) as unknown,
    );
  });

  it('l’heure de fin seule, sur un événement qui finissait le lendemain : la fin revient au jour du début', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const night = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T23:00', end: '2026-12-09T00:30' },
        },
      },
    });
    const handlers = await openEdit(night);
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('mercredi 9 décembre');

    mockGivenTime.current = new Date(2026, 11, 8, 23, 45, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-end'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));

    // 23 h 45 suit 23 h 0 le même jour : la fin ne parle plus du lendemain.
    expect(screen.queryByTestId('action-edit-enddate')).toBeNull();

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-08T23:00', end: '2026-12-08T23:45' }) as unknown,
    );
  });

  it('une fin qui ne suit pas le début : le message de la maquette', async () => {
    await openEdit();

    // Le doublure donne 16 h 30 : on avance d'abord le début à 17 h.
    await fireEvent.press(screen.getByTestId('action-edit-start'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
    expect(screen.getByTestId('action-edit-error')).toHaveTextContent(
      'La fin doit être après le début.',
    );
  });

  it('« Enregistrer » envoie les arguments, le panneau se ferme et la carte attend toujours', async () => {
    const handlers = await openEdit();

    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-09T14:30', end: '2026-12-09T15:30' }) as unknown,
    );
    expect(screen.queryByTestId('action-edit')).toBeNull();
    expect(announcePolitely).toHaveBeenCalledWith('Proposition modifiée', { queue: true });
    expect(screen.getByRole('button', { name: 'Créer' })).toBeEnabled();
  });

  it('un 503 `unavailable` du serveur : son message, le panneau reste ouvert', async () => {
    const handlers = await openEdit(
      calendarAction(),
      fakeHandlers({ ok: false, message: UNAVAILABLE }),
    );

    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('action-edit-error')).toHaveTextContent(UNAVAILABLE);
    expect(screen.getByTestId('action-edit')).toBeOnTheScreen();
    // Dit une fois : par le panneau, pas aussi par la carte derrière lui.
    expect(screen.queryByTestId('action-card-error')).toBeNull();
  });

  it('le retour système et « Annuler » le ferment sans rien changer', async () => {
    const handlers = await openEdit();

    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    await fireEvent(screen.getByTestId('action-edit'), 'requestClose');
    expect(screen.queryByTestId('action-edit')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Modifier' }));
    expect(screen.getByTestId('action-edit-date')).toHaveTextContent('mardi 8 décembre');
    await fireEvent.press(screen.getByTestId('action-edit-cancel'));
    expect(screen.queryByTestId('action-edit')).toBeNull();
    expect(handlers.edit).not.toHaveBeenCalled();
  });

  it('la bascule « Toute la journée » depuis un événement qui finit à minuit pile : un seul jour', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const evening = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T23:00', end: '2026-12-09T00:00' },
        },
      },
    });
    const handlers = await openEdit(evening);
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('mercredi 9 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-allday'));

    // Une soirée de 23 h à 0 h devient une journée entière d'un seul jour, pas deux : le champ
    // Fin reste, pour pouvoir étendre la journée entière ensuite.
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('mardi 8 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-08', end: '2026-12-08', allDay: true }) as unknown,
    );
  });

  it('« Toute la journée » va et vient sur une soirée de 23 h à 0 h : la soirée revient', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const evening = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T23:00', end: '2026-12-09T00:00' },
        },
      },
    });
    await openEdit(evening);

    await fireEvent.press(screen.getByTestId('action-edit-allday'));
    await fireEvent.press(screen.getByTestId('action-edit-allday'));

    // Les heures reviennent telles qu'elles étaient : la fin retrouve le lendemain, sans blocage,
    // et le panneau n'a plus rien changé à enregistrer.
    expect(screen.queryByTestId('action-edit-error')).toBeNull();
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('mercredi 9 décembre');
    expect(screen.getByTestId('action-edit-start')).toHaveTextContent('23 h');
    expect(screen.getByTestId('action-edit-end')).toHaveTextContent('0 h');
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
  });

  it('une journée entière d’un seul jour : le champ Fin permet de l’étendre', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const oneDay = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, allDay: true, start: '2026-12-08', end: '2026-12-08' },
        },
      },
    });
    const handlers = await openEdit(oneDay);

    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('mardi 8 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-enddate'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('mercredi 9 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-08', end: '2026-12-09', allDay: true }) as unknown,
    );
  });

  it('l’heure de fin seule sur un événement de plusieurs jours : la fin garde son jour', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const weekend = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-11T18:00', end: '2026-12-13T20:00' },
        },
      },
    });
    const handlers = await openEdit(weekend);
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('dimanche 13 décembre');

    // L'heure de fin passe à 21 h : le week-end reste entier (vendredi 11 → dimanche 13).
    mockGivenTime.current = new Date(2026, 11, 13, 21, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-end'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));

    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('dimanche 13 décembre');
    expect(screen.queryByTestId('action-edit-error')).toBeNull();

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-11T18:00', end: '2026-12-13T21:00' }) as unknown,
    );
  });

  it('la date déplacée en mode Durée sur une soirée qui passait minuit : la fin suit, sans blocage', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const night = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-10T23:30', end: '2026-12-11T00:30' },
        },
      },
    });
    const handlers = await openEdit(night);

    // Mode Durée (1 h), puis la date passe au 9 : la fin se recalcule du nouveau début.
    await fireEvent.press(screen.getByTestId('action-edit-endmode-dur'));
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));

    expect(screen.queryByTestId('action-edit-error')).toBeNull();
    expect(screen.getByTestId('action-edit-save')).toBeEnabled();

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-09T23:30', end: '2026-12-10T00:30' }) as unknown,
    );
  });

  it('déplacer la date d’une soirée qui passe minuit garde sa durée', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const evening = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T23:00', end: '2026-12-09T00:30' },
        },
      },
    });
    const handlers = await openEdit(evening);

    // Au 5, puis au 9, puis au 15 : la fin suit du même nombre de jours à chaque fois.
    mockGivenDate.current = new Date(2026, 11, 5, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('dimanche 6 décembre');

    mockGivenDate.current = new Date(2026, 11, 9, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('jeudi 10 décembre');

    mockGivenDate.current = new Date(2026, 11, 15, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('mercredi 16 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-15T23:00', end: '2026-12-16T00:30' }) as unknown,
    );
  });

  it('déplacer la date d’une soirée de 23 h à 0 h garde sa durée', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const evening = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T23:00', end: '2026-12-09T00:00' },
        },
      },
    });
    const handlers = await openEdit(evening);

    mockGivenDate.current = new Date(2026, 11, 9, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('jeudi 10 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-09T23:00', end: '2026-12-10T00:00' }) as unknown,
    );
  });

  it('déplacer la date d’un créneau de 0 h à 0 h le lendemain garde ses vingt-quatre heures', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const wholeDay = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T00:00', end: '2026-12-09T00:00' },
        },
      },
    });
    const handlers = await openEdit(wholeDay);

    mockGivenDate.current = new Date(2026, 11, 9, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('jeudi 10 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-09T00:00', end: '2026-12-10T00:00' }) as unknown,
    );
  });

  it('déplacer le week-end d’une semaine garde sa longueur', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const weekend = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-11T18:00', end: '2026-12-13T20:00' },
        },
      },
    });
    const handlers = await openEdit(weekend);

    mockGivenDate.current = new Date(2026, 11, 18, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('dimanche 20 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-18T18:00', end: '2026-12-20T20:00' }) as unknown,
    );
  });

  it('une journée entière déplacée garde sa longueur', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const span = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, allDay: true, start: '2026-12-08', end: '2026-12-10' },
        },
      },
    });
    const handlers = await openEdit(span);

    mockGivenDate.current = new Date(2026, 11, 20, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('mardi 22 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-20', end: '2026-12-22', allDay: true }) as unknown,
    );
  });

  it('une date de fin posée à la main ne suit plus le jour du début', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const span = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, allDay: true, start: '2026-12-08', end: '2026-12-10' },
        },
      },
    });
    const handlers = await openEdit(span);

    // L'utilisateur pose lui-même la fin au 12, puis déplace le début au 11 : la fin reste au 12.
    mockGivenDate.current = new Date(2026, 11, 12, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-enddate'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('samedi 12 décembre');

    mockGivenDate.current = new Date(2026, 11, 11, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('samedi 12 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-11', end: '2026-12-12', allDay: true }) as unknown,
    );
  });

  it('« Toute la journée », date déplacée, heures rallumées : la soirée de 23 h à 0 h revient', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const evening = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T23:00', end: '2026-12-09T00:00' },
        },
      },
    });
    const handlers = await openEdit(evening);

    await fireEvent.press(screen.getByTestId('action-edit-allday'));
    mockGivenDate.current = new Date(2026, 11, 9, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    await fireEvent.press(screen.getByTestId('action-edit-allday'));

    expect(screen.queryByTestId('action-edit-error')).toBeNull();
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('jeudi 10 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-09T23:00', end: '2026-12-10T00:00' }) as unknown,
    );
  });

  it('« Toute la journée », date déplacée, heures rallumées : le créneau de 0 h à 0 h revient', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const wholeDay = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T00:00', end: '2026-12-09T00:00' },
        },
      },
    });
    const handlers = await openEdit(wholeDay);

    await fireEvent.press(screen.getByTestId('action-edit-allday'));
    mockGivenDate.current = new Date(2026, 11, 9, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    await fireEvent.press(screen.getByTestId('action-edit-allday'));

    expect(screen.queryByTestId('action-edit-error')).toBeNull();
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('jeudi 10 décembre');

    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-09T00:00', end: '2026-12-10T00:00' }) as unknown,
    );
  });

  it('ouvrir « Durée » sur un week-end ne change rien, et revenir à l’heure de fin non plus', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const weekend = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-11T18:00', end: '2026-12-13T20:00' },
        },
      },
    });
    const handlers = await openEdit(weekend);

    // Cinquante heures : aucun des choix ne correspond, rien n'est coché.
    await fireEvent.press(screen.getByTestId('action-edit-endmode-dur'));
    for (const minutes of [30, 60, 90, 120]) {
      expect(
        screen.getByTestId(`action-edit-duration-${String(minutes)}`).props['accessibilityState'],
      ).toMatchObject({ checked: false });
    }

    await fireEvent.press(screen.getByTestId('action-edit-endmode-end'));
    expect(screen.getByTestId('action-edit-end')).toHaveTextContent('20 h');
    expect(screen.getByTestId('action-edit-enddate')).toHaveTextContent('dimanche 13 décembre');

    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'Weekend chez Léa');
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-11T18:00', end: '2026-12-13T20:00' }) as unknown,
    );
  });

  it('ouvrir « Durée » sur une soirée de 23 h à 0 h 30 : « 1 h 30 » coché, rien à enregistrer', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const evening = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T23:00', end: '2026-12-09T00:30' },
        },
      },
    });
    await openEdit(evening);

    await fireEvent.press(screen.getByTestId('action-edit-endmode-dur'));

    expect(screen.getByTestId('action-edit-duration-90').props['accessibilityState']).toMatchObject(
      { checked: true },
    );
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
  });

  it('une longueur qui n’est pas un des choix : « Durée » n’envoie rien d’autre que ce qui est montré', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const odd = calendarAction({
      proposal: {
        ...action.proposal,
        calendar: {
          ...card,
          event: { ...card.event, start: '2026-12-08T14:00', end: '2026-12-08T16:45' },
        },
      },
    });
    const handlers = await openEdit(odd);

    // Une heure quarante-cinq : aucun des choix ne correspond, rien n'est recalculé.
    await fireEvent.press(screen.getByTestId('action-edit-endmode-dur'));
    for (const minutes of [30, 60, 90, 120]) {
      expect(
        screen.getByTestId(`action-edit-duration-${String(minutes)}`).props['accessibilityState'],
      ).toMatchObject({ checked: false });
    }

    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'Réunion longue');
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ start: '2026-12-08T14:00', end: '2026-12-08T16:45' }) as unknown,
    );
  });

  it('le compteur suit le titre, 120 au plus', async () => {
    await openEdit();

    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'a'.repeat(121));
    expect(screen.getByTestId('action-edit-count')).toHaveTextContent('121 / 120');
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
  });

  it('rien à enregistrer quand le panneau n’a rien changé', async () => {
    const handlers = await openEdit();
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
    expect(flatStyle(screen.getByTestId('action-edit-save')).opacity).toBe(0.4);
    expect(handlers.edit).not.toHaveBeenCalled();
  });

  it('une suppression n’ouvre pas de panneau : pas de « Modifier »', async () => {
    await render(<ActionCards actions={[recurringDeletion()]} handlers={fakeHandlers()} />, {
      wrapper: Phone,
    });
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
  });
});

describe('la répétition dans le panneau « Modifier »', () => {
  /** Whether a choice of the panel reads as chosen. */
  function checked(testID: string): boolean {
    return (
      (screen.getByTestId(testID).props['accessibilityState'] as { checked?: boolean }).checked ===
      true
    );
  }

  /** What « Enregistrer » sent, once pressed. */
  async function saved(handlers: ReturnType<typeof fakeHandlers>): Promise<unknown> {
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();
    return handlers.edit.mock.calls[0]?.[1];
  }

  it('une création sans répétition : « Aucune », rien d’autre à régler', async () => {
    await openEdit();

    expect(screen.getByText('Répétition')).toBeOnTheScreen();
    expect(checked('action-edit-repeat-none')).toBe(true);
    for (const [id, label] of [
      ['daily', 'Chaque jour'],
      ['weekly', 'Chaque semaine'],
      ['monthly', 'Chaque mois'],
      ['yearly', 'Chaque année'],
    ] as const) {
      expect(screen.getByTestId(`action-edit-repeat-${id}`)).toHaveProp(
        'accessibilityLabel',
        label,
      );
    }
    expect(screen.queryByTestId('action-edit-repeat-day-1')).toBeNull();
    expect(screen.queryByTestId('action-edit-repeat-end-never')).toBeNull();
  });

  it('le clavier ouvert, le panneau s’arrête au-dessus de lui : « Enregistrer » reste en vue', async () => {
    await openEdit(calendarRepeatAction());
    await layOut('action-edit-veil', 0, 800);
    await showKeyboard(300);

    // En « padding », le voile laisse au clavier la part de l'écran qu'il couvre.
    expect(screen.getByTestId('action-edit-veil')).toHaveStyle({ paddingBottom: 300 });
  });

  it.each([
    ['la description', 'action-edit-description', 900],
    ['le lieu', 'action-edit-location', 700],
  ])('le clavier ouvert, les champs défilent jusqu’à %s', async (_name, testID, y) => {
    await openEdit(calendarRepeatAction());
    await layOut(testID, y, 88);
    scrollTo.mockClear();
    await fireEvent(screen.getByTestId(testID), 'focus');
    await showKeyboard(300);

    // Le champ, son intitulé au-dessus de lui, en haut de la zone qui défile.
    expect(scrollTo).toHaveBeenLastCalledWith({ y: y - 32, animated: true });

    // La zone rétrécie au-dessus du clavier, le champ y est ramené encore.
    scrollTo.mockClear();
    await layOut('action-edit-fields', 0, 300);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: y - 32, animated: true });
  });

  it('le nombre de fois, puis le champ quitté : plus rien ne défile tout seul', async () => {
    await openEdit(calendarRepeatAction());
    await fireEvent.press(screen.getByTestId('action-edit-repeat-end-count'));
    await layOut('action-edit-repeat-count-row', 640, 44);
    scrollTo.mockClear();
    await fireEvent(screen.getByTestId('action-edit-repeat-count'), 'focus');
    await showKeyboard(300);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 608, animated: true });

    // Du nombre de fois au lieu, le clavier resté ouvert : le lieu est ramené à son tour.
    await layOut('action-edit-location', 700, 44);
    await fireEvent(screen.getByTestId('action-edit-repeat-count'), 'blur');
    await fireEvent(screen.getByTestId('action-edit-location'), 'focus');
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 668, animated: true });

    await fireEvent(screen.getByTestId('action-edit-location'), 'blur');
    scrollTo.mockClear();
    await layOut('action-edit-fields', 0, 280);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('le panneau, plus long avec la répétition, défile ; « Enregistrer » reste en vue', async () => {
    await openEdit(calendarRepeatAction());

    const fields = screen.getByTestId('action-edit-fields');
    expect(fields.type).toBe('RCTScrollView');
    expect(within(fields).getByTestId('action-edit-title')).toBeOnTheScreen();
    expect(within(fields).getByTestId('action-edit-repeat-end-never')).toBeOnTheScreen();
    expect(within(fields).queryByTestId('action-edit-save')).toBeNull();
    // Le panneau rétrécit à la hauteur de l'écran, pour que les champs défilent en dessous.
    expect(flatStyle(screen.getByTestId('action-edit-sheet')).flexShrink).toBe(1);
    expect(flatStyle(fields).flexShrink).toBe(1);
  });

  it('une modification ne règle pas la répétition', async () => {
    await openEdit(calendarUpdateAction());
    expect(screen.queryByText('Répétition')).toBeNull();
    expect(screen.queryByTestId('action-edit-repeat-none')).toBeNull();
  });

  it('reprend la répétition proposée : chaque semaine, le mardi, toutes les semaines, sans fin', async () => {
    await openEdit(calendarRepeatAction());

    expect(checked('action-edit-repeat-weekly')).toBe(true);
    const tuesday = screen.getByTestId('action-edit-repeat-day-2');
    expect(tuesday).toHaveProp('accessibilityLabel', 'mardi');
    expect(tuesday).toHaveTextContent('M');
    expect(checked('action-edit-repeat-day-2')).toBe(true);
    expect(checked('action-edit-repeat-day-1')).toBe(false);
    expect(screen.getByText('Toutes les')).toBeOnTheScreen();
    expect(checked('action-edit-repeat-interval-1')).toBe(true);
    expect(screen.getByTestId('action-edit-repeat-interval-2')).toHaveTextContent('2 semaines');
    expect(checked('action-edit-repeat-end-never')).toBe(true);
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
  });

  it('toutes les 2 semaines, le mardi et le jeudi, après 6 fois : les réglages partent, jamais une règle', async () => {
    const handlers = await openEdit(calendarRepeatAction());

    await fireEvent.press(screen.getByTestId('action-edit-repeat-interval-2'));
    await fireEvent.press(screen.getByTestId('action-edit-repeat-day-4'));
    await fireEvent.press(screen.getByTestId('action-edit-repeat-end-count'));
    expect(screen.getByTestId('action-edit-repeat-count').props['value']).toBe('10');
    await fireEvent.changeText(screen.getByTestId('action-edit-repeat-count'), '6');

    expect(await saved(handlers)).toMatchObject({
      title: 'Sport',
      start: '2026-12-08T18:00',
      repeat: { frequency: 'weekly', weekdays: [2, 4], interval: 2, count: 6 },
    });
  });

  it('« Aucune » retire la répétition', async () => {
    const handlers = await openEdit(calendarRepeatAction());
    await fireEvent.press(screen.getByTestId('action-edit-repeat-none'));
    expect(screen.queryByTestId('action-edit-repeat-day-2')).toBeNull();
    expect(await saved(handlers)).toMatchObject({ repeat: null });
  });

  it('chaque mois, depuis une création qui ne se répétait pas', async () => {
    const handlers = await openEdit();
    await fireEvent.press(screen.getByTestId('action-edit-repeat-monthly'));
    expect(screen.getByText('Tous les')).toBeOnTheScreen();
    expect(screen.getByTestId('action-edit-repeat-interval-3')).toHaveTextContent('3 mois');
    expect(screen.queryByTestId('action-edit-repeat-day-2')).toBeNull();
    expect(await saved(handlers)).toMatchObject({ repeat: { frequency: 'monthly' } });
  });

  it('« Le… » ouvre le sélecteur de date, et la fin part avec le jour choisi', async () => {
    const handlers = await openEdit(calendarRepeatAction());
    await fireEvent.press(screen.getByTestId('action-edit-repeat-end-until'));
    expect(screen.getByTestId('action-edit-repeat-until')).toHaveTextContent(
      'jeudi 7 janvier 2027',
    );

    mockGivenDate.current = new Date(2027, 2, 31, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-repeat-until'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));

    expect(screen.getByTestId('action-edit-repeat-until')).toHaveProp(
      'accessibilityLabel',
      'Fin le : mercredi 31 mars 2027',
    );
    expect(await saved(handlers)).toMatchObject({
      repeat: { frequency: 'weekly', weekdays: [2], until: '2027-03-31' },
    });
  });

  it('ce qui ne va pas ensemble bloque « Enregistrer », et le dit', async () => {
    await openEdit(calendarRepeatAction());

    await fireEvent.press(screen.getByTestId('action-edit-repeat-day-4'));
    await fireEvent.press(screen.getByTestId('action-edit-repeat-day-2'));
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
    expect(screen.getByTestId('action-edit-error')).toHaveTextContent(
      'Le premier jour de l’événement doit être l’un des jours choisis.',
    );

    await fireEvent.press(screen.getByTestId('action-edit-repeat-day-4'));
    expect(screen.getByTestId('action-edit-error')).toHaveTextContent('Choisis au moins un jour.');

    await fireEvent.press(screen.getByTestId('action-edit-repeat-day-2'));
    await fireEvent.press(screen.getByTestId('action-edit-repeat-end-count'));
    await fireEvent.changeText(screen.getByTestId('action-edit-repeat-count'), '0');
    expect(screen.getByTestId('action-edit-error')).toHaveTextContent(
      `Le nombre de fois va de 1 à ${String(MAX_REPEAT_COUNT)}.`,
    );
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
  });

  it('une fin de répétition avant le début bloque « Enregistrer », et le dit', async () => {
    await openEdit(calendarRepeatAction());
    await fireEvent.press(screen.getByTestId('action-edit-repeat-end-until'));
    mockGivenDate.current = new Date(2026, 10, 30, 12, 0, 0, 0);
    await fireEvent.press(screen.getByTestId('action-edit-repeat-until'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));

    expect(screen.getByTestId('action-edit-error')).toHaveTextContent(
      'La fin de la répétition ne peut pas tomber avant le début.',
    );
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
  });

  it('offre l’intervalle proposé quand il passe 4 : « 6 semaines », coché', async () => {
    const action = calendarRepeatAction();
    await openEdit({
      ...action,
      args: { ...action.args, repeat: { frequency: 'weekly', interval: 6 } },
    });

    expect(screen.getByTestId('action-edit-repeat-interval-6')).toHaveTextContent('6 semaines');
    expect(checked('action-edit-repeat-interval-6')).toBe(true);
    expect(checked('action-edit-repeat-interval-1')).toBe(false);
  });

  it('la date déplacée emporte le jour de la répétition', async () => {
    const handlers = await openEdit(calendarRepeatAction());
    // La doublure donne le mercredi 9 décembre.
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));

    expect(checked('action-edit-repeat-day-3')).toBe(true);
    expect(checked('action-edit-repeat-day-2')).toBe(false);
    expect(await saved(handlers)).toMatchObject({
      start: '2026-12-09T18:00',
      repeat: { frequency: 'weekly', weekdays: [3] },
    });
  });
});

function recurringDeletion(): Action {
  const action = calendarAction({ tool: 'calendar_delete_event' });
  const card = action.proposal.calendar;
  if (card === undefined) throw new Error('Aucune carte.');
  return {
    ...action,
    proposal: {
      ...action.proposal,
      title: 'Supprimer « Garagiste : révision de la voiture » ?',
      calendar: { ...card, operation: 'delete', writableCalendars: undefined },
    },
  };
}

// « Suivant » sur le titre referme le clavier : le champ suivant est un bouton, pas un champ.
describe('le titre du panneau', () => {
  it('se soumet sans ouvrir le sélecteur', async () => {
    await openEdit();
    const inputs = (TextInput as unknown as { prototype: { focus: () => void } }).prototype;
    const focus = jest.spyOn(inputs, 'focus');
    await fireEvent(screen.getByTestId('action-edit-title'), 'submitEditing');
    expect(focus).not.toHaveBeenCalled();
    expect(screen.queryByTestId('action-edit-picker')).toBeNull();
    focus.mockRestore();
  });
});
