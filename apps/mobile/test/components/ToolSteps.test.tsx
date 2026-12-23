import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet, type TextStyle, type ViewStyle } from 'react-native';

import { CitedSources } from '../../src/components/CitedSources';
import { StepList, StepsButton } from '../../src/components/ToolSteps';
import type { ActivityStep } from '../../src/state/messages';
import { colors, fontSize, MIN_TOUCH } from '../../src/theme';
import { source } from '../fakeServer';

function step(state: ActivityStep['state'], label: string): ActivityStep {
  return { label, state };
}

const searched = step('done', 'a cherché « crêpes » sur internet');
const failedRead = step('failed', 'n’a pas pu lire la page recettes.exemple.test');
const cutRead = step('cancelled', 'lit la page blog.exemple.test');
const steps: ActivityStep[] = [searched, failedRead, cutRead];

function flatStyle(element: { props: Record<string, unknown> }): ViewStyle & TextStyle {
  return StyleSheet.flatten(element.props['style'] as ViewStyle & TextStyle) ?? {};
}

describe('bouton « N étapes »', () => {
  it('dit le nombre d’étapes, au singulier comme au pluriel, et se lit « de Murphy »', async () => {
    await render(<StepsButton steps={[searched]} expanded={false} onToggle={jest.fn()} />);
    expect(screen.getByRole('button', { name: '1 étape de Murphy' })).toBeOnTheScreen();
    expect(screen.getByText('1 étape')).toBeOnTheScreen();

    await render(<StepsButton steps={[searched, cutRead]} expanded={false} onToggle={jest.fn()} />);
    expect(screen.getByRole('button', { name: '2 étapes de Murphy' })).toBeOnTheScreen();
  });

  it('compte les échecs, avec un point rouge pour l’œil', async () => {
    await render(<StepsButton steps={steps} expanded={false} onToggle={jest.fn()} />);

    const button = screen.getByRole('button', { name: '3 étapes de Murphy, dont 1 en échec' });
    expect(within(button).getByText('3 étapes · 1 échec')).toBeOnTheScreen();
    const dot = screen.getByTestId('steps-failure-dot', { includeHiddenElements: true });
    expect(flatStyle(dot)).toMatchObject({ backgroundColor: colors.danger });
    expect(dot.props).toMatchObject({ accessibilityElementsHidden: true });
  });

  it('sans échec, pas de point rouge', async () => {
    await render(<StepsButton steps={[searched]} expanded={false} onToggle={jest.fn()} />);

    expect(screen.queryByTestId('steps-failure-dot', { includeHiddenElements: true })).toBeNull();
  });

  it('annonce son état déplié, et demande à déplier ou replier au toucher', async () => {
    const onToggle = jest.fn();
    await render(<StepsButton steps={steps} expanded={false} onToggle={onToggle} />);
    const button = () => screen.getByRole('button');
    expect(button().props['accessibilityState']).toMatchObject({ expanded: false });
    expect(button().props['accessibilityHint']).toBe('Affiche ce que Murphy a fait');

    await fireEvent.press(button());
    expect(onToggle).toHaveBeenCalledTimes(1);

    await render(<StepsButton steps={steps} expanded onToggle={onToggle} />);
    expect(button().props['accessibilityState']).toMatchObject({ expanded: true });
    expect(button().props['accessibilityHint']).toBe('Masque ce que Murphy a fait');
    const chevron = screen.getByTestId('steps-chevron', { includeHiddenElements: true });
    expect(flatStyle(chevron).transform).toEqual([{ rotate: '180deg' }]);
  });

  it.each([false, true])(
    'a le même chevron que la pastille des sources (déplié : %s)',
    async (expanded) => {
      await render(<StepsButton steps={steps} expanded={expanded} onToggle={jest.fn()} />);
      const ofSteps = screen.getByTestId('steps-chevron', { includeHiddenElements: true }).props[
        'children'
      ] as { props: Record<string, unknown> };

      await render(
        <CitedSources
          sources={[source(1, 'recettes.exemple.test')]}
          expanded={expanded}
          onToggle={jest.fn()}
        />,
      );
      const ofSources = screen.getByTestId('sources-chevron', { includeHiddenElements: true })
        .props['children'] as { props: Record<string, unknown> };

      // Le même chevron Lucide : même taille, même couleur, même trait.
      expect(ofSteps.props['size']).toBe(ofSources.props['size']);
      expect(ofSteps.props['color']).toBe(ofSources.props['color']);
      expect(ofSteps.props['strokeWidth']).toBe(ofSources.props['strokeWidth']);
      expect(ofSteps.props['icon']).toBe(ofSources.props['icon']);
    },
  );

  it('a une zone tactile d’au moins 44 px, en texte discret', async () => {
    await render(<StepsButton steps={steps} expanded={false} onToggle={jest.fn()} />);

    expect(screen.getByRole('button')).toHaveStyle({ minHeight: MIN_TOUCH, minWidth: MIN_TOUCH });
    expect(flatStyle(screen.getByText('3 étapes · 1 échec'))).toMatchObject({
      color: colors.textSecondary,
    });
  });
});

