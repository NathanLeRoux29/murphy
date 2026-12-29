import { Platform } from 'react-native';

import {
  colors,
  photoOverlayColors,
  fontFamily,
  fontSize,
  headerScreenOptions,
  mascotColors,
  MIN_TOUCH,
  navigationTheme,
  photoViewerColors,
  radii,
  recipeColors,
  sourceColors,
  spacing,
  trainingColors,
} from '../src/theme';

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
      accentDim: '#2A2140',
      accentBorder: '#3B2F5C',
      danger: '#F87171',
      success: '#86EFAC',
      successBackground: '#052E16',
      primaryButton: '#FFFFFF',
      onPrimaryButton: '#000000',
      backdrop: '#000000B3',
      warning: '#FCD34D',
      warningBackground: '#2A2206',
      dangerBackground: '#2A0F0F',
      dangerSoft: '#FCA5A5',
      /** Liseré rouge discret d'une carte de suppression (maquette de l'agenda). */
      dangerBorder: '#4A1D1D',
      /** Liseré du bouton « Supprimer » d'une carte de suppression. */
      dangerBorderSoft: '#5A2323',
      gaugeTrack: '#1A1A1A',
      ringStrong: '#A78BFA99',
      ring: '#A78BFA55',
      ringFaint: '#A78BFA22',
      ringCalm: '#FFFFFF14',
      endBackground: '#3A1212',
      endBorder: '#5A1D1D',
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

  it('l’accent, le texte et le texte secondaire atteignent 4.5:1 sur le fond violet sombre', () => {
    for (const text of [colors.accent, colors.text, colors.textSecondary]) {
      expect(contrastRatio(text, colors.accentDim)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('les messages d’attention et de danger atteignent 4.5:1 sur leur fond sombre', () => {
    expect(contrastRatio(colors.warning, colors.warningBackground)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.danger, colors.dangerBackground)).toBeGreaterThanOrEqual(4.5);
  });

  it('la jauge, violette, jaune ou rouge, se voit sur son rail (3:1)', () => {
    for (const fill of [colors.accent, colors.warning, colors.danger]) {
      expect(contrastRatio(fill, colors.gaugeTrack)).toBeGreaterThanOrEqual(3);
    }
  });

  it('l’accent atteint 3:1 sur le fond et sur la surface', () => {
    expect(contrastRatio(colors.accent, colors.background)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(colors.accent, colors.surface)).toBeGreaterThanOrEqual(3);
  });
});

describe('couleurs de la page Entraînement (maquette du 2026-12-13)', () => {
  it('reprend la maquette : carte de l’objectif violette, ligne du jour sombre', () => {
    expect(trainingColors).toEqual({
      goalBackground: '#2A2140',
      goalLine: '#3B2F5C',
      todayRow: '#120E1F',
      typeTile: '#1A1A1A',
      goalGradientEnd: '#0A0A0A',
      painOrange: '#F59E0B',
      painOrangeBackground: '#2A1C05',
      timelineUpcoming: '#FFFFFF1F',
    });
  });

  it('le dégradé de l’objectif finit sur le fond des cartes, ses textes lisibles jusqu’au bout', () => {
    expect(trainingColors.goalGradientEnd).toBe(colors.surface);
    expect(contrastRatio(colors.textSecondary, trainingColors.goalGradientEnd)).toBeGreaterThan(
      4.5,
    );
  });

  it('les feux des douleurs se lisent sur leur fond : vert, orange et rouge', () => {
    expect(contrastRatio(colors.success, colors.successBackground)).toBeGreaterThan(4.5);
    expect(
      contrastRatio(trainingColors.painOrange, trainingColors.painOrangeBackground),
    ).toBeGreaterThan(4.5);
    expect(contrastRatio(colors.danger, colors.dangerBackground)).toBeGreaterThan(4.5);
    // La courbe orange se voit sur la carte.
    expect(contrastRatio(trainingColors.painOrange, colors.surface)).toBeGreaterThanOrEqual(3);
  });

  it('l’objectif se lit sur sa carte, et la barre d’avancée sur son rail', () => {
    expect(contrastRatio(colors.textStrong, trainingColors.goalBackground)).toBeGreaterThan(4.5);
    expect(contrastRatio(colors.textSecondary, trainingColors.goalBackground)).toBeGreaterThan(4.5);
    expect(contrastRatio(colors.accent, trainingColors.goalLine)).toBeGreaterThanOrEqual(3);
  });

  it('la ligne du jour garde ses textes lisibles', () => {
    expect(contrastRatio(colors.textSecondary, trainingColors.todayRow)).toBeGreaterThan(4.5);
    expect(contrastRatio(colors.accent, trainingColors.typeTile)).toBeGreaterThan(4.5);
  });
});

describe('couleurs du plein écran des photos (maquette du 2026-12-05)', () => {
  it('reprend la maquette : disques de la croix et des flèches, points gris et point blanc', () => {
    expect(photoViewerColors).toEqual({
      closeDisc: '#1A1A1A',
      arrowDisc: '#000000A6',
      dot: '#5C5C5C',
      dotCurrent: '#FFFFFF',
    });
  });

  it('les points se voient sur le fond noir (3:1), le point courant se distingue des autres', () => {
    expect(contrastRatio(photoViewerColors.dot, colors.background)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(photoViewerColors.dotCurrent, photoViewerColors.dot)).toBeGreaterThan(3);
  });
});

describe('couleurs du carnet de recettes (maquette du 2026-12-29)', () => {
  it('reprend la maquette : étoiles jaunes, creux gris, plat sans photo, pastille sur la photo', () => {
    expect(recipeColors).toEqual({
      star: '#FCD34D',
      starEmpty: '#5C5C5C',
      noPhoto: '#1A1A1A',
      photoPill: '#000000AA',
    });
  });

  it('les étoiles, pleines comme creuses, se voient sur le fond noir (3:1)', () => {
    expect(contrastRatio(recipeColors.star, colors.background)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(recipeColors.starEmpty, colors.background)).toBeGreaterThanOrEqual(3);
  });
});

describe('couleurs de la mascotte (spec §3.1)', () => {
  it('donne une bulle violette, un visage sombre et des joues roses', () => {
    expect(mascotColors).toEqual({
      body: '#A78BFA',
      face: '#2E1065',
      cheek: '#F9A8D4',
      sleep: '#A1A1A1',
      tool: '#EDEDED',
      toolFill: '#000000',
      thought: '#A1A1A1',
      shine: '#FFFFFF',
      pencil: '#EDEDED',
    });
  });

  it('dessine les accessoires de « travaille » avec les couleurs du texte et du fond', () => {
    expect(mascotColors.tool).toBe(colors.text);
    expect(mascotColors.toolFill).toBe(colors.background);
  });

  it('un accessoire se voit sur le fond, et son intérieur sombre sur la bulle (3:1)', () => {
    expect(contrastRatio(mascotColors.tool, colors.background)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(mascotColors.tool, colors.surface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(mascotColors.toolFill, mascotColors.body)).toBeGreaterThanOrEqual(3);
  });

  it('reprend le violet de l’accent pour la bulle', () => {
    expect(mascotColors.body).toBe(colors.accent);
  });

  it('le visage se voit sur la bulle (3:1, élément graphique)', () => {
    expect(contrastRatio(mascotColors.face, mascotColors.body)).toBeGreaterThanOrEqual(3);
  });

  it('le « z » du dodo se voit sur le fond et sur la surface (3:1)', () => {
    expect(contrastRatio(mascotColors.sleep, colors.background)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(mascotColors.sleep, colors.surface)).toBeGreaterThanOrEqual(3);
  });
});

describe('couleurs des sources (maquette C de l’étape 3)', () => {
  it('donne aux initiales des sites un disque violet, vert ou jaune, et une lettre noire', () => {
    expect(sourceColors).toEqual({
      discs: ['#A78BFA', '#86EFAC', '#FCD34D'],
      letter: '#000000',
    });
    expect(sourceColors.discs[0]).toBe(colors.accent);
  });

  it.each(['#A78BFA', '#86EFAC', '#FCD34D'])('la lettre atteint 4.5:1 sur le disque %s', (disc) => {
    expect(contrastRatio(sourceColors.letter, disc)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('formes, espacements et typographie', () => {
  it('nomme les rayons par usage, de 8 à 14 px (spec §3.2)', () => {
    expect(radii).toEqual({
      control: 8,
      photo: 8,
      bubble: 10,
      composer: 12,
      card: 12,
      drawer: 14,
      sheet: 14,
    });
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

  it('donne une famille Plus Jakarta Sans par graisse, de 400 à 800, et une police à chasse fixe', () => {
    expect(fontFamily).toEqual({
      regular: 'PlusJakartaSans_400Regular',
      medium: 'PlusJakartaSans_500Medium',
      semiBold: 'PlusJakartaSans_600SemiBold',
      bold: 'PlusJakartaSans_700Bold',
      extraBold: 'PlusJakartaSans_800ExtraBold',
      // Police du système, toujours présente : rien à charger pour les blocs de code.
      mono: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    });
  });

  it('propose des tailles pour la légende, le corps et le titre', () => {
    // Le « heading » des barres du haut des maquettes s'ajoute à l'échelle.
    expect(fontSize).toEqual({ caption: 13, body: 16, heading: 20, title: 22 });
  });
});

describe('navigation', () => {
  it('donne à React Navigation un thème sombre fait des jetons, sans graisse ajoutée aux polices', () => {
    expect(navigationTheme).toEqual({
      dark: true,
      colors: {
        primary: '#A78BFA',
        background: '#000000',
        card: '#000000',
        text: '#FFFFFF',
        border: '#1A1A1A',
        notification: '#F87171',
      },
      fonts: {
        regular: { fontFamily: 'PlusJakartaSans_400Regular', fontWeight: 'normal' },
        medium: { fontFamily: 'PlusJakartaSans_500Medium', fontWeight: 'normal' },
        bold: { fontFamily: 'PlusJakartaSans_600SemiBold', fontWeight: 'normal' },
        heavy: { fontFamily: 'PlusJakartaSans_700Bold', fontWeight: 'normal' },
      },
    });
  });

  it('donne aux en-têtes un fond noir, un texte blanc et la police semi-grasse', () => {
    expect(headerScreenOptions).toEqual({
      headerStyle: { backgroundColor: '#000000' },
      headerTintColor: '#FFFFFF',
      headerTitleStyle: { fontFamily: 'PlusJakartaSans_600SemiBold' },
    });
  });
});

describe('jetons figés', () => {
  it.each([
    ['colors', colors],
    ['mascotColors', mascotColors],
    ['sourceColors', sourceColors],
    ['sourceColors.discs', sourceColors.discs],
    ['radii', radii],
    ['spacing', spacing],
    ['fontFamily', fontFamily],
    ['fontSize', fontSize],
    ['navigationTheme', navigationTheme],
    ['navigationTheme.colors', navigationTheme.colors],
    ['navigationTheme.fonts', navigationTheme.fonts],
    ['navigationTheme.fonts.regular', navigationTheme.fonts.regular],
    ['navigationTheme.fonts.medium', navigationTheme.fonts.medium],
    ['navigationTheme.fonts.bold', navigationTheme.fonts.bold],
    ['navigationTheme.fonts.heavy', navigationTheme.fonts.heavy],
    ['headerScreenOptions', headerScreenOptions],
    ['headerScreenOptions.headerStyle', headerScreenOptions.headerStyle],
    ['headerScreenOptions.headerTitleStyle', headerScreenOptions.headerTitleStyle],
  ])('%s ne peut pas être modifié', (_name, tokens) => {
    expect(Object.isFrozen(tokens)).toBe(true);
    expect(() => {
      Object.assign(tokens, { injected: 1 });
    }).toThrow(TypeError);
  });
});

describe('photos en attente dans la barre de saisie (maquette de l’étape 7)', () => {
  it('donne une croix blanche sur un disque noir à 85 % au liseré clair, et une roue sur un voile', () => {
    expect(photoOverlayColors).toEqual({
      removeDisc: '#000000D9',
      removeBorder: '#FFFFFF80',
      removeCross: colors.textStrong,
      veil: '#0000008C',
      spinner: colors.textStrong,
    });
    expect(Object.isFrozen(photoOverlayColors)).toBe(true);
  });

  it('l’erreur rose sous le champ atteint 4.5:1 sur son fond sombre', () => {
    expect(contrastRatio(colors.dangerSoft, colors.dangerBackground)).toBeGreaterThanOrEqual(4.5);
  });
});
