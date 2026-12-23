import type { TrainingCard } from '@murphy/shared';

import { actionContent } from '../../src/format/actionCard';
import {
  trainingBody,
  trainingCard,
  trainingContent,
  type TrainingLine,
} from '../../src/format/trainingCard';
import { calendarAction } from '../fakeServer';
import {
  CARD_SESSION,
  gymSession,
  PAIN_ID,
  phasesCard,
  programCard,
  runSession,
  trainingAction,
  weekCard,
} from '../trainingCardFixtures';

/** The texts of the lines of a body. */
const texts = (lines: readonly TrainingLine[]) => lines.map((line) => line.text);

describe('trainingCard', () => {
  it('reads the card of the training an action carries, none for another action', () => {
    expect(trainingCard(trainingAction(programCard()))).toEqual(programCard());
    expect(trainingCard(calendarAction())).toBeNull();
  });
});

describe('trainingBody · Créer le programme', () => {
  it('lists all that confirming writes, as the mockup writes it', () => {
    const body = trainingBody(programCard());

    expect(body.title).toBe('Remise en forme → trail 25 km');
    expect(texts(body.lines)).toEqual([
      'Objectif : Courir un trail de 25 km',
      '12 semaines à partir du lun. 21 déc.',
      'Phase « Reprise » · semaines 1 à 3',
      'Phase « Développement » · semaines 4 à 10',
      'Phase « Affûtage » · semaines 11 à 12',
      'Semaine 1 : 2 séances · 2 h 20',
      'Renfo ciblé : Genou droit, Bas du dos',
      'Douleurs suivies ajoutées : Bas du dos',
      'Bilan chaque dimanche à 19 h',
      'Objectif du profil : Remise en forme, puis un trail de 25 km',
      'Date visée : samedi 12 juin 2027',
      'Niveau débutant · 4 séances par semaine · 1 h au plus en semaine, 2 h le week-end',
      'Matériel : salle, haltères 4–12 kg',
      'Jours exclus : mercredi, vendredi',
    ]);
    expect(body.lines.every((line) => line.tone === 'plain')).toBe(true);
    expect(body.warning).toBe('Ton profil sera remplacé. « Remise en forme » sera archivé.');
    expect(body.note).toBeNull();
  });

  it('leaves out what it does not write: no archive, no profile replaced, no pain, no day excluded, no goal day', () => {
    const card = programCard({
      archivedTitle: undefined,
      addedPainZones: [],
      profileReplaced: false,
      weeks: 1,
      // A card before #470: its phase not described, the phases on one line as before.
      phases: [{ name: 'Reprise', startWeek: 1, endWeek: 1, focus: null }],
      painZones: [],
      profile: {
        ...(programCard() as Extract<TrainingCard, { kind: 'program' }>).profile,
        goal: 'Courir un trail de 25 km',
        goalDay: null,
        equipment: [],
        availability: {
          sessionsPerWeek: 1,
          maxWeekdayMinutes: 45,
          maxWeekendMinutes: 45,
          excludedWeekdays: [],
        },
      },
      sessions: [gymSession()],
    });
    const body = trainingBody(card);

    expect(body.warning).toBeNull();
    expect(texts(body.lines)).toEqual([
      'Objectif : Courir un trail de 25 km',
      '1 semaine à partir du lun. 21 déc.',
      '1 phase : Reprise (semaine 1)',
      'Semaine 1 : 1 séance · 1 h',
      'Bilan chaque dimanche à 19 h',
      'Niveau débutant · 1 séance par semaine · 45 min au plus en semaine, 45 min le week-end',
      'Matériel : aucun',
    ]);
  });

  it('writes what each phase works on under it, read with it by screen readers (#470)', () => {
    const [reprise, developpement] = trainingBody(programCard()).lines.slice(2, 4);

    expect(reprise).toEqual({
      tone: 'plain',
      text: 'Phase « Reprise » · semaines 1 à 3',
      sub: 'Courir sans douleur, 3 fois par semaine.',
      label: 'Phase « Reprise », semaines 1 à 3 : Courir sans douleur, 3 fois par semaine.',
    });
    expect(developpement?.sub).toBe('On monte le volume de course d’environ 10 % par semaine.');
  });

  it('keeps a phase not described without anything under it, beside one described', () => {
    const lines = trainingBody(
      programCard({
        weeks: 2,
        phases: [
          { name: 'Reprise', startWeek: 1, endWeek: 1, focus: null },
          { name: 'Suite', startWeek: 2, endWeek: 2, focus: 'Courir plus longtemps.' },
        ],
      }),
    ).lines.slice(2, 4);

    expect(lines).toEqual([
      {
        tone: 'plain',
        text: 'Phase « Reprise » · semaine 1',
        label: 'Phase « Reprise », semaine 1',
      },
      {
        tone: 'plain',
        text: 'Phase « Suite » · semaine 2',
        sub: 'Courir plus longtemps.',
        label: 'Phase « Suite », semaine 2 : Courir plus longtemps.',
      },
    ]);
  });

  it('offers « Voir la semaine type »: each session, its exercises and its blocks', () => {
    const { plan } = trainingBody(programCard());

    expect(plan?.toggle).toBe('Voir la semaine type');
    expect(plan?.sessions).toEqual([
      {
        when: 'mer. 23 déc., 18 h 30',
        title: 'Salle · bas du corps · 1 h',
        label: 'mercredi 23 décembre, 18 h 30 : Salle · bas du corps, 1 h',
        details: [
          'Squat avec haltères : 3 séries de 10 répétitions à 16 kg, repos 1 min 30',
          'Chaise contre le mur : 3 séries de 45 s, repos 1 min',
          'Conseil si douleur : Arrête si le genou dépasse 5 sur 10.',
          'Pourquoi : Le renfo du genou.',
        ],
      },
      {
        when: 'sam. 26 déc.',
        title: 'Sortie longue · 1 h 20',
        label: 'samedi 26 décembre : Sortie longue, 1 h 20',
        details: [
          'Échauffement : 15 min, de 6:50 à 7:15 /km · Tu peux parler',
          'Côtes : 6 fois 400 m, de 5:00 à 5:20 /km · Dur mais tenable',
        ],
      },
    ]);
  });

  it('leaves a card of a server before `addedPainZones` to the generic card and its detail', () => {
    // Such a server listed what confirming writes in the detail only: drawn as a card of the
    // training, it would hide the program archived, the pains added, the profile replaced.
    const old = trainingAction(
      programCard({
        archivedTitle: undefined,
        addedPainZones: undefined,
        profileReplaced: undefined,
      }),
    );

    expect(trainingCard(old)).toBeNull();
    expect(actionContent(old).headerLabel).toBe('Action proposée par Murphy : Créer le programme');
    // Its archive or its profile alone do not make it new: the server always writes the pains.
    expect(trainingCard(trainingAction(programCard({ addedPainZones: undefined })))).toBeNull();
    expect(trainingCard(trainingAction(programCard({ addedPainZones: [] })))).not.toBeNull();
  });
});