describe('liste « Ce que Murphy a fait »', () => {
  it('donne les étapes dans l’ordre, avec une majuscule', async () => {
    await render(<StepList steps={steps} />);

    expect(screen.getByText('Ce que Murphy a fait')).toBeOnTheScreen();
    const labels = screen
      .getAllByTestId('step-label')
      .map((row) => row.props['children'] as string);
    expect(labels).toEqual([
      'A cherché « crêpes » sur internet',
      'N’a pas pu lire la page recettes.exemple.test',
      'Lit la page blog.exemple.test (interrompu)',
    ]);
  });

  it('une étape encore en cours, relue du serveur, finit par « … »', async () => {
    await render(<StepList steps={[step('running', 'regarde la météo')]} />);

    expect(screen.getByText('Regarde la météo…')).toBeOnTheScreen();
  });

  it('montre une icône par état, cachée au lecteur d’écran', async () => {
    await render(<StepList steps={[...steps, step('running', 'regarde la météo')]} />);

    for (const state of ['done', 'failed', 'cancelled', 'running']) {
      const icon = screen.getByTestId(`step-icon-${state}`, { includeHiddenElements: true });
      expect(icon.props).toMatchObject({
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants',
      });
    }
  });

  it('écrit l’échec en rouge, les autres en texte discret', async () => {
    await render(<StepList steps={steps} />);

    const [done, failed, cancelled] = screen
      .getAllByTestId('step-label')
      .map((label) => flatStyle(label).color);
    expect(failed).toBe(colors.danger);
    expect(done).toBe(colors.textSecondary);
    expect(cancelled).toBe(colors.textSecondary);
  });

  it('écrit le titre et les étapes à la taille des légendes', async () => {
    await render(<StepList steps={steps} />);

    expect(flatStyle(screen.getByText('Ce que Murphy a fait')).fontSize).toBe(fontSize.caption);
    for (const label of screen.getAllByTestId('step-label')) {
      expect(flatStyle(label).fontSize).toBe(fontSize.caption);
    }
  });

  it('un libellé long tient sur 2 lignes au plus', async () => {
    await render(<StepList steps={[step('done', 'a'.repeat(200))]} />);

    expect(screen.getByTestId('step-label').props).toMatchObject({ numberOfLines: 2 });
  });

  it('montre en petit, sous l’étape d’un outil d’un service, ses arguments en une ligne (#480)', async () => {
    await render(
      <StepList
        steps={[
          searched,
          {
            label: 'a utilisé notes_search · Notes de test',
            state: 'done',
            tool: 'notes_de_test__notes_search',
            detail: 'query : vélo',
          },
        ]}
      />,
    );

    const details = screen.getAllByTestId('step-detail');
    expect(details).toHaveLength(1);
    expect(details[0]).toHaveTextContent('query : vélo');
    expect(details[0]?.props).toMatchObject({ numberOfLines: 1 });
    expect(flatStyle(details[0] ?? screen.getByText('query : vélo')).fontSize).toBeLessThan(
      fontSize.caption,
    );
    expect(screen.getByText('A utilisé notes_search · Notes de test')).toBeOnTheScreen();
  });

  it('écrit la ligne des arguments telle quelle : ni markdown ni lien', async () => {
    const detail = 'q : **gras** [lien](https://exemple.test)';
    await render(<StepList steps={[{ label: 'a utilisé x · S', state: 'done', detail }]} />);

    const line = screen.getByTestId('step-detail');
    expect(line).toHaveTextContent(detail);
    expect(screen.queryByRole('link')).toBeNull();
  });
});
