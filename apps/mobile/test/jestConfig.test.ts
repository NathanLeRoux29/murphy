interface JestConfigShape {
  transformIgnorePatterns: string[];
  moduleNameMapper?: Record<string, string>;
  fakeTimers?: { doNotFake?: string[] };
  setupFiles?: string[];
}

function loadJestConfig(): JestConfigShape {
  let config: JestConfigShape | undefined;
  jest.isolateModules(() => {
    config = jest.requireActual<JestConfigShape>('../jest.config.js');
  });
  if (!config) throw new Error('jest.config.js non chargé');
  return config;
}

describe('jest.config.js', () => {
  afterEach(() => {
    jest.dontMock('jest-expo/jest-preset');
  });

  it('ajoute FlashList au motif par défaut de jest-expo sans retirer les autres', () => {
    const defaults =
      jest.requireActual<JestConfigShape>('jest-expo/jest-preset').transformIgnorePatterns;

    const config = loadJestConfig();

    expect(config.transformIgnorePatterns).toHaveLength(defaults.length);
    expect(config.transformIgnorePatterns[0]).toContain('(?!(@shopify/flash-list|');
    expect(config.transformIgnorePatterns.slice(1)).toEqual(defaults.slice(1));
  });

  it.each([
    'marked/lib/marked.esm.js',
    'github-slugger/index.js',
    'html-entities/dist/esm/index.js',
    'svg-parser/dist/svg-parser.esm.js',
    '@jsamr/counter-style/lib/index.js',
    '@jsamr/react-native-li/lib/index.js',
  ])('transforme %s, publié en modules ES, que react-native-marked importe', (file) => {
    const [pattern = ''] = loadJestConfig().transformIgnorePatterns;
    const pnpmPath = `/repo/node_modules/.pnpm/x@1.0.0/node_modules/${file}`;

    expect(new RegExp(pattern).test(pnpmPath)).toBe(false);
  });

  it('laisse les microtâches réelles sous les fausses minuteries de renderRouter', () => {
    // renderRouter installe une nouvelle horloge à chaque test : des microtâches mises sur
    // l'horloge d'un test précédent ne seraient jamais exécutées, et la lecture des flux simulés
    // resterait bloquée à partir du deuxième test d'un fichier.
    expect(loadJestConfig().fakeTimers?.doNotFake).toEqual(
      expect.arrayContaining(['nextTick', 'queueMicrotask']),
    );
  });

  it('remplace les modules natifs des notifications et des tâches par leurs doublures', () => {
    const config = loadJestConfig();

    expect(config.moduleNameMapper?.['^expo-notifications$']).toBe(
      '<rootDir>/test/expoNotificationsStandIn.ts',
    );
    expect(config.moduleNameMapper?.['^expo-task-manager$']).toBe(
      '<rootDir>/test/expoTaskManagerStandIn.ts',
    );
    expect(config.moduleNameMapper?.['^expo-background-task$']).toBe(
      '<rootDir>/test/expoBackgroundTaskStandIn.ts',
    );
  });

  it('remplace le micro et le lecteur d’expo-audio par leur doublure', () => {
    expect(loadJestConfig().moduleNameMapper?.['^expo-audio$']).toBe(
      '<rootDir>/test/expoAudioStandIn.ts',
    );
  });

  it('remplace le navigateur d’expo-web-browser par sa doublure', () => {
    expect(loadJestConfig().moduleNameMapper?.['^expo-web-browser$']).toBe(
      '<rootDir>/test/expoWebBrowserStandIn.ts',
    );
  });

  it('remplace le panneau animé du menu de côté par sa doublure, et lui seul', () => {
    // Les doublures des modules natifs se posent par moduleNameMapper : pas besoin de les
    // charger d'avance.
    expect(loadJestConfig().setupFiles).toEqual(['<rootDir>/test/drawerLayoutStandIn.tsx']);
  });

  it('laisse les autres paquets non transformés', () => {
    const [pattern = ''] = loadJestConfig().transformIgnorePatterns;

    expect(
      new RegExp(pattern).test('/repo/node_modules/.pnpm/x@1.0.0/node_modules/lodash/index.js'),
    ).toBe(true);
  });

  it('échoue clairement si le motif de jest-expo change de format', () => {
    jest.doMock('jest-expo/jest-preset', () => ({
      transformIgnorePatterns: ['/node_modules/autre-format/'],
    }));

    expect(loadJestConfig).toThrow(/transformIgnorePatterns.*jest-expo/);
  });
});
