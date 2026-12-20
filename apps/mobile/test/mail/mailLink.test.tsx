import { router, Stack } from 'expo-router';
import { act, renderRouter, screen } from 'expo-router/testing-library';
import { Text } from 'react-native';

import MailBatchLink from '../../src/app/mails/[batch]';
import { openMailAlerts } from '../../src/state/mailAlerts';

jest.mock('../../src/state/mailAlerts', () => ({
  openMailAlerts: jest.fn(() => Promise.resolve({ ok: true, conversationId: 'c' })),
}));

const mockedOpen = jest.mocked(openMailAlerts);
const BATCH_ID = '8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70';

const routes = {
  _layout: () => <Stack />,
  index: () => <Text>Accueil</Text>,
  lists: () => <Text>Listes</Text>,
  'mails/[batch]': MailBatchLink,
};

beforeEach(() => {
  mockedOpen.mockClear();
});

describe('le lien murphy://mails/<lot> (#444)', () => {
  it('ouvre le lot comme le toucher de sa notification, puis laisse l’accueil derrière', async () => {
    await renderRouter(routes, { initialUrl: `/mails/${BATCH_ID}` });

    expect(mockedOpen).toHaveBeenCalledTimes(1);
    expect(mockedOpen).toHaveBeenCalledWith(BATCH_ID);
    expect(screen).toHavePathname('/');
  });

  it('reçu par-dessus un écran, y revient : la discussion du lot s’ouvre ensuite par-dessus', async () => {
    await renderRouter(routes, { initialUrl: '/lists' });

    await act(async () => {
      router.push(`/mails/${BATCH_ID}`);
      await Promise.resolve();
    });

    expect(mockedOpen).toHaveBeenCalledWith(BATCH_ID);
    expect(screen).toHavePathname('/lists');
    expect(screen.getByText('Listes')).toBeOnTheScreen();
  });

  it('n’ouvre rien pour un lot qui n’a pas la forme d’un identifiant du serveur', async () => {
    await renderRouter(routes, { initialUrl: '/mails/pas-un-lot' });

    expect(mockedOpen).not.toHaveBeenCalled();
    expect(screen).toHavePathname('/');
  });
});