describe('trainingBody · Compléter le programme (#471)', () => {
  it('shows each phase, its weeks and what it works on, and that only the sentences are added', () => {
    const body = trainingBody(phasesCard());

    expect(body.title).toBe('Reprise course et renfo');
    expect(body.lines).toEqual([
      {
        tone: 'added',
        text: 'Reprise · semaines 1 à 4',
        sub: 'On réhabitue le corps : course facile avec un peu de marche.',
        label:
          'Reprise, semaines 1 à 4 : On réhabitue le corps : course facile avec un peu de marche.',
      },
      {
        tone: 'added',
        text: 'Développement · semaines 5 à 10',
        sub: 'On monte le volume de course d’environ 10 % par semaine.',
        label:
          'Développement, semaines 5 à 10 : On monte le volume de course d’environ 10 % par semaine.',
      },
      {
        tone: 'added',
        text: 'Affûtage · semaines 11 à 12',
        sub: 'On baisse le volume pour arriver frais au 10 km.',
        label: 'Affûtage, semaines 11 à 12 : On baisse le volume pour arriver frais au 10 km.',
      },
    ]);
    expect(body.note).toBe(
      'Seules ces phrases s’ajoutent : les noms, les semaines et les séances ne changent pas.',
    );
    expect(body.warning).toBeNull();
    expect(body.plan).toBeNull();
  });

  it('names a phase of one week by its week', () => {
    const [reprise] = trainingBody(
      phasesCard({ phases: [{ name: 'Test', startWeek: 1, endWeek: 1, focus: 'Courir.' }] }),
    ).lines;
    expect(reprise?.text).toBe('Test · semaine 1');
  });
});

