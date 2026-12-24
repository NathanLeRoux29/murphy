import { answerOf, isPhantom, isShortAnswer } from '../../src/voice/answers';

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
    'Ouais mais non.',
  ])('« %s » reste ni oui ni non : la suite dit autre chose', (heard) => {
    expect(answerOf(heard)).toBeNull();
  });

  it('une suppression accepte « oui » suivi seulement de mots du même sens ou de politesse', () => {
    for (const heard of [
      'Oui, je confirme.',
      'Oui merci.',
      'Oui oui.',
      'Oui c’est bon.',
      'Oui oui, vas-y.',
    ]) {
      expect(answerOf(heard, { strict: true })).toBe('yes');
    }
    for (const heard of [
      'Oui, annule.',
      'Oui… pas maintenant.',
      'Oui, pas encore.',
      'Oui, attendez.',
      'Oui, j’annule pas.',
      'Oui, supprime-la.',
      'Oui… non.',
      'Oui, attends.',
      'Oui mais attends',
      'Ouais.',
      'OK.',
      'D’accord, oui.',
    ]) {
      expect(answerOf(heard, { strict: true })).toBeNull();
    }
    expect(answerOf('Non merci.', { strict: true })).toBe('no');
  });

  it('« Non, c’est bon » est un refus, en strict comme hors strict', () => {
    expect(answerOf('Non, c’est bon.')).toBe('no');
    expect(answerOf('Non, c’est bon, merci.', { strict: true })).toBe('no');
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

describe('réponse courte à une carte (#522)', () => {
  it.each(['', 'Hein ?', 'Peut-être.', 'Euh, attends voir.', 'Oui, annule.'])(
    '« %s » est courte : la carte redemande « oui ou non ? »',
    (heard) => {
      expect(isShortAnswer(heard)).toBe(true);
    },
  );

  it.each(['Non, mets-le plutôt à onze heures.', 'Attends, ajoute aussi du pain.'])(
    '« %s » est une demande à part entière',
    (heard) => {
      expect(isShortAnswer(heard)).toBe(false);
    },
  );
});
