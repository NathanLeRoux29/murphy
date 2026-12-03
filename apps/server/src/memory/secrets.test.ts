import { describe, expect, it } from 'vitest';
import { findSecret } from './secrets';

/*
 * The keys and tokens below are built from pieces at run time and filled with obvious padding:
 * written out whole, they would look like real ones to the secret scanners of the repository.
 */
const PAD = 'Abcd1234Efgh5678Ijkl9012Mnop3456Qrst';

function key(prefix: string, length = 36): string {
  return `${prefix}${PAD.slice(0, length)}`;
}

describe('findSecret', () => {
  describe('card numbers (Luhn)', () => {
    it.each([
      ['grouped by four', 'Ma carte : 4111 1111 1111 1111'],
      ['in one block', 'Carte bleue 4111111111111111'],
      ['with dashes', 'CB 5555-5555-5555-4444'],
      ['fifteen digits, grouped 4-6-5', 'Amex 3782 822463 10005'],
      ['followed by other digits', 'Carte 4111 1111 1111 1111 exp 12 28'],
      ['after other digits', 'Le 12 4111 1111 1111 1111'],
    ])('refuses a card number %s', (_name, text) => {
      expect(findSecret(text)).toBe('card');
    });

    it.each([
      ['a number failing Luhn', 'Numéro 4111 1111 1111 1112'],
      ['a mobile phone number', 'Son numéro : 06 12 34 56 78'],
      ['an international phone number', 'Joignable au +33 6 12 34 56 78'],
      ['twelve digits', 'Client 1234 5678 9012'],
      ['twenty digits in one block', 'Référence 12345678901234567890'],
    ])('lets %s through', (_name, text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });

  describe('keys and tokens with a known prefix', () => {
    it.each([
      ['an API key in sk-', key('sk-')],
      ['an API key in sk-proj-', key('sk-proj-')],
      ['a Stripe secret key', key('sk_' + 'live_', 24)],
      ['a GitHub token', key('gh' + 'p_')],
      ['a GitHub app token', key('gh' + 's_')],
      ['a fine-grained GitHub token', key('github_' + 'pat_')],
      ['a GitLab token', key('gl' + 'pat-', 20)],
      ['a Slack token', key('xo' + 'xb-', 24)],
      ['an AWS access key', 'AK' + 'IA' + 'ABCDEFGHIJ234567'],
      ['a Google API key', key('AI' + 'za', 35)],
      ['a Hugging Face token', key('hf' + '_', 34)],
      ['an npm token', key('np' + 'm_')],
      ['a Tailscale key', key('tskey-' + 'auth-', 24)],
      ['a JSON web token', `eyJ${PAD.slice(0, 16)}.eyJ${PAD.slice(0, 16)}.${PAD.slice(0, 20)}`],
      ['a private key header', '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----'],
    ])('refuses %s', (_name, token) => {
      expect(findSecret(token)).toBe('key');
      expect(findSecret(`Ma clé : ${token} pour le travail`)).toBe('key');
    });

    it.each([
      ['a word starting like a prefix', 'Fait du ski-alpinisme en hiver'],
      ['a short prefix-like word', 'Aime le groupe sk-8'],
      ['the name of a key type', 'Utilise une clé SSH pour GitHub'],
    ])('lets %s through', (_name, text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });

  describe('long random strings', () => {
    it.each([
      ['letters and digits', 'Wifi Kp7xQ2mZ9vLr4tNw8yHb'],
      ['a hexadecimal hash', 'Empreinte d41d8cd98f00b204e9800998ecf8427e'],
      ['base64 with padding', 'Jeton QWxhZGRpbjpvcGVuIHNlc2FtZQ=='],
    ])('refuses %s', (_name, text) => {
      expect(findSecret(text)).toBe('random');
    });

    it.each([
      ['a long French word', 'Trouve ça anticonstitutionnellement drôle'],
      ['a long word with hyphens and digits', 'Joue à Final-Fantasy-14-Online le soir'],
      ['an identifier with dashes', 'Commande 550e8400-e29b-41d4-a716-446655440000'],
      ['an e-mail address', 'Écrit depuis prenom.nom.travail2024@exemple.org'],
      ['a web address', 'Lit souvent https://exemple.org/articles/2024/cuisine-bretonne'],
      ['a long number', 'Abonné numéro 123456789012345678901234'],
    ])('lets %s through', (_name, text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });

  describe('facts that give a password', () => {
    it.each([
      ['mot de passe :', 'Mot de passe : soleil42'],
      ['mot de passe de … est', 'Son mot de passe Netflix est soleil'],
      ['a word in between and =', 'Mot de passe du wifi = maison'],
      ['mdp', 'mdp: toto'],
      ['password is', 'Password is hunter2'],
      ['passphrase', 'Passphrase : cheval agrafe pile'],
      ['phrase secrète', 'Phrase secrète : le chat dort'],
      ["c'est", "Le mot de passe de la box, c'est bonjour"],
      ['curly apostrophe and accents', 'MOT DE PASSE DE LA BOÎTE, C’EST ÉTÉ'],
    ])('refuses %s', (_name, text) => {
      expect(findSecret(text)).toBe('password');
    });

    it.each([
      ['a password manager', 'Utilise Bitwarden comme gestionnaire de mots de passe'],
      ['a forgotten password', 'A souvent oublié son mot de passe'],
      ['a password manager before a colon', 'Gestionnaire de mots de passe préféré : Bitwarden'],
    ])('lets %s through', (_name, text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });

  describe('facts that give a code', () => {
    it.each([
      ['code :', 'Code : 1234'],
      ['code de la porte', 'Le code de la porte 4512'],
      ['code est', "Le code de l'immeuble est 4512B"],
      ['digicode', 'Digicode 45B12'],
      ['code PIN', 'Code PIN de la carte : 0000'],
      ['PIN alone', 'PIN 9876'],
      ['code followed by a number', 'Le code 2580 du garage'],
      ['code wifi', 'Code wifi : maison-bleue'],
      ['CVV', 'CVV 123'],
      ['cryptogramme', 'Cryptogramme : 456'],
      ['PUK', 'Code PUK 12345678'],
      ['code secret', 'Code secret de la carte 1234'],
      ['an alarm code', "Code de l'alarme : 1998"],
    ])('refuses %s', (_name, text) => {
      expect(findSecret(text)).toBe('code');
    });

    it.each([
      ['coding in TypeScript', 'Code en TypeScript'],
      ['coding since a year', 'Code en Python depuis 2015'],
      ['a postal code', 'Code postal : 38000'],
      ['a postal code with est', 'Son code postal est 74000'],
      ['the highway code', 'Révise le code de la route pour 2027'],
      ['a dress code', 'Le dress code au travail est décontracté'],
      ['a pin as an object', 'Collectionne les pin’s de 1998'],
      ['a pine tree', 'A planté un pin en 2020'],
    ])('lets %s through', (_name, text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });

  describe('ordinary facts', () => {
    it.each([
      'Code en TypeScript',
      'Habite au 12 rue des Lilas',
      'Habite à Annecy depuis 2019',
      'Né le 12/03/1990',
      'Anniversaire le 14 juillet',
      'Son numéro : 06 12 34 56 78',
      'Mesure 1,82 m et chausse du 44',
      'A deux enfants, Léa (8 ans) et Tom (5 ans)',
      'Travaille de 9 h à 17 h 30',
      'Préfère les réponses courtes',
      'Code postal 38000',
      'Code PIN oublié la semaine dernière',
      'Utilise un iPhone 15 et un MacBook Air M2',
      'Vol AF1234 pour Lisbonne le 3 juin',
    ])('lets « %s » through', (text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });
});