describe('trainingBody · Semaine N', () => {
  it('shows every list of the server: changes, postponed, removed, revised', () => {
    const body = trainingBody(weekCard());

    expect(body.title).toBe('2 séances · 2 h 20');
    expect(body.lines).toEqual([
      {
        tone: 'up',
        text: 'Sortie longue : 1 h 10 → 1 h 20',
        label: 'En hausse : Sortie longue : 1 h 10 → 1 h 20',
      },
      { tone: 'down', text: 'Moins de fractionné', label: 'En baisse : Moins de fractionné' },
      {
        tone: 'kept',
        text: 'Salle mercredi : gardée',
        label: 'Sans changement : Salle mercredi : gardée',
      },
      {
        tone: 'postponed',
        text: 'Fractionné court (jeu. 24 déc., 18 h 30) : reportée en semaine 5',
        label: 'Fractionné court, jeudi 24 décembre, 18 h 30 : reportée en semaine 5',
      },
      {
        tone: 'removed',
        text: 'Renfo maison (mar. 22 déc.) : retirée',
        label: 'Renfo maison, mardi 22 décembre : retirée',
      },
      {
        tone: 'revised',
        text: 'Squat avec haltères : 3 × 10 à 16 kg → 4 × 8 à 18 kg',
        label: 'Modifié : Squat avec haltères : 3 × 10 à 16 kg → 4 × 8 à 18 kg',
      },
    ]);
    expect(body.plan?.toggle).toBe('Voir le détail');
    expect(body.plan?.sessions).toHaveLength(2);
  });

  it('says a week left without session, and shows no detail to open', () => {
    const body = trainingBody(weekCard({ sessions: [], changes: [], revised: [] }));

    expect(body.title).toBe('Aucune séance prévue');
    expect(body.plan).toBeNull();
    expect(body.lines.map((line) => line.tone)).toEqual(['postponed', 'removed']);
  });
});

describe('trainingBody · the caps of the server', () => {
  it('lists 20 changes, the last « Et N autres changements », and 14 sessions postponed and removed', () => {
    const session = (n: number) => ({
      ...CARD_SESSION,
      title: `Séance ${String(n)}`,
      day: '2026-12-24',
    });
    const body = trainingBody(
      weekCard({
        changes: [
          ...Array.from({ length: 19 }, (_, i) => ({
            tone: 'up' as const,
            text: `Changement ${String(i + 1)}`,
          })),
          { tone: 'same', text: 'Et 7 autres changements' },
        ],
        postponed: Array.from({ length: 14 }, (_, i) => session(i + 1)),
        removed: Array.from({ length: 14 }, (_, i) => session(i + 15)),
        revised: Array.from({ length: 20 }, (_, i) => `Revu ${String(i + 1)}`),
      }),
    );

    expect(body.lines).toHaveLength(20 + 14 + 14 + 20);
    expect(body.lines[18]).toMatchObject({ tone: 'up', text: 'Changement 19' });
    expect(body.lines[19]).toEqual({
      tone: 'plain',
      text: 'Et 7 autres changements',
      label: 'Et 7 autres changements',
    });
    expect(body.lines[33]).toMatchObject({
      tone: 'postponed',
      text: 'Séance 14 (jeu. 24 déc., 18 h 30) : reportée en semaine 5',
    });
    expect(body.lines[47]).toMatchObject({
      tone: 'removed',
      text: 'Séance 28 (jeu. 24 déc., 18 h 30) : retirée',
    });
    expect(body.lines[67]).toMatchObject({ tone: 'revised', text: 'Revu 20' });
  });
});

