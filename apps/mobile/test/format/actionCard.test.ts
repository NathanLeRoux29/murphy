import {
  actionContent,
  deletesSomething,
  issueEdit,
  issueForm,
  MAX_ISSUE_TITLE_LENGTH,
} from '../../src/format/actionCard';
import {
  calendarAction,
  calendarDeleteAction,
  calendarUpdateAction,
  createdIssue,
  ISSUE_CONTEXT,
  issueAction,
  listDeleteAction,
} from '../fakeServer';
import { draftCard, mailAction, organizeCard, sendCard } from '../mailFixtures';
import { mcpAction } from '../mcpFixtures';
import { planAction, planCard, planLine, planRecipe } from '../mealsFixtures';

const TITLE = 'fix(mobile): la liste des sources ne défile pas';

describe('contenu de la carte d’une issue', () => {
  it('nomme la carte, son en-tête, ses boutons et rappelle que le dépôt est public', () => {
    const content = actionContent(issueAction());

    expect(content).toMatchObject({
      heading: 'Nouvelle issue sur le dépôt',
      headerLabel: `Nouvelle issue sur le dépôt : bug, ${TITLE}`,
      notice: 'Le dépôt est public : tout le monde pourra lire cette issue.',
      confirmLabel: 'Créer l’issue',
      runningText: 'Création sur GitHub…',
      failedText: 'GitHub n’a pas confirmé la création. Ta proposition est gardée.',
      linkLabel: 'Voir sur GitHub',
      cancelledText: 'Tu as annulé cette issue.',
      editable: true,
    });
  });

  it('écrit les étiquettes en toutes lettres, tirées des arguments, avec « à discuter »', () => {
    expect(actionContent(issueAction()).labels).toEqual([
      { text: 'bug', tone: 'bug' },
      { text: 'à discuter', tone: 'talk' },
      { text: 'mobile', tone: 'scope' },
    ]);
    const idea = issueAction({
      args: { kind: 'feature', title: 'feat: x', body: 'y', scope: 'server' },
    });
    expect(actionContent(idea).labels).toEqual([
      { text: 'feature', tone: 'feature' },
      { text: 'à discuter', tone: 'talk' },
      { text: 'serveur', tone: 'scope' },
    ]);
    expect(actionContent(idea).headerLabel).toBe(`Nouvelle issue sur le dépôt : idée, ${TITLE}`);
  });

  it('sans partie ni genre lisibles : « à discuter » seulement', () => {
    const odd = issueAction({ args: { kind: 'question', title: 'x', body: 'y', scope: null } });

    expect(actionContent(odd).labels).toEqual([{ text: 'à discuter', tone: 'talk' }]);
    expect(actionContent(odd).headerLabel).toBe(`Nouvelle issue sur le dépôt : ${TITLE}`);
  });

  it('la ligne d’une issue créée reprend le libellé du résultat, sans « # » à voix haute', () => {
    expect(actionContent(createdIssue()).line).toEqual({
      mark: 'done',
      lead: 'Issue #182 créée',
      label: `Issue 182 créée : ${TITLE}. Ouvrir le détail`,
    });
    expect(actionContent(createdIssue()).announcement).toBe('Issue 182 créée');
  });

  it('une issue créée sans résultat, une issue annulée, une issue en échec', () => {
    expect(actionContent(issueAction({ state: 'done' })).line?.lead).toBe('Issue créée');
    expect(actionContent(issueAction({ state: 'cancelled' }))).toMatchObject({
      line: {
        mark: 'cancelled',
        lead: 'Issue annulée',
        label: `Issue annulée : ${TITLE}. Ouvrir le détail`,
      },
      announcement: 'Issue annulée',
    });
    expect(actionContent(issueAction({ state: 'failed' }))).toMatchObject({
      line: null,
      announcement: 'GitHub n’a pas confirmé la création, réessaie.',
    });
    expect(actionContent(issueAction()).announcement).toBeNull();
    expect(actionContent(issueAction({ state: 'running' })).announcement).toBeNull();
  });
});

describe('contenu générique', () => {
  const other = issueAction({
    tool: 'agenda_add',
    proposal: { title: 'Dentiste mardi', detail: 'Mardi 10 h.' },
    args: { day: 'mardi' },
  });

  it('un outil inconnu : titre et détail du serveur, sans étiquette ni modification', () => {
    expect(actionContent(other)).toMatchObject({
      heading: 'Action proposée par Murphy',
      headerLabel: 'Action proposée par Murphy : Dentiste mardi',
      labels: [],
      notice: null,
      confirmLabel: 'Confirmer',
      runningText: 'En cours…',
      failedText: 'Le résultat n’est pas confirmé. Ta proposition est gardée.',
      linkLabel: 'Ouvrir',
      cancelledText: 'Tu as annulé cette action.',
      editable: false,
    });
  });

  it('ses lignes réduites et ses annonces', () => {
    const done = { ...other, state: 'done' as const, result: { label: 'Rendez-vous ajouté' } };
    expect(actionContent(done).line).toEqual({
      mark: 'done',
      lead: 'Rendez-vous ajouté',
      label: 'Rendez-vous ajouté : Dentiste mardi. Ouvrir le détail',
    });
    expect(actionContent({ ...other, state: 'done' }).line?.lead).toBe('Action faite');
    expect(actionContent({ ...other, state: 'cancelled' }).line?.lead).toBe('Action annulée');
    expect(actionContent({ ...other, state: 'failed' }).announcement).toBe(
      'Le résultat n’est pas confirmé, réessaie.',
    );
  });
});

