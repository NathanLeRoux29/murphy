interface JestConfigShape {
  transformIgnorePatterns: string[];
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

  it('échoue clairement si le motif de jest-expo change de format', () => {
    jest.doMock('jest-expo/jest-preset', () => ({
      transformIgnorePatterns: ['/node_modules/autre-format/'],
    }));

    expect(loadJestConfig).toThrow(/transformIgnorePatterns.*jest-expo/);
  });
});
