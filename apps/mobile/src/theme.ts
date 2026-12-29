import type { Theme } from 'expo-router';
import { Platform } from 'react-native';

/**
 * Jetons du thème sombre de Murphy (spec §3.2). C'est le seul fichier où une couleur, un rayon
 * ou une police est écrit en dur : les écrans et les composants passent par ces jetons.
 */

export const colors = Object.freeze({
  background: '#000000',
  /** Menu de côté, cartes. */
  surface: '#0A0A0A',
  userBubble: '#1A1A1A',
  border: '#1A1A1A',
  borderStrong: '#262626',
  text: '#EDEDED',
  textStrong: '#FFFFFF',
  textSecondary: '#A1A1A1',
  /** Violet de la mascotte : la seule couleur vive. */
  accent: '#A78BFA',
  /** Fond violet sombre : source mise en évidence, numéro d'une source dans le texte. */
  accentDim: '#2A2140',
  /** Liseré violet d'un bandeau sur `accentDim` (la mise à jour prête, maquette des mises à jour). */
  accentBorder: '#3B2F5C',
  danger: '#F87171',
  /** Texte de succès, posé sur `successBackground`. */
  success: '#86EFAC',
  successBackground: '#052E16',
  /** Bouton principal blanc, texte noir. */
  primaryButton: '#FFFFFF',
  onPrimaryButton: '#000000',
  /** Voile qui assombrit l'écran sous le panneau du bas : noir à 70 %. */
  backdrop: '#000000B3',
  /** Jaune d'attention : jauge de la mémoire presque pleine, et son message, sur `warningBackground`. */
  warning: '#FCD34D',
  warningBackground: '#2A2206',
  /** Fond rouge sombre d'un message de danger (fiche mémoire pleine), écrit en `danger`. */
  dangerBackground: '#2A0F0F',
  /** Texte rose d'une erreur sous le champ de saisie (photo non préparée), sur `dangerBackground`. */
  dangerSoft: '#FCA5A5',
  /** Liseré rouge discret d'une carte de suppression, et de son en-tête (maquette de l'agenda). */
  dangerBorder: '#4A1D1D',
  /** Liseré du bouton « Supprimer » d'une carte de suppression. */
  dangerBorderSoft: '#5A2323',
  /** Rail de la jauge de la mémoire, sous sa partie remplie. */
  gaugeTrack: '#1A1A1A',
  /** Les anneaux autour de Murphy en mains libres (#415), du plus net au plus léger. */
  ringStrong: '#A78BFA99',
  ring: '#A78BFA55',
  ringFaint: '#A78BFA22',
  /** L'anneau calme, quand il réfléchit ou attend. */
  ringCalm: '#FFFFFF14',
  /** Le bouton « Terminer » des mains libres : fond rouge sombre, liseré. */
  endBackground: '#3A1212',
  endBorder: '#5A1D1D',
} as const);

/** Couleurs de la mascotte (spec §3.1), provisoire comme elle. */
export const mascotColors = Object.freeze({
  /** La bulle violette. */
  body: colors.accent,
  /** Yeux et bouche, sombres sur le violet. */
  face: '#2E1065',
  cheek: '#F9A8D4',
  /** Le « z » du dodo, posé sur le fond de l'écran. */
  sleep: colors.textSecondary,
  /** Les accessoires de « travaille » (loupe, livre…) : leur trait clair, posé sur le fond. */
  tool: colors.text,
  /** L'intérieur sombre d'un accessoire (verre, page), qui se détache sur la bulle. */
  toolFill: colors.background,
  /** La bulle de pensée de « reflechit » : trois points gris au-dessus de la bulle (#261). */
  thought: colors.textSecondary,
  /** Le corps du crayon de « ecrit » : un trait clair, comme un accessoire (#261). */
  pencil: colors.text,
  /** Le reflet blanc des grands yeux de « ecoute », en mains libres (#415). */
  shine: colors.textStrong,
} as const);

/**
 * Disques des initiales des sites, sous une réponse qui cite des sources (maquette C de l'étape 3,
 * validée par le propriétaire) : la seule autre couleur vive que le violet, une par numéro de
 * source, avec une lettre noire.
 */
export const sourceColors = Object.freeze({
  discs: Object.freeze([colors.accent, '#86EFAC', '#FCD34D'] as const),
  letter: '#000000',
} as const);

