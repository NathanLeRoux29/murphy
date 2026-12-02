import type { Source } from '@murphy/shared';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { useState } from 'react';
import { Alert, Linking, StyleSheet, type ViewStyle } from 'react-native';

import { CitedSources } from '../../src/components/CitedSources';
import { MIN_TOUCH } from '../../src/theme';
import { source } from '../fakeServer';

const openURL = jest.spyOn(Linking, 'openURL');
const alert = jest.spyOn(Alert, 'alert');

beforeEach(() => {
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
  alert.mockReset();
});

const recettes = source(1, 'recettes.exemple.test', 'Recette fictive des crêpes');
const ville = source(2, 'villefictive.exemple.test', 'Les crêpes de Villefictive');
const blog = source(3, 'blog.exemple.test', 'Un blog de cuisine');
const forum = source(4, 'forum.exemple.test', 'Un forum');

/** The sources with their own state, as the reply holds it. */
function Harness({ sources }: { sources: readonly Source[] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <CitedSources
      sources={sources}
      expanded={expanded}
      onToggle={() => {
        setExpanded((value) => !value);
      }}
    />
  );
}

async function renderSources(sources: readonly Source[]) {
  await render(<Harness sources={sources} />);
}

function pill() {
  return screen.getByTestId('sources-pill');
}

async function expand() {
  await fireEvent.press(pill());
}

describe('pastille des sources', () => {
  it('montre « 1 source » au singulier', async () => {
    await renderSources([recettes]);

    expect(within(pill()).getByText('1 source')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: '1 source' })).toBe(pill());
  });

  it('montre « 4 sources » au pluriel, et les initiales des 3 premiers sites seulement', async () => {
    await renderSources([recettes, ville, blog, forum]);

    expect(within(pill()).getByText('4 sources')).toBeOnTheScreen();
    const initials = screen.getAllByTestId('source-initial', { includeHiddenElements: true });
    expect(initials.map((initial) => initial.props['children'] as unknown)).toEqual([
      'R',
      'V',
      'B',
    ]);
  });

  it('cache les initiales aux lecteurs d’écran : la pastille dit déjà le nombre', async () => {
    await renderSources([recettes, ville]);

    expect(screen.queryByText('R')).toBeNull();
    expect(screen.getByText('R', { includeHiddenElements: true })).toBeTruthy();
  });

  it('n’affiche rien sans source', async () => {
    await renderSources([]);

    expect(screen.queryByTestId('sources-pill')).toBeNull();
    expect(screen.toJSON()).toBeNull();
  });

  it('est repliée au départ, et se déplie au toucher', async () => {
    await renderSources([recettes, ville]);
    expect(screen.queryByText('Recette fictive des crêpes')).toBeNull();
    expect(pill().props['accessibilityState']).toMatchObject({ expanded: false });
    expect(pill().props['accessibilityHint']).toBe('Affiche la liste des sources');

    await expand();

    expect(screen.getByText('Recette fictive des crêpes')).toBeOnTheScreen();
    expect(screen.getByText('recettes.exemple.test')).toBeOnTheScreen();
    expect(screen.getByText('Les crêpes de Villefictive')).toBeOnTheScreen();
    expect(pill().props['accessibilityState']).toMatchObject({ expanded: true });
    expect(pill().props['accessibilityHint']).toBe('Masque la liste des sources');

    await expand();

    expect(screen.queryByText('Recette fictive des crêpes')).toBeNull();
  });

  it('numérote la liste comme le texte : numéro, site et titre', async () => {
    await renderSources([recettes, ville]);
    await expand();

    const second = screen.getByTestId('source-2');
    expect(within(second).getByText('2')).toBeOnTheScreen();
    expect(within(second).getByText('villefictive.exemple.test')).toBeOnTheScreen();
    expect(within(second).getByText('Les crêpes de Villefictive')).toBeOnTheScreen();
    expect(
      screen.getByRole('link', {
        name: 'Source 2 : villefictive.exemple.test, Les crêpes de Villefictive',
      }),
    ).toBe(second);
    expect(second.props['accessibilityHint']).toBe('Ouvre la source dans le navigateur');
  });

  it('garde des zones tactiles d’au moins 44 px', async () => {
    await renderSources([recettes]);
    await expand();

    for (const element of [pill(), screen.getByTestId('source-1')]) {
      const style = StyleSheet.flatten(element.props['style'] as ViewStyle) ?? {};
      expect(style.minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  });

  it('ouvre une source dans le navigateur', async () => {
    await renderSources([recettes]);
    await expand();

    await fireEvent.press(screen.getByTestId('source-1'));

    expect(openURL).toHaveBeenCalledWith('https://recettes.exemple.test/page');
    expect(alert).not.toHaveBeenCalled();
  });

  it('ne journalise rien quand la source ne s’ouvre pas', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    openURL.mockRejectedValueOnce(new Error('Aucune appli'));
    await renderSources([recettes]);
    await expand();

    await fireEvent.press(screen.getByTestId('source-1'));
    await Promise.resolve();

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each(['javascript:alert(1)', 'intent://scan/#Intent;end', 'mailto:quelquun@exemple.fr'])(
    'n’ouvre jamais une adresse %s, même reçue du serveur',
    async (url) => {
      await renderSources([{ ...recettes, url }]);
      await expand();

      await fireEvent.press(screen.getByTestId('source-1'));

      expect(openURL).not.toHaveBeenCalled();
      expect(alert).not.toHaveBeenCalled();
    },
  );

  it.each(['http://192.168.1.1/admin', 'http://[::1]:8080/', 'http://box.local/'])(
    'prévient avant d’ouvrir %s, qui n’est pas une adresse publique',
    async (url) => {
      await renderSources([{ ...recettes, url }]);
      await expand();

      await fireEvent.press(screen.getByTestId('source-1'));

      expect(openURL).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalledTimes(1);
      const [title, text, buttons] = alert.mock.calls[0] ?? [];
      expect(title).toBe('Adresse locale');
      expect(text).toContain(url);
      expect(text).toMatch(/réseau local/);
      expect(buttons?.map((button) => [button.text, button.style])).toEqual([
        ['Annuler', 'cancel'],
        ['Ouvrir quand même', undefined],
      ]);

      // « Annuler » n'ouvre rien ; « Ouvrir quand même » ouvre l'adresse.
      buttons?.[0]?.onPress?.();
      expect(openURL).not.toHaveBeenCalled();
      buttons?.[1]?.onPress?.();
      expect(openURL).toHaveBeenCalledWith(url);
    },
  );

  it('coupe une adresse locale très longue dans l’avertissement', async () => {
    const url = `http://192.168.1.1/${'a'.repeat(500)}`;
    await renderSources([{ ...recettes, url }]);
    await expand();

    await fireEvent.press(screen.getByTestId('source-1'));

    const [, text = ''] = alert.mock.calls[0] ?? [];
    expect(text).not.toContain(url);
    expect(text).toContain(`${url.slice(0, 80)}…`);
  });

  it('montre en punycode un site qui mélange les écritures, dans la pastille et dans la liste', async () => {
    const imitation = { ...recettes, site: '\u0430pple.com', url: 'https://xn--pple-43d.com/' };
    await renderSources([imitation]);
    expect(screen.getByText('X', { includeHiddenElements: true })).toBeTruthy();

    await expand();

    expect(screen.getByText('xn--pple-43d.com')).toBeOnTheScreen();
    expect(screen.queryByText('\u0430pple.com')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Source 1 : xn--pple-43d.com, Recette fictive des crêpes' }),
    ).toBeOnTheScreen();
  });
});
