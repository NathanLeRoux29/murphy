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

/** The text in full-width characters, as some keyboards type them: `1` becomes `\uff11`. */
function fullWidth(text: string): string {
  return text.replace(/[!-~]/g, (character) =>
    String.fromCodePoint((character.codePointAt(0) ?? 0) + 0xfee0),
  );
}

const NO_BREAK_SPACE = '\u00a0';
const NARROW_NO_BREAK_SPACE = '\u202f';
const RIGHT_QUOTE = '\u2019';

describe('findSecret', () => {
  describe('card numbers (Luhn)', () => {
    it.each([
      ['grouped by four', 'Ma carte : 4111 1111 1111 1111'],
      ['in one block', 'Carte bleue 4111111111111111'],
      ['with dashes', 'CB 5555-5555-5555-4444'],
      ['fifteen digits, grouped 4-6-5', 'Amex 3782 822463 10005'],
      ['followed by other digits', 'Carte 4111 1111 1111 1111 exp 12 28'],
      ['after other digits', 'Le 12 4111 1111 1111 1111'],
      ['with dots', 'Carte 4111.1111.1111.1111'],
      ['with slashes', 'Carte 4111/1111/1111/1111'],
      ['with no-break spaces', ['Carte 4111', '1111', '1111', '1111'].join(NO_BREAK_SPACE)],
      [
        'with narrow no-break spaces',
        ['Carte 4111', '1111', '1111', '1111'].join(NARROW_NO_BREAK_SPACE),
      ],
      ['in full-width digits', fullWidth('4111 1111 1111 1111')],
      ['after a SIREN followed by another number', 'SIREN 12 et carte 4111 1111 1111 1111'],
      ['in another sentence than a SIRET', 'Mon SIRET. Ma carte : 4111 1111 1111 1111'],
    ])('refuses a card number %s', (_name, text) => {
      expect(findSecret(text)).toBe('card');
    });

    it.each([
      ['a number failing Luhn', 'Numéro 4111 1111 1111 1112'],
      ['a mobile phone number', 'Son numéro : 06 12 34 56 78'],
      ['a phone number with dots', 'Son numéro : 06.12.34.56.78'],
      ['an international phone number', 'Joignable au +33 6 12 34 56 78'],
      ['twelve digits', 'Client 1234 5678 9012'],
      ['twenty digits in one block', 'Référence 12345678901234567890'],
      ['a date', 'Né le 12/03/1990'],
      ['a SIRET number', 'SIRET 732 829 320 00074'],
      ['a SIREN number after a colon', 'SIREN : 732 829 320 00074'],
      ['a SIRET number a few words later', 'SIRET de son entreprise : 732 829 320 00074'],
      ['a SIRET number after « est »', 'Son SIRET est 732 829 320 00074'],
    ])('lets %s through', (_name, text) => {
      expect(findSecret(text)).toBeUndefined();
    });

    // Each of these would pass the Luhn checksum if its numbers were welded into one.
    it.each([
      ['two phone numbers', 'Tél : 07 46 76 70 81 / 04 42 81 60 37'],
      ['two phone numbers', 'Tél : 01 64 27 04 11 / 04 53 08 30 11'],
      ['two phone numbers', 'Tél : 05 54 07 72 15 / 02 80 80 74 07'],
      ['two phone numbers', 'Tél : 05 74 50 06 28 / 01 71 17 37 53'],
      ['two phone numbers with dots', '05.35.06.98.57 - 03.89.00.61.05'],
      ['two phone numbers with dots', '02.69.15.73.39 - 05.87.23.13.74'],
      ['two phone numbers with dots', '05.81.24.47.12 - 05.91.08.72.07'],
      ['opening hours', 'Ouvert 9.30-12.30 / 14.00-18.00'],
      ['opening hours', 'Ouvert 10.30-12.00 / 15.00-19.45'],
      ['opening hours', 'Ouvert 9.45-13.45 / 14.00-20.00'],
      ['opening hours', 'Ouvert 10.15-11.15 / 13.45-18.45'],
      ['two dates', 'Du 12/03/1990 - 15/06/2024'],
      ['two dates', 'Du 20/11/1956 - 15/11/2021'],
      ['two dates', 'Du 05/11/1982 - 12/10/1996'],
      ['two dates', 'Du 17/01/1976 - 17/06/1968'],
    ])('lets %s through: « %s »', (_name, text) => {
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
      ['a key in full-width characters', fullWidth(key('gh' + 'p_'))],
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

  describe('keys, tokens, licences and wifi given with a value', () => {
    it.each([
      ['an API key', 'Sa clé API est a8f3k29dk3l2m4n5'],
      ['a licence key', 'Clé de licence : 1a2b-3c4d-5e6f'],
      ['a wifi', 'Le wifi de la maison : soleil42'],
      ['a token', 'Token GitHub = abc123def'],
      ['a jeton', "Le jeton d'accès c'est x9y8z7"],
      ['a licence', 'Licence Windows : ABCD-1234'],
      ['a long number as a key', 'Clé du coffre : 48213377'],
      ['a wi-fi', 'Wi-Fi du bureau : bureau2024'],
    ])('refuses %s', (_name, text) => {
      expect(findSecret(text)).toBe('key');
    });

    it.each([
      ['a key without a value', 'A perdu la clé de la cave'],
      ['a wifi without a digit', 'Le wifi de la maison est lent'],
      ['a wifi problem with a number', 'Le wifi coupe 2 fois par jour'],
      ['a key put away', 'La clé est sous le pot de fleurs'],
      ['a wifi speed', 'Wifi : 100 Mb/s'],
      ['a wifi subscription', 'Abonnement wifi : 29,99 € par mois'],
      ['a wifi in 4G', 'Le wifi est 4G'],
      ['a law degree', 'Licence de droit : 2012'],
      ['a judo licence', 'Licence de judo : 2e dan'],
      ['an Office licence', 'La licence Office est 2021'],
      ['a USB key', 'Ma clé USB : 64 Go'],
      ['sets of keys', 'Clés : 2 jeux chez la voisine'],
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
      ['curly apostrophe and accents', `MOT DE PASSE DE LA BOÎTE, C${RIGHT_QUOTE}EST ÉTÉ`],
      ['mot-de-passe', 'Mot-de-passe : soleil'],
      ['several spaces between the words', 'Mot  de   passe : soleil'],
      ['no-break spaces between the words', `Mot${NO_BREAK_SPACE}de passe : soleil`],
      ['passcode', 'Passcode : 4821'],
      ["password's", "My password's hunter2"],
      ['a value without a colon', 'Mot de passe wifi hunter2'],
      ['a number right after', 'Mot de passe 4821'],
      ['many words before the value', 'Le mot de passe du compte de la box internet est soleil'],
      ['full-width characters', fullWidth('password: hunter2')],
      ['a value with a digit', 'Le mot de passe est soleil42'],
      ['a value with a symbol and mixed case', 'mdp : Chaton!2024'],
      ['a value with a symbol', 'Mot de passe : chat#noir'],
      ['a value in mixed case', 'Mot de passe : soLEil'],
      ['a value of four digits', 'Mot de passe : 1234'],
    ])('refuses %s', (_name, text) => {
      expect(findSecret(text)).toBe('password');
    });

    it.each([
      ['a password manager', 'Utilise Bitwarden comme gestionnaire de mots de passe'],
      ['a forgotten password', 'A souvent oublié son mot de passe'],
      ['a password manager before a colon', 'Gestionnaire de mots de passe préféré : Bitwarden'],
      ['a password changed a year', 'A changé son mot de passe en 2023'],
      ['a forgotten password, with « est »', 'Son mot de passe est oublié'],
      ['where the password is kept', 'Le mot de passe est dans Bitwarden'],
      ['how long the password is', 'Mot de passe : 4 chiffres'],
      ['when the password changed', 'A changé son mot de passe hier'],
      ['a remark on a password', 'Son mot de passe est trop simple selon lui'],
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
      ['code wifi est', 'Le code wifi est soleil'],
      ['code du wifi', 'Le code du wifi est soleil'],
      ['code de mon wifi', 'Code de mon wifi : soleil'],
      ['clé du wifi', 'La clé du wifi est maisonbleue'],
      ['clé de la wi-fi', 'Clé de la wi-fi : maisonbleue'],
      ['clé du wifi with digits', 'Clé du wifi : hunter2'],
      ['CVV', 'CVV 123'],
      ['cryptogramme', 'Cryptogramme : 456'],
      ['PUK', 'Code PUK 12345678'],
      ['code secret', 'Code secret de la carte 1234'],
      ['an alarm code', "Code de l'alarme : 1998"],
      ['code of the gate after words', 'Code du portail du jardin : 7788'],
    ])('refuses %s', (_name, text) => {
      expect(findSecret(text)).toBe('code');
    });

    it.each([
      ['coding in TypeScript', 'Code en TypeScript'],
      ['coding since a year', 'Code en Python depuis 2015'],
      ['coding hours a day', 'Code 8 heures par jour'],
      ['coding days a week', 'Code 2 jours par semaine en Rust'],
      ['coding years', 'Est développeur, code en Go : 10 ans'],
      ['a film', 'Aime le film Code 46'],
      ['a postal code', 'Code postal : 38000'],
      ['a postal code with est', 'Son code postal est 74000'],
      ['the highway code', 'Révise le code de la route pour 2027'],
      ['a dress code', 'Le dress code au travail est décontracté'],
      ['a pin as an object', `Collectionne les pin${RIGHT_QUOTE}s de 1998`],
      ['a pine tree', 'A planté un pin en 2020'],
      ['a PIN without a value', 'Code PIN oublié la semaine dernière'],
    ])('lets %s through', (_name, text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });

  describe('identifiers of a key given a value', () => {
    it.each([
      ['API_KEY=', 'API_KEY=a8f3k29x'],
      ['api_key:', 'api_key: a8f3k29x'],
      ['apikey=', 'apikey=a8f3k29x'],
      ['secret_key', 'secret_key = soleil'],
      ['access_key', 'access_key: soleil'],
      ['a name ending in _TOKEN', 'GITHUB_TOKEN=abc'],
      ['a name ending in _SECRET', 'Client_Secret: soleil'],
      ['a name ending in _PASSWORD', 'DB_PASSWORD=soleil'],
      ['a name ending in _KEY', 'stripe_key: soleil'],
      ['an AWS secret access key', `aws_secret_access_key=${PAD.slice(0, 12)}`],
    ])('refuses %s', (_name, text) => {
      expect(findSecret(text)).toBe('key');
    });

    it.each([
      ['an identifier without a value', 'Renseigne API_KEY dans le fichier .env'],
      ['an empty value', 'GITHUB_TOKEN='],
      ['an empty value before the next line', 'GITHUB_TOKEN=\nGITHUB_REPO=proprietaire/depot'],
      ['a name without underscore', 'Mon trousseau : clés de la maison'],
      ['an identifier that names no secret', 'MAX_TOKENS_COUNT: 12'],
    ])('lets %s through', (_name, text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });

  describe('long base64 strings with slashes or plus signs', () => {
    const awsLike = ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYEXAMPLEKEY'].join('/');

    it.each([
      ['with slashes', `Clé ${awsLike}`],
      ['with plus signs', 'Valeur Zq8vN3kL+p0Xr7TfB2mWy+Hb4Qs9Lk'],
    ])('refuses one %s', (_name, text) => {
      expect(findSecret(text)).toBe('random');
    });

    it.each([
      ['a path of the repository', 'Voir apps/server/src/tools/reportIssue/registry2024'],
      ['an address', 'Voir github.com/proprietaire/depot/issues/12345'],
      ['a fraction', 'Mesure 1/2/3/4/5/6/7/8/9/10/11/12/13/14/15'],
    ])('lets %s through', (_name, text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });

  describe('ordinary facts', () => {
    it.each([
      'Habite au 12 rue des Lilas',
      'Habite à Annecy depuis 2019',
      'Anniversaire le 14 juillet',
      'Mesure 1,82 m et chausse du 44',
      'A deux enfants, Léa (8 ans) et Tom (5 ans)',
      'Travaille de 9 h à 17 h 30',
      'Préfère les réponses courtes',
      'Utilise un iPhone 15 et un MacBook Air M2',
      'Vol AF1234 pour Lisbonne le 3 juin',
    ])('lets « %s » through', (text) => {
      expect(findSecret(text)).toBeUndefined();
    });
  });
});
