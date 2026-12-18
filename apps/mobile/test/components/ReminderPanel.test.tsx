import { instantOfDayTime, type Reminder } from '@murphy/shared';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ReminderPanel, type ReminderPanelProps } from '../../src/components/ReminderPanel';
import type { SendOutcome } from '../../src/components/useSender';
import { mockGivenDate, mockGivenTime } from '../mockDateTimePicker';

// Sur un runner de CI froid ou chargé, la compilation à froid des modules du premier rendu a
// déjà poussé le premier test au-delà du délai par défaut de 5 s (échec aléatoire vu sur la PR
// #374, le fichier entier prenant alors ~14 s), avant de passer à la relance. En local le même
// test court en moins de 200 ms : rien d'intrinsèque, on laisse donc de la marge pour ce seul
// fichier plutôt que de ralentir tout le projet.
jest.setTimeout(20_000);

// Le sélecteur de date et d'heure est un module natif : la doublure partagée répond ce que le
// téléphone donnerait.
jest.mock('@react-native-community/datetimepicker', () => {
  const { MockDateTimePicker } =
    jest.requireActual<typeof import('../mockDateTimePicker')>('../mockDateTimePicker');
  return { __esModule: true, default: MockDateTimePicker };
});

const PARIS = 'Europe/Paris';
/** Le jeudi 10 décembre 2026, 14 h 23 à Paris. */
const NOW = Date.parse('2026-12-10T13:23:10.000Z');
const ID = '11111111-1111-4111-8111-111111111111';

const GARAGE: Reminder = {
  id: ID,
  text: 'Appeler le garage',
  dueAt: '2026-12-10T17:30:00.000Z',
  timeZone: PARIS,
  repeat: { kind: 'none' },
  status: 'active',
  doneAt: null,
  seriesTime: '18:30',
};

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

function handlers(outcome: SendOutcome = { ok: true }) {
  return {
    create: jest.fn<Promise<SendOutcome>, Parameters<ReminderPanelProps['create']>>(() =>
      Promise.resolve(outcome),
    ),
    update: jest.fn<Promise<SendOutcome>, Parameters<ReminderPanelProps['update']>>(() =>
      Promise.resolve(outcome),
    ),
    cancel: jest.fn<Promise<SendOutcome>, [string]>(() => Promise.resolve(outcome)),
    onClose: jest.fn(),
  };
}

async function open(reminder: Reminder | null, given = handlers()) {
  await render(<ReminderPanel reminder={reminder} now={NOW} timeZone={PARIS} {...given} />, {
    wrapper: Phone,
  });
  return given;
}

async function press(testID: string): Promise<void> {
  await fireEvent.press(screen.getByTestId(testID));
}

async function type(text: string): Promise<void> {
  await fireEvent.changeText(screen.getByTestId('reminder-text'), text);
}

beforeEach(() => {
  mockGivenDate.current = new Date(2026, 11, 12, 12, 0, 0, 0);
  mockGivenTime.current = new Date(2026, 11, 8, 16, 30, 0, 0);
});

describe('le panneau d’un nouveau rappel', () => {
  it('propose l’heure pleine suivante, aujourd’hui, et attend un texte pour créer', async () => {
    const given = await open(null);

    expect(screen.getByText('Nouveau rappel')).toBeOnTheScreen();
    expect(screen.getByTestId('reminder-date')).toHaveTextContent('jeudi 10 décembre 2026');
    expect(screen.getByTestId('reminder-time')).toHaveTextContent('15:00');
    expect(screen.getByTestId('reminder-save')).toBeDisabled();

    await type('  Appeler le garage ');
    await press('reminder-save');

    expect(given.create).toHaveBeenCalledWith({
      text: 'Appeler le garage',
      dueAt: new Date(instantOfDayTime('2026-12-10', '15:00', PARIS)).toISOString(),
      timeZone: PARIS,
      repeat: { kind: 'none' },
    });
  });

  it('prend la date et l’heure des sélecteurs du téléphone', async () => {
    const given = await open(null);
    await type('Payer le loyer');

    await press('reminder-date');
    await press('reminder-picker-set');
    expect(screen.getByTestId('reminder-date')).toHaveTextContent('samedi 12 décembre 2026');
    await press('reminder-time');
    expect(screen.getByLabelText('picker time')).toBeOnTheScreen();
    await press('reminder-picker-set');
    expect(screen.getByTestId('reminder-time')).toHaveTextContent('16:30');
    expect(screen.queryByTestId('reminder-picker')).not.toBeOnTheScreen();

    await press('reminder-save');
    expect(given.create).toHaveBeenCalledWith(
      expect.objectContaining({
        dueAt: new Date(instantOfDayTime('2026-12-12', '16:30', PARIS)).toISOString(),
      }),
    );
  });

  it('un sélecteur refermé sans choix ne change rien', async () => {
    await open(null);
    await press('reminder-date');
    await press('reminder-picker-dismiss');
    expect(screen.queryByTestId('reminder-picker')).not.toBeOnTheScreen();
    expect(screen.getByTestId('reminder-date')).toHaveTextContent('jeudi 10 décembre 2026');
  });

  it('refuse une heure déjà passée pour un rappel qui ne se répète pas', async () => {
    mockGivenTime.current = new Date(2026, 11, 8, 9, 0, 0, 0);
    await open(null);
    await type('Trop tard');
    await press('reminder-time');
    await press('reminder-picker-set');

    expect(screen.getByText('Cette heure est déjà passée.')).toBeOnTheScreen();
    expect(screen.getByTestId('reminder-save')).toBeDisabled();
    // Répété, il sonnera à la prochaine occurrence : le serveur l'y pose.
    await press('reminder-repeat-daily');
    expect(screen.queryByText('Cette heure est déjà passée.')).not.toBeOnTheScreen();
    expect(screen.getByTestId('reminder-save')).toBeEnabled();
  });

  it('répète chaque semaine, le jour de la date coché d’emblée, et d’autres en plus', async () => {
    const given = await open(null);
    await type('Sortir les poubelles');
    await press('reminder-repeat-weekly');

    expect(screen.getByTestId('reminder-weekday-4')).toBeChecked();
    expect(screen.getByTestId('reminder-weekday-1')).not.toBeChecked();
    await press('reminder-weekday-1');
    await press('reminder-save');

    expect(given.create).toHaveBeenCalledWith(
      expect.objectContaining({ repeat: { kind: 'weekly', weekdays: [1, 4] } }),
    );
  });

  it('refuse une semaine sans aucun jour', async () => {
    await open(null);
    await type('Rien');
    await press('reminder-repeat-weekly');
    await press('reminder-weekday-4');

    expect(screen.getByText('Choisis au moins un jour.')).toBeOnTheScreen();
    expect(screen.getByTestId('reminder-save')).toBeDisabled();
  });

  it('répète chaque mois, le jour de la date', async () => {
    const given = await open(null);
    await type('Payer le loyer');
    await press('reminder-repeat-monthly');
    expect(screen.getByText('Le 10 de chaque mois.')).toBeOnTheScreen();
    await press('reminder-save');

    expect(given.create).toHaveBeenCalledWith(
      expect.objectContaining({ repeat: { kind: 'monthly', monthDay: 10 } }),
    );
  });

  it('dit l’échec du serveur et reste ouvert', async () => {
    const given = await open(null, handlers({ ok: false, message: 'Murphy est injoignable.' }));
    await type('Appeler le garage');
    await press('reminder-save');

    expect(screen.getByText('Murphy est injoignable.')).toBeOnTheScreen();
    expect(given.onClose).not.toHaveBeenCalled();
  });

  it('« Annuler » referme le panneau sans rien envoyer', async () => {
    const given = await open(null);
    await press('reminder-close');
    expect(given.onClose).toHaveBeenCalled();
    expect(given.create).not.toHaveBeenCalled();
  });
});