describe('trainingBody · a session changed', () => {
  it('« Ajuster une séance »: the session and its changes, by tone', () => {
    const body = trainingBody({
      kind: 'session_adjust',
      session: { ...CARD_SESSION, type: 'gym', title: 'Salle', day: '2026-12-23' },
      changes: [{ tone: 'up', text: 'Squat avec haltères : 16 kg → 18 kg' }],
    });

    expect(body.title).toBe('Salle · mer. 23 déc., 18 h 30');
    expect(body.lines).toEqual([
      {
        tone: 'up',
        text: 'Squat avec haltères : 16 kg → 18 kg',
        label: 'En hausse : Squat avec haltères : 16 kg → 18 kg',
      },
    ]);
    expect(body.plan).toBeNull();
  });

  it('« Ajuster une séance »: a change neither more nor less is said neutral, never « Sans changement »', () => {
    const body = trainingBody({
      kind: 'session_adjust',
      session: { ...CARD_SESSION, type: 'gym', title: 'Salle', day: '2026-12-23' },
      changes: [
        { tone: 'same', text: 'Squat avec haltères → Fente avant' },
        { tone: 'same', text: 'Gainage : repos 60 s → 45 s' },
        { tone: 'same', text: 'Gainage : conseil revu' },
        { tone: 'same', text: 'Et 3 autres changements' },
      ],
    });

    expect(body.lines).toEqual([
      {
        tone: 'same',
        text: 'Squat avec haltères → Fente avant',
        label: 'Changement : Squat avec haltères → Fente avant',
      },
      {
        tone: 'same',
        text: 'Gainage : repos 60 s → 45 s',
        label: 'Changement : Gainage : repos 60 s → 45 s',
      },
      {
        tone: 'same',
        text: 'Gainage : conseil revu',
        label: 'Changement : Gainage : conseil revu',
      },
      // The line the server writes past the cap reads as it is.
      { tone: 'plain', text: 'Et 3 autres changements', label: 'Et 3 autres changements' },
    ]);
  });

  it('« Déplacer une séance »: the day before struck out, the new one, the agenda following', () => {
    const body = trainingBody({
      kind: 'session_move',
      session: CARD_SESSION,
      to: { day: '2026-12-17', time: '18:30' },
      calendarFollows: true,
    });

    expect(body.title).toBe('Fractionné court');
    expect(body.lines).toEqual([
      {
        tone: 'plain',
        old: 'ven. 18 déc., 18 h 30',
        text: 'jeu. 17 déc., 18 h 30',
        label: 'Avant : vendredi 18 décembre, 18 h 30. Après : jeudi 17 décembre, 18 h 30',
      },
    ]);
    expect(body.note).toBe('L’événement de l’agenda suit.');
  });

  it('a session moved without its own event: no note', () => {
    const body = trainingBody({
      kind: 'session_move',
      session: CARD_SESSION,
      to: { day: '2026-12-17', time: null },
      calendarFollows: false,
    });

    expect(body.lines[0]?.text).toBe('jeu. 17 déc.');
    expect(body.note).toBeNull();
  });

  it('« Reporter une séance »: to the same day of the week after', () => {
    const body = trainingBody({
      kind: 'session_postpone',
      session: CARD_SESSION,
      to: { weekNumber: 4, day: '2026-12-25' },
      calendarFollows: false,
    });

    expect(body.lines).toEqual([
      {
        tone: 'postponed',
        old: 'ven. 18 déc., 18 h 30',
        text: 'ven. 25 déc., 18 h 30 · semaine 4',
        label:
          'Avant : vendredi 18 décembre, 18 h 30. Après : vendredi 25 décembre, 18 h 30, semaine 4',
      },
    ]);
  });

  it('« Sauter une séance »: it will not be done this week', () => {
    const body = trainingBody({
      kind: 'session_skip',
      session: CARD_SESSION,
      calendarFollows: true,
    });

    expect(body.title).toBe('Fractionné court · ven. 18 déc., 18 h 30');
    expect(texts(body.lines)).toEqual(['Elle ne sera pas faite cette semaine.']);
    expect(body.lines[0]?.tone).toBe('removed');
    expect(body.note).toBe('L’événement de l’agenda suit.');
  });
});