/**
 * Plein écran d'une photo (maquette de l'étape 7, validée par le propriétaire), sur le fond noir :
 * disque de la croix, disque sombre des flèches, posé sur la photo, et points de pagination.
 */
export const photoViewerColors = Object.freeze({
  closeDisc: colors.userBubble,
  /** Noir à 65 % : la flèche blanche se lit sur une photo claire comme sur une sombre. */
  arrowDisc: '#000000A6',
  dot: '#5C5C5C',
  dotCurrent: colors.textStrong,
} as const);

/**
 * La page Entraînement (maquette du 2026-12-13, validée par le propriétaire) : la carte de
 * l'objectif en dégradé du violet sombre au fond des cartes, avec son liseré et le rail de la
 * barre d'avancée, la ligne du jour un peu plus claire que le fond, la tuile sombre des icônes de
 * séance, et l'orange des feux des douleurs (le vert et le rouge sont ceux du succès et du danger).
 */
export const trainingColors = Object.freeze({
  goalBackground: colors.accentDim,
  goalLine: '#3B2F5C',
  todayRow: '#120E1F',
  typeTile: colors.userBubble,
  goalGradientEnd: colors.surface,
  painOrange: '#F59E0B',
  painOrangeBackground: '#2A1C05',
  /** Une semaine à venir dans la frise du programme (#472) : blanc à 12 %. */
  timelineUpcoming: '#FFFFFF1F',
} as const);

/**
 * La voix (maquette du 2026-12-19, validée par le propriétaire) : le fond du haut-parleur d'une
 * réponse pendant sa lecture, et du choix de la voix retenue dans Réglages › Voix, le même violet
 * très sombre que la ligne du jour de l'entraînement.
 */
export const voiceColors = Object.freeze({
  speakingBackground: trainingColors.todayRow,
} as const);

/**
 * Le carnet de recettes (maquette du 2026-12-29, validée par le propriétaire) : les étoiles en
 * jaune et leur creux gris, le fond d'un plat sans photo, et la pastille « Ta photo » posée sur la
 * photo du plat (noir à 67 %, lisible sur une photo claire comme sombre).
 */
export const recipeColors = Object.freeze({
  star: colors.warning,
  starEmpty: '#5C5C5C',
  noPhoto: colors.userBubble,
  photoPill: '#000000AA',
} as const);

export const radii = Object.freeze({
  /** Boutons et champs. */
  control: 8,
  /** Grille des photos d'un message, dans sa bulle. */
  photo: 8,
  bubble: 10,
  /** Barre de saisie. */
  composer: 12,
  card: 12,
  /** Menu de côté. */
  drawer: 14,
  /** Panneau du bas. */
  sheet: 14,
} as const);

/** Échelle d'espacement de 4 en 4 : `spacing[n]` vaut `n × 4` px. */
export const spacing = Object.freeze({
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  12: 48,
} as const);

/** Noms des polices chargées par le layout racine, une par graisse. */
export const fontFamily = Object.freeze({
  regular: 'PlusJakartaSans_400Regular',
  medium: 'PlusJakartaSans_500Medium',
  semiBold: 'PlusJakartaSans_600SemiBold',
  bold: 'PlusJakartaSans_700Bold',
  extraBold: 'PlusJakartaSans_800ExtraBold',
  /** Police à chasse fixe du système, pour le code : rien à charger. */
  mono: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
} as const);

export const fontSize = Object.freeze({
  caption: 13,
  body: 16,
  /** Le titre des barres du haut, comme dans les maquettes (20 px, gras). */
  heading: 20,
  title: 22,
} as const);

/** Taille minimale d'une zone tactile, en px. */
export const MIN_TOUCH = 44;

/**
 * Épaisseur du trait des icônes Lucide (issue #273) : celle des maquettes, en unités de la grille
 * de 24 de Lucide. La couleur est celle du composant qui pose l'icône, jamais écrite ici.
 */
export const ICON_STROKE = 2;

