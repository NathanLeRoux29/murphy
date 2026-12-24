import { answerOf, isPhantom } from '../../src/voice/answers';

describe('réponse à voix haute à une carte (#415)', () => {
  it.each(['oui', 'oui vas-y', 'vas-y', 'confirme', 'd’accord', 'c’est bon'])(
    '« %s » veut dire oui',
    (heard) => {
      expect(answerOf(heard)).toBe('yes');
    },
  );

  it.each(['non', 'annule', 'laisse tomber'])('« %s » veut dire non', (heard) => {
    expect(answerOf(heard)).toBe('no');
  });

  it.each([
    ['Oui.', 'yes'],
    ['Oui, vas-y !', 'yes'],
    ['  OUI  ', 'yes'],
    ["D'accord.", 'yes'],
    ['C’est bon !', 'yes'],
    ['Vas y.', 'yes'],
    ['Non…', 'no'],
    ['Annule !', 'no'],
    ['Laisse tomber.', 'no'],
  ] as const)('lit « %s » comme Whisper l’écrit : %s', (heard, answer) => {
    expect(answerOf(heard)).toBe(answer);
  });

  it.each([
    '',
    'peut-être',
    'oui mais à onze heures',
    'non, plutôt jeudi',
    'Et demain, j’ai quoi comme séance ?',
  ])('« %s » n’est ni oui ni non', (heard) => {
    expect(answerOf(heard)).toBeNull();
  });

  it('une suppression demande un « oui » franc', () => {
    expect(answerOf('Oui.', { strict: true })).toBe('yes');
    expect(answerOf('vas-y', { strict: true })).toBeNull();
    expect(answerOf('d’accord', { strict: true })).toBeNull();
    expect(answerOf('c’est bon', { strict: true })).toBeNull();
    expect(answerOf('non', { strict: true })).toBe('no');
    expect(answerOf('laisse tomber', { strict: true })).toBe('no');
  });
});

describe('un oui ou un non en tête de phrase (#515)', () => {
  it.each([
    'Oui, confirme.',
    'Oui, je confirme.',
    'Je confirme.',
    'Ouais.',
    'OK.',
    'Okay, merci.',
    'Exactement.',
    'Oui oui.',
    'Oui merci.',
    'Oui, c’est bon, merci Murphy.',
    'D’accord, vas-y.',
  ])('« %s » veut dire oui', (heard) => {
    expect(answerOf(heard)).toBe('yes');
  });

  it.each(['Non, annule.', 'Non merci.', 'Non non.', 'Annule, merci.', 'Non, laisse tomber.'])(
    '« %s » veut dire non',
    (heard) => {
      expect(answerOf(heard)).toBe('no');
    },
  );

  it.each([
    'Oui, non, attends.',
    'Oui mais demain.',
    'Oui, à onze heures plutôt.',
    'Non, oui.',
    'Non, c’est bon.',
    'Ouais mais non.',
  ])('« %s » reste ni oui ni non : la suite dit autre chose', (heard) => {
    expect(answerOf(heard)).toBeNull();
  });

  it('une suppression accepte « oui » suivi de n’importe quoi, sauf « non » ou « attends »', () => {
    for (const heard of ['Oui, supprime-la.', 'Oui, je confirme.', 'Oui oui, vas-y.']) {
      expect(answerOf(heard, { strict: true })).toBe('yes');
    }
    for (const heard of ['Oui… non.', 'Oui, attends.', 'Oui mais attends', 'Ouais.', 'OK.']) {
      expect(answerOf(heard, { strict: true })).toBeNull();
    }
    expect(answerOf('Non merci.', { strict: true })).toBe('no');
  });
});

describe('phrases fantômes de la reconnaissance (#415)', () => {
  it.each([
    'Sous-titres réalisés par la communauté d’Amara.org',
    "Sous-titres réalisés para la communauté d'Amara.org",
    "Sous-titrage ST' 501",
    'Sous-titrage Société Radio-Canada',
    'Merci d’avoir regardé !',
    "Merci d'avoir regardé cette vidéo.",
    'Abonnez-vous à la chaîne !',
    'N’oubliez pas de vous abonner.',
    '...',
    '♪',
    '',
  ])('« %s » est une phrase fantôme', (heard) => {
    expect(isPhantom(heard)).toBe(true);
  });

  it.each(['Et demain ?', 'Merci', 'Merci Murphy, c’est parfait.', 'Oui.', 'Ajoute du lait.'])(
    '« %s » est une vraie phrase',
    (heard) => {
      expect(isPhantom(heard)).toBe(false);
    },
  );
});
