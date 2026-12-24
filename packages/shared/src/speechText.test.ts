import { describe, expect, it } from 'vitest';
import { MAX_SPEECH_CHARS } from './voice';
import { SPEECH_CHUNK_TARGET, sentenceChunks, speechChunks, speechSentences } from './speechText';

describe('speechChunks: what is read aloud', () => {
  it('reads a plain sentence as it is', () => {
    expect(speechChunks('Il fera beau demain.')).toEqual(['Il fera beau demain.']);
  });

  it('reads nothing from an empty or blank text', () => {
    expect(speechChunks('')).toEqual([]);
    expect(speechChunks('  \n\n \t ')).toEqual([]);
  });

  it('drops the emphasis, the strike and the inline code marks, and keeps their words', () => {
    expect(speechChunks('C’est **très** important, *vraiment*, ~~pas~~ et `npm`.')).toEqual([
      'C’est très important, vraiment, pas et npm.',
    ]);
  });

  it('keeps the text of a link and drops its address', () => {
    expect(speechChunks('Voir [la météo de Brest](https://exemple.fr/meteo) ce soir.')).toEqual([
      'Voir la météo de Brest ce soir.',
    ]);
  });

  it('drops a bare address and an autolink', () => {
    expect(speechChunks('Le site https://exemple.fr/page est clair. Écris à <a@b.fr>.')).toEqual([
      'Le site est clair. Écris à.',
    ]);
  });

  it('drops the images', () => {
    expect(
      speechChunks('Voici le plan ![carte](https://exemple.fr/carte.png) du quartier.'),
    ).toEqual(['Voici le plan du quartier.']);
  });

  it('drops the citations of the sources', () => {
    expect(speechChunks('Il pleuvra demain [1]. Puis du soleil [2, 3].')).toEqual([
      'Il pleuvra demain. Puis du soleil.',
    ]);
  });

  it('drops the fenced and the indented code blocks', () => {
    const text = 'Lance ceci :\n\n```bash\nrm -rf build\n```\n\n    echo bonjour\n\nC’est tout.';
    expect(speechChunks(text)).toEqual(['Lance ceci : C’est tout.']);
  });

  it('drops the tables', () => {
    const text = 'Les prix :\n\n| Fruit | Prix |\n| --- | --- |\n| Pomme | 2 € |\n\nVoilà.';
    expect(speechChunks(text)).toEqual(['Les prix : Voilà.']);
  });

  it('drops the raw HTML', () => {
    expect(speechChunks('<div>caché</div>\n\nBonjour <b>toi</b>.')).toEqual(['Bonjour toi.']);
  });

  it('ends a heading or a list item without a final mark as a sentence', () => {
    const text = '## Courses\n\n- du pain\n- du lait !\n1. des œufs';
    expect(speechChunks(text)).toEqual(['Courses. du pain. du lait ! des œufs.']);
  });

  it('reads the nested lists, the loose ones and the task lists, without their boxes', () => {
    const text = '- [x] payer\n- [ ] ranger\n  - le salon\n\n- appeler Paul';
    expect(speechChunks(text)).toEqual(['payer. ranger. le salon. appeler Paul.']);
  });

  it('keeps an emoji and a word cut by a hidden character whole', () => {
    expect(speechChunks('Bravo 🎉 !')).toEqual(['Bravo 🎉 !']);
  });

  it('reads a text made only of code or a table as nothing', () => {
    expect(speechChunks('```\ncode\n```')).toEqual([]);
    expect(speechChunks('| a | b |\n| - | - |\n| 1 | 2 |')).toEqual([]);
  });

  it('reads a quote as text', () => {
    expect(speechChunks('> Rien ne sert de courir.')).toEqual(['Rien ne sert de courir.']);
  });

  it('turns the line breaks inside a paragraph into spaces', () => {
    expect(speechChunks('Une ligne\ncoupée en deux.')).toEqual(['Une ligne coupée en deux.']);
  });

  it('decodes the entities a model may write', () => {
    expect(speechChunks('Pain &amp; beurre, 5&nbsp;€.')).toEqual(['Pain & beurre, 5 €.']);
  });

  it('keeps the numeric entities marked decodes, and leaves the unknown ones as written', () => {
    expect(speechChunks('&#201;t&#xe9; &copy;.')).toEqual(['Été &copy;.']);
  });

  it('reads a hard line break as a space', () => {
    expect(speechChunks('Une ligne  \nsuivante.')).toEqual(['Une ligne suivante.']);
  });

  it('skips a paragraph with nothing to read', () => {
    expect(
      speechChunks('![carte](https://exemple.fr/carte.png)\n\nhttps://exemple.fr\n\nVoilà.'),
    ).toEqual(['Voilà.']);
  });

  it('drops the hidden characters', () => {
    expect(speechChunks('Bon\u200bjour.')).toEqual(['Bonjour.']);
  });
});