describe('contenu de la carte d’une suppression de liste (#277)', () => {
  const action = listDeleteAction();

  it('nomme la carte « Supprimer la liste », puis la liste et ce qu’elle contient, sans redite', () => {
    expect(actionContent(action)).toMatchObject({
      heading: 'Supprimer la liste',
      headerLabel: 'Supprimer la liste : Idées cadeaux · 5 éléments',
      labels: [],
      notice: null,
      confirmLabel: 'Supprimer',
      runningText: 'Suppression…',
      cancelledText: 'Tu as gardé cette liste.',
      editable: false,
    });
  });

  it('une fois faite, elle se replie en « Liste supprimée » ; annulée, « Liste gardée »', () => {
    expect(
      actionContent({ ...action, state: 'done', result: { label: 'Liste supprimée' } }).line,
    ).toMatchObject({ mark: 'done', lead: 'Liste supprimée' });
    expect(actionContent({ ...action, state: 'cancelled' }).line).toMatchObject({
      mark: 'cancelled',
      lead: 'Liste gardée',
    });
  });

  it.each([
    ['un échec', {}],
    ['la liste disparue entre-temps', { failure: 'gone' as const }],
  ])('%s : il est dit avec les mots de la liste, sans reproche', (_case, more) => {
    expect(actionContent({ ...action, state: 'failed', ...more })).toMatchObject({
      failedText: 'La liste n’a pas été supprimée. Ta proposition est gardée.',
      failedAnnouncement: 'La liste n’a pas été supprimée, réessaie.',
    });
  });
});

describe('formulaire « Modifier »', () => {
  const BASE = {
    kind: 'bug' as const,
    title: TITLE,
    body: 'La liste des sources reste hors de l’écran. Attendu : elle descend toute seule.',
  };

  it('reprend le genre, le titre et le texte des arguments', () => {
    expect(issueForm(issueAction())).toEqual(BASE);
  });

  it('aucun formulaire pour d’autres arguments, ni pour un autre outil', () => {
    expect(issueForm(issueAction({ args: { kind: 'bug', title: 'x' } }))).toBeNull();
    expect(issueForm(issueAction({ tool: 'agenda_add' }))).toBeNull();
    expect(actionContent(issueAction({ args: { kind: 'bug' } })).editable).toBe(false);
  });

  it('envoie les nouveaux arguments, nettoyés, et garde les autres (la partie, le contexte)', () => {
    const form = { kind: 'feature' as const, title: '  feat: rappel  ', body: ' Le matin. ' };

    expect(issueEdit(issueAction().args, BASE, form)).toEqual({
      args: {
        kind: 'feature',
        title: 'feat: rappel',
        body: 'Le matin.',
        scope: 'mobile',
        context: ISSUE_CONTEXT,
      },
      changed: true,
      valid: true,
    });
  });

  it('un titre vide ou trop long, un texte vide : rien à enregistrer', () => {
    const base = BASE;
    const args = issueAction().args;
    const long = 'é'.repeat(MAX_ISSUE_TITLE_LENGTH + 1);

    expect(MAX_ISSUE_TITLE_LENGTH).toBe(100);
    expect(issueEdit(args, base, { ...base, title: ' ' }).valid).toBe(false);
    expect(issueEdit(args, base, { ...base, title: long }).valid).toBe(false);
    expect(issueEdit(args, base, { ...base, title: 'é'.repeat(100) }).valid).toBe(true);
    expect(issueEdit(args, base, { ...base, body: '\n' }).valid).toBe(false);
    expect(issueEdit(args, base, base).changed).toBe(false);
    expect(issueEdit(args, base, { ...base, title: `${base.title} ` }).changed).toBe(false);
  });
});

describe('carte qui supprime, pour la confirmation à la voix (#415)', () => {
  it('une suppression de liste ou d’un événement supprime', () => {
    expect(deletesSomething(listDeleteAction())).toBe(true);
    expect(deletesSomething(calendarDeleteAction())).toBe(true);
  });

  it('une issue, un événement créé ou modifié ne suppriment rien', () => {
    expect(deletesSomething(issueAction())).toBe(false);
    expect(deletesSomething(calendarAction())).toBe(false);
    expect(deletesSomething(calendarUpdateAction())).toBe(false);
  });

  it('un outil d’un service, dont on ne sait pas ce qu’il fait, demande le « oui » strict (#480)', () => {
    expect(deletesSomething(mcpAction())).toBe(true);
  });

  it('Gmail : la corbeille et l’envoi, irréversible, demandent le « oui » strict (#441)', () => {
    expect(deletesSomething(mailAction(organizeCard({ action: 'trash' })))).toBe(true);
    expect(deletesSomething(mailAction(sendCard()))).toBe(true);
  });

  it.each(['archive', 'read'] as const)(
    'Gmail : un brouillon, ou un rangement « %s », ne demandent pas le « oui » strict',
    (action) => {
      expect(deletesSomething(mailAction(draftCard()))).toBe(false);
      expect(deletesSomething(mailAction(organizeCard({ action })))).toBe(false);
      expect(
        deletesSomething(
          mailAction(organizeCard({ action: 'label', label: { name: 'Maison', create: true } })),
        ),
      ).toBe(false);
    },
  );
});

describe('contenu de la carte « Remplir la semaine » (#602)', () => {
  it('prend les mots de la semaine, pas ceux d’une action quelconque', () => {
    const card = planCard([planLine('2027-01-04', 'dinner', planRecipe(1, 'Pâtes au pesto'))]);
    const content = actionContent(planAction(card));
    expect(content.heading).toBe('Remplir la semaine du 4 janv. ?');
    expect(content.confirmLabel).toBe('Remplir 1 case');
    expect(content.cancelLabel).toBe('Non');
  });
});