/** Tailles des icônes Lucide, en px : celle qu'avait le dessin qu'elles remplacent. */
export const iconSize = Object.freeze({
  /** Croix de retrait sur une vignette de photo. */
  overlay: 10,
  /** Bulle de la source « discussion », dans la pilule des sources. */
  pill: 11,
  /** Bulle de la source « discussion », sur une ligne de la liste des sources. */
  row: 13,
  /** État d'une étape d'outil, coche et interdit des lignes d'action pliées. */
  step: 14,
  /** En-tête d'une carte, marque-page, croix du plein écran, chevron d'une ligne. */
  small: 16,
  /** Icônes des entrées du menu de côté (maquette de l'étape 6). */
  menu: 18,
  /** Icônes des boutons d'en-tête (menu, retour), maquette de l'étape 6. */
  header: 20,
  /** Boutons de la barre de saisie. */
  medium: 22,
  /** Flèches du plein écran d'une photo. */
  large: 28,
} as const);

/** Écart entre l'icône et le texte d'une entrée du menu de côté, en px (maquette de l'étape 6). */
export const MENU_ICON_GAP = 10;

/**
 * Thème de React Navigation, fait des jetons. Sans lui, le conteneur des piles d'écrans reste gris clair.
 * La graisse est portée par le nom de la police : `fontWeight: 'normal'` évite qu'Android la grossisse encore.
 */
export const navigationTheme: Theme = Object.freeze({
  dark: true,
  colors: Object.freeze({
    primary: colors.accent,
    background: colors.background,
    card: colors.background,
    text: colors.textStrong,
    border: colors.border,
    notification: colors.danger,
  }),
  fonts: Object.freeze({
    regular: Object.freeze({ fontFamily: fontFamily.regular, fontWeight: 'normal' }),
    medium: Object.freeze({ fontFamily: fontFamily.medium, fontWeight: 'normal' }),
    bold: Object.freeze({ fontFamily: fontFamily.semiBold, fontWeight: 'normal' }),
    heavy: Object.freeze({ fontFamily: fontFamily.bold, fontWeight: 'normal' }),
  }),
} as const);

/**
 * Ce qui se pose sur une photo (croix de retrait, voile et roue d'attente), dans la barre de saisie
 * comme dans une bulle (maquette de l'étape 7, validée par le propriétaire).
 */
export const photoOverlayColors = Object.freeze({
  /** Disque de la croix « Retirer » : noir à 85 %, lisible sur une photo claire comme sombre. */
  removeDisc: '#000000D9',
  /** Liseré du disque : blanc à 50 %. */
  removeBorder: '#FFFFFF80',
  removeCross: colors.textStrong,
  /** Voile sombre (55 %) sous la roue d'une photo en cours de préparation ou d'envoi. */
  veil: '#0000008C',
  spinner: colors.textStrong,
} as const);

/**
 * A document card in a bubble (documents mockup, approved by the owner), touched or downloading:
 * a background a little lighter than the cards', and a purple border.
 */
export const documentCardColors = Object.freeze({
  pressed: '#141414',
  pressedBorder: trainingColors.goalLine,
} as const);

/** Options d'en-tête communes aux navigateurs (pile d'écrans, menu de côté). */
export const headerScreenOptions = Object.freeze({
  headerStyle: Object.freeze({ backgroundColor: colors.background }),
  headerTintColor: colors.textStrong,
  headerTitleStyle: Object.freeze({ fontFamily: fontFamily.semiBold }),
} as const);

/**
 * La fiche d'exercice (#329, maquette de l'entraînement, section 2) : les dessins d'Everkinetic
 * repeints à l'encre claire sur un cadre un peu plus clair que le fond, pour que le personnage s'en
 * détache, et le liseré du cadre jaune du conseil lié à une douleur (posé sur `warningBackground`,
 * écrit en `warning`).
 */
export const exerciseColors = Object.freeze({
  frame: colors.userBubble,
  ink: colors.text,
  tipBorder: '#4A3A0A',
} as const);

/**
 * Réglages › Services (#479, maquette MCP, parties 3 et 6): the borders of the badges of a tool
 * (green « Lecture seule annoncée », yellow « Description changée », violet « Nouvel outil »), the
 * yellow wash under the new description of « Avant / Maintenant ».
 */
export const serviceColors = Object.freeze({
  readOnlyBorder: '#14532D',
  changedBorder: '#4A3B0A',
  newBorder: trainingColors.goalLine,
  inserted: '#4A3B0A55',
} as const);
