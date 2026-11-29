import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../src/theme';

/** Luminance relative WCAG 2.x d'une couleur `#RRGGBB`. */
function relativeLuminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`Couleur invalide : ${hex}`);
  const [r, g, b] = match.slice(1).map((channel) => {
    const value = Number.parseInt(channel, 16) / 255;
    return value <= 0.039_28 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [relativeLuminance(foreground), relativeLuminance(background)].sort(
    (a, b) => b - a,
  ) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

describe('calcul du contraste', () => {
  it('donne 21:1 pour le blanc sur le noir et 1:1 pour une couleur sur elle-même', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21);
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21);
    expect(contrastRatio('#A1A1A1', '#A1A1A1')).toBeCloseTo(1);
  });

  it('refuse une couleur mal écrite', () => {
    expect(() => relativeLuminance('#FFF')).toThrow(/invalide/);
  });
});

describe('couleurs du thème (spec §3.2)', () => {
  it('reprend les valeurs de la spec, par rôle', () => {
    expect(colors).toEqual({
      background: '#000000',
      surface: '#0A0A0A',
      userBubble: '#1A1A1A',
      border: '#1A1A1A',
      borderStrong: '#262626',
      text: '#EDEDED',
      textStrong: '#FFFFFF',
      textSecondary: '#A1A1A1',
      accent: '#A78BFA',
      danger: '#F87171',
      success: '#86EFAC',
      successBackground: '#052E16',
      primaryButton: '#FFFFFF',
      onPrimaryButton: '#000000',
    });
  });

  const textColors = ['text', 'textStrong', 'textSecondary', 'danger'] as const;
  const textBackgrounds = ['background', 'surface', 'userBubble'] as const;

  it.each(textColors.flatMap((text) => textBackgrounds.map((bg) => [text, bg] as const)))(
    'le texte %s atteint 4.5:1 sur %s',
    (text, bg) => {
      expect(contrastRatio(colors[text], colors[bg])).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('le texte de succès atteint 4.5:1 sur son fond', () => {
    expect(contrastRatio(colors.success, colors.successBackground)).toBeGreaterThanOrEqual(4.5);
  });

  it('le texte du bouton principal atteint 4.5:1 sur le bouton', () => {
    expect(contrastRatio(colors.onPrimaryButton, colors.primaryButton)).toBeGreaterThanOrEqual(4.5);
  });

  it('l’accent atteint 3:1 sur le fond et sur la surface', () => {
    expect(contrastRatio(colors.accent, colors.background)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(colors.accent, colors.surface)).toBeGreaterThanOrEqual(3);
  });
});

describe('formes, espacements et typographie', () => {
  it('nomme les rayons par usage, de 8 à 14 px (spec §3.2)', () => {
    expect(radii).toEqual({ control: 8, bubble: 10, composer: 12, card: 12, sheet: 14 });
  });

  it('suit une échelle d’espacement de 4 en 4', () => {
    const entries = Object.entries(spacing);
    expect(entries.length).toBeGreaterThan(0);
    for (const [step, value] of entries) {
      expect(value).toBe(Number(step) * 4);
    }
  });

  it('fixe la zone tactile minimale à 44 px', () => {
    expect(MIN_TOUCH).toBe(44);
  });

  it('donne une famille Plus Jakarta Sans par graisse, de 400 à 800', () => {
    expect(fontFamily).toEqual({
      regular: 'PlusJakartaSans_400Regular',
      medium: 'PlusJakartaSans_500Medium',
      semiBold: 'PlusJakartaSans_600SemiBold',
      bold: 'PlusJakartaSans_700Bold',
      extraBold: 'PlusJakartaSans_800ExtraBold',
    });
  });

  it('propose des tailles pour la légende, le corps et le titre, de la plus petite à la plus grande', () => {
    expect(fontSize.caption).toBeLessThan(fontSize.body);
    expect(fontSize.body).toBeLessThan(fontSize.title);
  });
});

describe('jetons figés', () => {
  it.each([
    ['colors', colors],
    ['radii', radii],
    ['spacing', spacing],
    ['fontFamily', fontFamily],
    ['fontSize', fontSize],
  ])('%s ne peut pas être modifié', (_name, tokens) => {
    expect(Object.isFrozen(tokens)).toBe(true);
    expect(() => {
      Object.assign(tokens, { injected: 1 });
    }).toThrow(TypeError);
  });
});