describe('le panneau d’un rappel existant', () => {
  it('reprend le rappel, et n’enregistre qu’une fois quelque chose changé', async () => {
    const given = await open(GARAGE);

    expect(screen.getByText('Modifier le rappel')).toBeOnTheScreen();
    expect(screen.getByTestId('reminder-text')).toHaveProp('value', 'Appeler le garage');
    expect(screen.getByTestId('reminder-time')).toHaveTextContent('18:30');
    expect(screen.getByTestId('reminder-repeat-none')).toBeChecked();
    expect(screen.getByTestId('reminder-save')).toBeDisabled();

    await type('Appeler le garage Dupont');
    await press('reminder-save');

    expect(given.update).toHaveBeenCalledWith(ID, { text: 'Appeler le garage Dupont' });
  });

  it('n’envoie que l’instant quand seule l’heure change, lue dans le fuseau du rappel', async () => {
    const given = await open(GARAGE);
    await press('reminder-time');
    await press('reminder-picker-set');
    await press('reminder-save');

    expect(given.update).toHaveBeenCalledWith(ID, {
      dueAt: new Date(instantOfDayTime('2026-12-10', '16:30', PARIS)).toISOString(),
    });
  });

  it('n’envoie que la répétition quand seule elle change', async () => {
    const given = await open(GARAGE);
    await press('reminder-repeat-daily');
    await press('reminder-save');

    expect(given.update).toHaveBeenCalledWith(ID, { repeat: { kind: 'daily' } });
  });

  it('garde le 31 d’un rappel mensuel ouvert sur son occurrence de février', async () => {
    const monthly: Reminder = {
      ...GARAGE,
      text: 'Payer le loyer',
      dueAt: '2027-02-28T09:00:00.000Z',
      repeat: { kind: 'monthly', monthDay: 31 },
    };
    const given = await open(monthly);

    expect(
      screen.getByText('Le 31 de chaque mois, ou le dernier jour des mois plus courts.'),
    ).toBeOnTheScreen();
    await type('Payer le loyer et les charges');
    await press('reminder-save');

    expect(given.update).toHaveBeenCalledWith(ID, { text: 'Payer le loyer et les charges' });
  });

  it('un mensuel prend le jour de la nouvelle date quand le propriétaire la change', async () => {
    const monthly: Reminder = {
      ...GARAGE,
      dueAt: '2027-02-28T09:00:00.000Z',
      repeat: { kind: 'monthly', monthDay: 31 },
    };
    mockGivenDate.current = new Date(2027, 2, 12, 12, 0, 0, 0);
    const given = await open(monthly);
    await press('reminder-date');
    await press('reminder-picker-set');

    expect(screen.getByText('Le 12 de chaque mois.')).toBeOnTheScreen();
    await press('reminder-save');
    expect(given.update).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ repeat: { kind: 'monthly', monthDay: 12 } }),
    );
  });

  it('annule le rappel après confirmation, ou le garde', async () => {
    const given = await open(GARAGE);

    await press('reminder-cancel');
    expect(screen.getByText('Ce rappel ne sonnera plus.')).toBeOnTheScreen();
    await press('reminder-cancel-keep');
    expect(given.cancel).not.toHaveBeenCalled();
    expect(screen.getByTestId('reminder-text')).toBeOnTheScreen();

    await press('reminder-cancel');
    await press('reminder-cancel-confirm');
    expect(given.cancel).toHaveBeenCalledWith(ID);
  });
});
