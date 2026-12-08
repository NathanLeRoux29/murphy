// Ce test compile une source sous Node, comme Metro : les types Node ne sont chargés qu'ici.
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { render, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';

import type { AssistantMessageProps } from '../../src/components/AssistantMessage';

/**
 * Jest transforms the sources without the React Compiler (babel-jest does not announce
 * `supportsReactCompiler`), while the app enables it (`experiments.reactCompiler`). This test
 * compiles `AssistantMessage.tsx` with babel-preset-expo as Metro does, compiler included, then
 * renders the compiled module: what runs on the phone.
 */
const componentsDir = path.join(__dirname, '..', '..', 'src', 'components');
const sourceFile = path.join(componentsDir, 'AssistantMessage.tsx');

/** The part of @babel/core used here (the package is babel-preset-expo's, not the app's). */
interface Babel {
  transformSync(code: string, options: Record<string, unknown>): { code?: string | null } | null;
}

type ModuleFactory = (
  require: (specifier: string) => unknown,
  module: object,
  exports: object,
) => void;

function compileForPhone(): string {
  const fromExpo = createRequire(require.resolve('expo/package.json'));
  const presetPath = fromExpo.resolve('babel-preset-expo');
  const babel = createRequire(presetPath)('@babel/core') as Babel;
  const result = babel.transformSync(readFileSync(sourceFile, 'utf8'), {
    filename: sourceFile,
    babelrc: false,
    configFile: false,
    presets: [presetPath],
    caller: {
      name: 'metro',
      bundler: 'metro',
      platform: 'android',
      supportsReactCompiler: true,
      isDev: false,
    },
  });
  if (result?.code == null) throw new Error('Compilation vide');
  return result.code;
}

/** Runs the compiled CommonJS module; its relative imports resolve from `src/components`. */
function loadCompiled(code: string): ComponentType<AssistantMessageProps> {
  const module = { exports: {} as { AssistantMessage?: ComponentType<AssistantMessageProps> } };
  const load = (specifier: string): unknown =>
    specifier.startsWith('.')
      ? jest.requireActual(path.join(componentsDir, specifier))
      : jest.requireActual(specifier);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- code compiled from our own source.
  const factory = new Function('require', 'module', 'exports', code) as ModuleFactory;
  factory(load, module, module.exports);
  const component = module.exports.AssistantMessage;
  if (component === undefined) throw new Error('AssistantMessage absent du module compilé');
  return component;
}

describe('AssistantMessage compilé par le React Compiler', () => {
  const code = compileForPhone();

  it('est bien optimisé par le compilateur', () => {
    expect(code).toContain('react/compiler-runtime');
  });

  // Le test charge le module compilé et le rend deux fois : sous couverture, quand les
  // travailleurs de Jest se partagent la machine, les cinq secondes par défaut peuvent manquer.
  it('recrée le renderer quand le texte change : le texte suit et les éléments déjà rendus restent', async () => {
    const Compiled = loadCompiled(code);
    const onCopy = jest.fn();
    await render(<Compiled content={'Premier.\n\nSec'} status="streaming" onCopy={onCopy} />);
    const first = screen.getByText('Premier.');

    await screen.rerender(
      <Compiled content={'Premier.\n\nSecond.'} status="streaming" onCopy={onCopy} />,
    );

    expect(screen.getByText('Second.')).toBeOnTheScreen();
    expect(screen.queryByText('Sec')).toBeNull();
    // Un renderer gardé d'un rendu à l'autre continuerait ses clés : « Premier. » serait recréé.
    expect(screen.getByText('Premier.')).toBe(first);
  }, 30_000);

  it('ne recrée rien quand seul le statut change', async () => {
    const Compiled = loadCompiled(code);
    const onCopy = jest.fn();
    await render(<Compiled content="Bonjour." status="streaming" onCopy={onCopy} />);
    const text = screen.getByText('Bonjour.');

    await screen.rerender(<Compiled content="Bonjour." status="complete" onCopy={onCopy} />);

    expect(screen.getByText('Bonjour.')).toBe(text);
  });
});