describe('trainingBody · Enregistrer la séance', () => {
  it('lists the sets, the run, the feeling, the pains and the note', () => {
    const body = trainingBody({
      kind: 'session_log',
      session: { ...CARD_SESSION, type: 'trail', title: 'Trail' },
      exercises: [
        {
          name: 'Squat avec haltères',
          sets: [
            { reps: 10, loadKg: 16, durationSeconds: null },
            { reps: 8, loadKg: 12.5, durationSeconds: null },
            { reps: 1, loadKg: null, durationSeconds: null },
            { reps: 0, loadKg: 20, durationSeconds: null },
          ],
        },
        { name: 'Gainage', sets: [{ reps: null, loadKg: null, durationSeconds: 45 }] },
      ],
      run: {
        distanceMeters: 6500,
        durationSeconds: 2700,
        elevationGainMeters: 80,
        intervalsDone: 6,
        note: null,
      },
      feedback: { difficulty: 7, form: 'normal' },
      pains: [
        { zone: 'Genou droit', value: 2 },
        { zone: 'Bas du dos', value: 6 },
      ],
      note: 'Bonnes jambes',
    });

    expect(body.title).toBe('Trail · ven. 18 déc., 18 h 30');
    expect(body.lines).toEqual([
      {
        tone: 'plain',
        text: 'Squat avec haltères : 10 répétitions à 16 kg, 8 répétitions à 12,5 kg, 1 répétition, 0 répétition à 20 kg',
        label:
          'Squat avec haltères : 10 répétitions à 16 kg, 8 répétitions à 12,5 kg, 1 répétition, 0 répétition à 20 kg',
      },
      { tone: 'plain', text: 'Gainage : 45 s', label: 'Gainage : 45 s' },
      {
        tone: 'plain',
        text: 'Sortie : 6,5 km en 45 min · D+ 80 m · 6 fractions tenues',
        label: 'Sortie : 6,5 km en 45 min · D+ 80 m · 6 fractions tenues',
      },
      {
        tone: 'plain',
        text: 'Difficulté 7/10 · forme normale',
        label: 'Difficulté 7 sur 10, forme normale',
      },
      {
        tone: 'plain',
        text: 'Genou droit pendant la séance : 2/10',
        label: 'Genou droit pendant la séance : 2 sur 10',
      },
      {
        tone: 'high',
        text: 'Bas du dos pendant la séance : 6/10',
        label: 'Bas du dos pendant la séance : 6 sur 10, au-dessus de 5 sur 10',
      },
      { tone: 'plain', text: 'Note : Bonnes jambes', label: 'Note : Bonnes jambes' },
    ]);
    expect(body.note).toBe('La séance passera en « faite ».');
  });
});

describe('trainingBody · Suivre une douleur', () => {
  const pain = {
    id: PAIN_ID,
    zone: 'Genou droit',
    description: 'Sous la rotule',
    since: 'Depuis 6 mois',
    trigger: null,
  };

  it('a pain to follow: what the owner said of it, and the reading of the day', () => {
    const body = trainingBody({
      kind: 'pain',
      operation: 'create',
      pain: { ...pain, id: null },
      check: 3,
    });

    expect(body.title).toBe('Genou droit');
    expect(texts(body.lines)).toEqual([
      'Nouvelle douleur suivie',
      'Description : Sous la rotule',
      'Depuis : Depuis 6 mois',
      'Relevé du jour : 3/10',
    ]);
  });

  it('a pain changed: each field before, struck out, then after', () => {
    const body = trainingBody({
      kind: 'pain',
      operation: 'update',
      pain: { ...pain, trigger: 'Les escaliers' },
      before: { trigger: null, since: 'Depuis 3 mois' },
    });

    // In the order of the fields, whatever the order the server wrote them in.
    expect(body.lines).toEqual([
      {
        tone: 'plain',
        old: 'Depuis : Depuis 3 mois',
        text: 'Depuis : Depuis 6 mois',
        label: 'Depuis, avant : Depuis 3 mois. Après : Depuis 6 mois',
      },
      {
        tone: 'plain',
        old: 'Ce qui la réveille : non précisé',
        text: 'Ce qui la réveille : Les escaliers',
        label: 'Ce qui la réveille, avant : non précisé. Après : Les escaliers',
      },
    ]);
  });

  it('a pain closed, and a reading above 5 out of 10, said in words and in red', () => {
    expect(texts(trainingBody({ kind: 'pain', operation: 'resolve', pain }).lines)).toEqual([
      'Douleur close : elle ne sera plus demandée après les séances.',
    ]);
    expect(trainingBody({ kind: 'pain', operation: 'check', pain, check: 7 }).lines).toEqual([
      {
        tone: 'high',
        text: 'Relevé du jour : 7/10',
        label: 'Relevé du jour : 7 sur 10, au-dessus de 5 sur 10',
      },
    ]);
    expect(trainingBody({ kind: 'pain', operation: 'check', pain, check: 5 }).lines[0]?.tone).toBe(
      'plain',
    );
  });
});

