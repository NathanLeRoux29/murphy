import { describe, expect, it } from 'vitest';
import { briefingPrompt } from './briefingTurn';

describe('briefingPrompt', () => {
  it('asks for the briefing of the day, as the design says it', () => {
    expect(briefingPrompt('2026-12-18')).toBe(
      [
        'Le propriétaire ouvre son briefing du matin : rédige le briefing du vendredi 18 décembre 2026 (2026-12-18), pour préparer sa journée.',
        "Pour ce briefing, ces consignes priment sur les consignes générales (la forme de la réponse, ce qu'il faut lire d'abord) ; si un outil nommé ici ne t'est pas proposé, omets sa rubrique.",
        "Lis d'abord ses données de ce jour-là : son agenda avec calendar_events (from et to 2026-12-18), sa séance avec training_read (part week), ses rappels avec reminders (action list ; garde seulement ceux qui sonnent ce jour-là) et sa liste « À faire » avec lists (action read, list « À faire » ; garde seulement ses éléments à faire, et ne lis aucune autre liste : elles ne vont pas dans le briefing).",
        'Cherche la météo de ce jour-là avec web_search pour la ville de sa fiche mémoire.',
        'Écris une ligne par rubrique, son nom en gras (**Météo**, **Agenda**, **Séance**, **Rappels**, **Listes**), et omets les rubriques vides.',
        "Ajoute ensuite 1 ou 2 conseils en texte simple, seulement s'ils sont utiles (« Pluie à midi : ta course passe mieux ce soir. »).",
        'Si sa fiche mémoire ne donne pas sa ville, omets la météo et demande-la à la fin (« Dis-moi ta ville et je te donnerai la météo chaque matin. ») ; quand il te la donne, retiens-la avec memory.',
        "Si son agenda Google est déconnecté, omets la rubrique Agenda et dis-le en une phrase ; si la recherche web échoue, omets la météo. Aucune autre erreur n'empêche le briefing.",
      ].join(' '),
    );
  });

  it('puts its own rules over the general ones, and leaves out a section whose tool is not offered (#519)', () => {
    const prompt = briefingPrompt('2026-12-18');
    expect(prompt).toContain('ces consignes priment sur les consignes générales');
    expect(prompt).toContain("si un outil nommé ici ne t'est pas proposé, omets sa rubrique");
    expect(prompt).toContain('(part week), ses rappels');
    expect(prompt).not.toContain('overview');
  });

  it('reads the fixed list « À faire » alone, never the other lists (#457)', () => {
    const prompt = briefingPrompt('2026-12-18');
    expect(prompt).toContain('action read, list « À faire »');
    expect(prompt).not.toContain('celles qui ont des éléments à faire');
  });

  it('holds nothing but the day: the same instruction for the same day', () => {
    expect(briefingPrompt('2026-12-19')).toContain('samedi 19 décembre 2026 (2026-12-19)');
    expect(briefingPrompt('2026-12-18')).toBe(briefingPrompt('2026-12-18'));
    expect(briefingPrompt('2026-12-18')).not.toBe(briefingPrompt('2026-12-19'));
  });
});