const sentences = speechSentences;

describe('speechChunks: sentences', () => {
  it('cuts after a full stop, a question or an exclamation mark, and the ellipsis', () => {
    expect(sentences('Bonjour. Ça va ? Super ! Bon… On y va...  Fini.')).toEqual([
      'Bonjour.',
      'Ça va ?',
      'Super !',
      'Bon…',
      'On y va...',
      'Fini.',
    ]);
  });

  it('cuts after the closing quote or bracket that follows the mark', () => {
    expect(sentences('Il a dit « oui. » Puis il est parti (enfin.) Voilà.')).toEqual([
      'Il a dit « oui. »',
      'Puis il est parti (enfin.)',
      'Voilà.',
    ]);
  });

  it('never cuts « 10 h 30 », a decimal number nor a number in groups', () => {
    expect(sentences('Rendez-vous à 10 h 30. Il fait 3.5 degrés. Il coûte 1 000 €.')).toEqual([
      'Rendez-vous à 10 h 30.',
      'Il fait 3.5 degrés.',
      'Il coûte 1 000 €.',
    ]);
  });

  it('never cuts after a common abbreviation', () => {
    expect(
      sentences(
        'M. Dupont et Mme Durand voient le Dr. Martin. Prends du pain, du lait, etc. Merci.',
      ),
    ).toEqual([
      'M. Dupont et Mme Durand voient le Dr. Martin.',
      'Prends du pain, du lait, etc. Merci.',
    ]);
  });

  it('never cuts after an initial', () => {
    expect(sentences('Un livre de J. R. R. Tolkien. Bonne lecture.')).toEqual([
      'Un livre de J. R. R. Tolkien.',
      'Bonne lecture.',
    ]);
  });

  it('never cuts before a word in lower case', () => {
    expect(sentences('Il reste env. dix minutes. Ensuite on part.')).toEqual([
      'Il reste env. dix minutes.',
      'Ensuite on part.',
    ]);
  });

  it('cuts before a number', () => {
    expect(sentences('Il est parti. 3 personnes sont restées.')).toEqual([
      'Il est parti.',
      '3 personnes sont restées.',
    ]);
  });
});

