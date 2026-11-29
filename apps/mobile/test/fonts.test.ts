import { fontMap } from '../src/fonts';
import { fontFamily } from '../src/theme';

jest.mock('@expo-google-fonts/plus-jakarta-sans/400Regular', () => ({
  PlusJakartaSans_400Regular: 'ttf-400',
}));
jest.mock('@expo-google-fonts/plus-jakarta-sans/500Medium', () => ({
  PlusJakartaSans_500Medium: 'ttf-500',
}));
jest.mock('@expo-google-fonts/plus-jakarta-sans/600SemiBold', () => ({
  PlusJakartaSans_600SemiBold: 'ttf-600',
}));
jest.mock('@expo-google-fonts/plus-jakarta-sans/700Bold', () => ({
  PlusJakartaSans_700Bold: 'ttf-700',
}));
jest.mock('@expo-google-fonts/plus-jakarta-sans/800ExtraBold', () => ({
  PlusJakartaSans_800ExtraBold: 'ttf-800',
}));

describe('polices à charger', () => {
  it('associe chaque nom de police du thème au fichier de sa graisse, et rien d’autre', () => {
    expect(fontMap).toEqual({
      [fontFamily.regular]: 'ttf-400',
      [fontFamily.medium]: 'ttf-500',
      [fontFamily.semiBold]: 'ttf-600',
      [fontFamily.bold]: 'ttf-700',
      [fontFamily.extraBold]: 'ttf-800',
    });
  });

  it('ne peut pas être modifié', () => {
    expect(Object.isFrozen(fontMap)).toBe(true);
  });
});
