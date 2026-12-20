import {
  mailListHeading,
  mailWhenLong,
  mailWhenShort,
  peopleLine,
} from '../../src/format/mailCard';
import { localStamp, MAIL_NOW, shownMail, unreadMails } from '../mailFixtures';

describe('date d’un mail (#441)', () => {
  it('aujourd’hui : l’heure, comme la maquette', () => {
    expect(mailWhenShort(localStamp(12, 20, 9, 42), MAIL_NOW)).toBe('9 h 42');
    expect(mailWhenShort(localStamp(12, 20, 8, 0), MAIL_NOW)).toBe('8 h');
    expect(mailWhenLong(localStamp(12, 20, 9, 42), MAIL_NOW)).toBe('aujourd’hui à 9 h 42');
  });

  it('la veille : « hier »', () => {
    expect(mailWhenShort(localStamp(12, 19, 23, 59), MAIL_NOW)).toBe('hier');
    expect(mailWhenLong(localStamp(12, 19, 0, 1), MAIL_NOW)).toBe('hier');
  });

  it('plus tôt dans l’année : le jour et le mois', () => {
    expect(mailWhenShort(localStamp(12, 16, 14, 5), MAIL_NOW)).toBe('16 déc.');
    expect(mailWhenLong(localStamp(12, 16, 14, 5), MAIL_NOW)).toBe('16 décembre');
    expect(mailWhenShort(localStamp(1, 1, 0, 0), MAIL_NOW)).toBe('1 janv.');
  });

  it('une autre année : l’année aussi', () => {
    expect(mailWhenShort(localStamp(12, 31, 12, 0, 2025), MAIL_NOW)).toBe('31 déc. 2025');
    expect(mailWhenLong(localStamp(12, 31, 12, 0, 2025), MAIL_NOW)).toBe('31 décembre 2025');
  });

  it('le 1er janvier, la veille est l’année d’avant', () => {
    const newYear = new Date(2027, 0, 1, 8, 0);
    expect(mailWhenShort(localStamp(12, 31, 22, 0, 2026), newYear)).toBe('hier');
  });

  it('sans date lisible : rien', () => {
    expect(mailWhenShort(null, MAIL_NOW)).toBe('');
    expect(mailWhenShort(undefined, MAIL_NOW)).toBe('');
    expect(mailWhenShort('pas une date', MAIL_NOW)).toBe('');
    expect(mailWhenLong(null, MAIL_NOW)).toBe('');
  });
});

describe('titre de la liste des mails (#441)', () => {
  it('tous non lus : « 4 mails non lus »', () => {
    expect(mailListHeading(unreadMails())).toBe('4 mails non lus');
  });

  it('une partie non lue : combien', () => {
    const [first, second] = unreadMails();
    if (first === undefined || second === undefined) throw new Error('Pas de mails.');
    expect(mailListHeading([first, { ...second, unread: false }])).toBe('2 mails, dont 1 non lu');
  });

  it('aucun non lu : le nombre seul', () => {
    expect(mailListHeading([shownMail(), shownMail({ id: 'x' })])).toBe('2 mails');
  });
});

describe('personnes d’un mail (#441)', () => {
  it('le nom et l’adresse, ou l’adresse seule', () => {
    expect(
      peopleLine([
        { name: 'Claire', address: 'claire@example.com' },
        { address: 'contact@syndic.example.com' },
      ]),
    ).toBe('Claire, claire@example.com ; contact@syndic.example.com');
  });
});