describe('speechChunks: grouping', () => {
  it('groups the sentences up to the target', () => {
    const text = 'Une phrase. Une autre. Encore une. La dernière.';
    expect(speechChunks(text, { target: 25 })).toEqual([
      'Une phrase. Une autre.',
      'Encore une. La dernière.',
    ]);
  });

  it('groups up to about 200 characters by default', () => {
    const sentence = 'Cette phrase compte une quarantaine de lettres.';
    const chunks = speechChunks(Array.from({ length: 10 }, () => sentence).join(' '));
    expect(SPEECH_CHUNK_TARGET).toBe(200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(SPEECH_CHUNK_TARGET);
    expect(chunks.join(' ')).toBe(Array.from({ length: 10 }, () => sentence).join(' '));
  });

  it('cuts a long sentence at its commas first', () => {
    const text = 'Il faut du pain, du lait frais, des œufs, et un peu de fromage.';
    expect(speechChunks(text, { target: 22 })).toEqual([
      'Il faut du pain,',
      'du lait frais,',
      'des œufs,',
      'et un peu de fromage.',
    ]);
  });

  it('cuts a long piece without a comma between its words, never inside « 10 h 30 »', () => {
    const text = 'Rendez-vous demain matin à 10 h 30 devant la gare';
    expect(speechChunks(text, { target: 28 })).toEqual([
      'Rendez-vous demain matin à',
      '10 h 30 devant la gare.',
    ]);
  });

  it('never cuts a number in groups between its words', () => {
    expect(speechChunks('Le prix total est de 12 500 euros', { target: 24 })).toEqual([
      'Le prix total est de',
      '12 500 euros.',
    ]);
  });

  it('cuts a word longer than the target at the target', () => {
    const word = 'a'.repeat(450);
    const chunks = speechChunks(word);
    expect(chunks.map((chunk) => chunk.length)).toEqual([200, 200, 51]);
  });

  it('never cuts an emoji in two', () => {
    const chunks = speechChunks(`a${'😀'.repeat(150)}`);
    expect(chunks.map((chunk) => chunk.length)).toEqual([199, 103]);
    // With the `u` flag, a surrogate matches alone only: half an emoji.
    for (const chunk of chunks) expect(/[\ud800-\udfff]/u.test(chunk)).toBe(false);
  });

  it('ends with a target of 1 or less, an emoji kept whole', () => {
    expect(speechChunks('😀😀', { target: 1 })).toEqual(['😀', '😀', '.']);
    expect(speechChunks('Oui', { target: 0 })).toEqual(['O', 'u', 'i', '.']);
    expect(speechChunks('Oui', { target: -5 })).toEqual(['O', 'u', 'i', '.']);
  });

  it('never makes a chunk longer than the speech request allows', () => {
    const text = `${'mot '.repeat(400)}. ${'x'.repeat(2000)}`;
    for (const chunk of speechChunks(text, { target: 10_000 })) {
      expect(chunk.length).toBeLessThanOrEqual(MAX_SPEECH_CHARS);
    }
  });

  it('reads a full reply, its parts in order', () => {
    const reply = [
      '# Ton briefing',
      '',
      'Bonjour ! Il fera **12 °C** à Brest [1], avec du vent.',
      '',
      '| Heure | Ciel |',
      '| --- | --- |',
      '| 9 h | nuages |',
      '',
      '- Rendez-vous chez le dentiste à 10 h 30.',
      '- Courses : voir [ta liste](murphy://lists/1).',
      '',
      '```',
      'code',
      '```',
    ].join('\n');
    expect(speechChunks(reply)).toEqual([
      'Ton briefing. Bonjour ! Il fera 12 °C à Brest, avec du vent. Rendez-vous chez le dentiste à 10 h 30. Courses : voir ta liste.',
    ]);
  });
});

describe('sentenceChunks: sentences already cut, as a reply streams (#521)', () => {
  it('groups and cuts them as speechChunks does', () => {
    expect(sentenceChunks(['Une phrase.', 'Une autre.', 'Encore une.'], { target: 25 })).toEqual([
      'Une phrase. Une autre.',
      'Encore une.',
    ]);
    expect(
      sentenceChunks(['Il faut du pain, du lait frais, des œufs, et un peu de fromage.'], {
        target: 22,
      }),
    ).toEqual(['Il faut du pain,', 'du lait frais,', 'des œufs,', 'et un peu de fromage.']);
  });

  it('never reads them as Markdown again', () => {
    expect(sentenceChunks(['1. Un.', '# Deux.', '*Trois*.'])).toEqual(['1. Un. # Deux. *Trois*.']);
  });

  it('is what speechChunks makes of the sentences of a reply', () => {
    const text = `# Titre\n\nIl fait 10.5 degrés à 10 h 30. M. Martin arrive. ${'Une phrase. '.repeat(30)}`;
    expect(sentenceChunks(speechSentences(text))).toEqual(speechChunks(text));
  });

  it('never makes a chunk longer than the speech request allows', () => {
    for (const chunk of sentenceChunks(['x'.repeat(2000)], { target: 10_000 })) {
      expect(chunk.length).toBeLessThanOrEqual(MAX_SPEECH_CHARS);
    }
  });
});