describe('trainingContent', () => {
  it('names each card as the mockup does, with its button', () => {
    const named = (card: TrainingCard) => {
      const content = actionContent(trainingAction(card));
      return [content.heading, content.confirmLabel];
    };

    expect(named(programCard())).toEqual(['Créer le programme', 'Créer le programme']);
    expect(named(weekCard())).toEqual(['Semaine 4 · du 21 au 27 déc.', 'Valider la semaine']);
    expect(named(phasesCard())).toEqual(['Compléter le programme', 'Valider']);
    expect(
      named({
        kind: 'session_adjust',
        session: CARD_SESSION,
        changes: [{ tone: 'up', text: 'a' }],
      }),
    ).toEqual(['Ajuster une séance', 'Valider']);
    expect(
      named({
        kind: 'session_move',
        session: CARD_SESSION,
        to: { day: '2026-12-17', time: null },
        calendarFollows: false,
      }),
    ).toEqual(['Déplacer une séance', 'Déplacer']);
    expect(
      named({
        kind: 'session_postpone',
        session: CARD_SESSION,
        to: { weekNumber: 4, day: '2026-12-25' },
        calendarFollows: false,
      }),
    ).toEqual(['Reporter une séance', 'Reporter']);
    expect(named({ kind: 'session_skip', session: CARD_SESSION, calendarFollows: false })).toEqual([
      'Sauter une séance',
      'Sauter',
    ]);
    expect(
      named({
        kind: 'session_log',
        session: CARD_SESSION,
        exercises: [],
        run: null,
        feedback: { difficulty: 5, form: 'fresh' },
        pains: [],
        note: null,
      }),
    ).toEqual(['Enregistrer la séance', 'Enregistrer']);
    const pain = { id: PAIN_ID, zone: 'Genou', description: null, since: null, trigger: null };
    expect(named({ kind: 'pain', operation: 'create', pain: { ...pain, id: null } })).toEqual([
      'Suivre une douleur',
      'Suivre',
    ]);
    expect(named({ kind: 'pain', operation: 'resolve', pain })).toEqual([
      'Suivre une douleur',
      'Clore',
    ]);
    expect(named({ kind: 'pain', operation: 'check', pain, check: 2 })).toEqual([
      'Suivre une douleur',
      'Noter',
    ]);
  });

  it('names a week of a single day by its day: « le dim. 27 déc. »', () => {
    const card = weekCard({ startDay: '2026-12-27', endDay: '2026-12-27', sessions: [] });
    const content = actionContent(trainingAction(card));

    expect(content.heading).toBe('Semaine 4 · le dim. 27 déc.');
    expect(content.headerLabel).toBe('Semaine 4, le dimanche 27 décembre : Aucune séance prévue');
  });

  it('names the card for screen readers by its heading and what it is about', () => {
    expect(actionContent(trainingAction(programCard())).headerLabel).toBe(
      'Créer le programme : Remise en forme → trail 25 km',
    );
    expect(actionContent(trainingAction(weekCard())).headerLabel).toBe(
      'Semaine 4, du lundi 21 décembre au dimanche 27 décembre : 2 séances · 2 h 20',
    );
    expect(
      actionContent(
        trainingAction({ kind: 'session_skip', session: CARD_SESSION, calendarFollows: false }),
      ).headerLabel,
    ).toBe('Sauter une séance : Fractionné court, vendredi 18 décembre, 18 h 30');
  });

  it('waits, then folds into a line once done, with the server’s label', () => {
    const card = programCard();
    expect(trainingContent(trainingAction(card), card).line).toBeNull();

    const done = trainingAction(card, { state: 'done', result: { label: 'Programme créé' } });
    const content = trainingContent(done, card);
    expect(content.line).toEqual({
      mark: 'done',
      lead: 'Programme créé',
      label: 'Programme créé : Remise en forme → trail 25 km. Ouvrir le détail',
    });
    expect(content.lineTitle).toBe('Remise en forme → trail 25 km');
    expect(content.announcement).toBe('Programme créé');
  });

  it('folds « Compléter le programme » into « Programme complété », with its phases described', () => {
    const card = phasesCard();
    const done = trainingAction(card, { state: 'done', result: { label: 'Programme complété' } });
    const content = trainingContent(done, card);

    expect(content.line).toEqual({
      mark: 'done',
      lead: 'Programme complété',
      label: 'Programme complété : Reprise course et renfo, 3 phases décrites. Ouvrir le détail',
    });
    expect(content.lineTitle).toBe('Reprise course et renfo · 3 phases décrites');
    const one = phasesCard({ phases: [{ name: 'Test', startWeek: 1, endWeek: 1, focus: 'a' }] });
    expect(trainingContent(trainingAction(one), one).lineTitle).toBe(
      'Reprise course et renfo · 1 phase décrite',
    );
    const cancelled = trainingContent(trainingAction(card, { state: 'cancelled' }), card);
    expect(cancelled.cancelledText).toBe('Tu as annulé. Les phases restent comme elles étaient.');
    const changed = trainingContent(
      trainingAction(card, { state: 'failed', failure: 'changed' }),
      card,
    );
    expect(changed.failedText).toBe('Ton entraînement a changé depuis la proposition.');
  });

  it('folds a cancelled card into a line « Annulé », its title struck out', () => {
    const card = weekCard();
    const content = trainingContent(trainingAction(card, { state: 'cancelled' }), card);

    expect(content.line?.lead).toBe('Annulé');
    expect(content.lineTitle).toBe('Semaine 4, du 21 au 27 déc.');
    expect(content.cancelledText).toBe('Tu as annulé. La semaine reste comme elle était.');
  });

  it('says why a write failed: changed since the card, or gone, which folds in grey', () => {
    const card = { kind: 'session_skip' as const, session: CARD_SESSION, calendarFollows: false };
    const changed = trainingContent(
      trainingAction(card, { state: 'failed', failure: 'changed' }),
      card,
    );
    expect(changed.failedText).toBe('La séance a changé depuis la proposition.');
    expect(changed.line).toBeNull();
    expect(changed.reviewNote).toBe('Revue avec la version actuelle de ton entraînement.');

    const gone = trainingContent(trainingAction(card, { state: 'failed', failure: 'gone' }), card);
    expect(gone.failedText).toBe('Cette séance n’est plus là.');
    expect(gone.line?.mark).toBe('cancelled');
    expect(gone.lineGrey).toBe(true);
    expect(gone.lineStruck).toBe(true);

    const broken = trainingContent(trainingAction(card, { state: 'failed' }), card);
    expect(broken.failedText).toBe('Le résultat n’est pas confirmé. Ta proposition est gardée.');
  });

  it('never offers « Modifier »', () => {
    expect(actionContent(trainingAction(weekCard())).editable).toBe(false);
  });
});

describe('trainingBody · the times of a plan', () => {
  it('writes a run block of a distance in kilometres, and a session of minutes only', () => {
    const { plan } = trainingBody(
      programCard({
        sessions: [
          runSession({
            plannedMinutes: 45,
            runBlocks: [
              {
                label: 'Footing',
                durationSeconds: null,
                distanceMeters: 5500,
                repetitions: null,
                paceMinSecondsPerKm: 360,
                paceMaxSecondsPerKm: 360,
                expectedFeeling: 'Facile',
              },
            ],
          }),
        ],
      }),
    );

    expect(plan?.sessions[0]?.title).toBe('Sortie longue · 45 min');
    expect(plan?.sessions[0]?.details).toEqual(['Footing : 5,5 km, à 6:00 /km · Facile']);
  });
});
