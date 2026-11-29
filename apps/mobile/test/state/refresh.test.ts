import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { refresh } from '../../src/state/refresh';
import { TEST_SETTINGS } from '../secureStore';

jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);
let refreshList: jest.SpyInstance;
let reload: jest.SpyInstance;

beforeEach(() => {
  fetchMock.mockReset();
  refreshList = jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  reload = jest.spyOn(useMessageStore.getState(), 'reload').mockResolvedValue();
});

afterEach(() => {
  refreshList.mockRestore();
  reload.mockRestore();
});

describe('rafraîchissement (retour au premier plan, ouverture du menu)', () => {
  it('relit la liste et la conversation ouverte', async () => {
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });

    await refresh();

    expect(refreshList).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['absents (premier lancement)', null],
    ['pas encore lus', undefined],
  ])('ne fait rien quand les réglages sont %s', async (_case, settings) => {
    useSettingsStore.setState({ settings });

    await refresh();

    expect(refreshList).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
