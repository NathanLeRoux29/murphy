import {
  actionContent,
  issueEdit,
  issueForm,
  MAX_ISSUE_TITLE_LENGTH,
} from '../../src/format/actionCard';
import { createdIssue, issueAction } from '../fakeServer';

const TITLE = 'fix(mobile): la liste des sources ne défile pas';

describe('contenu de la carte d’une issue', () => {
  it('nomme la carte, son en-tête, ses boutons et rappelle que le dépôt est public', () => {
    const content = actionContent(issueAction());

    expect(content).toMatchObject({
      heading: 'Nouvelle issue sur le dépôt',
      regionLabel: `Proposition d’issue : bug, ${TITLE}`,
      notice: 'Le dépôt est public : tout le monde pourra lire cette issue.',
      confirmLabel: 'Créer l’issue',
      runningText: 'Création sur GitHub…',
      failedText: 'GitHub n’a pas confirmé la création. Ta proposition est gardée.',
      linkLabel: 'Voir sur GitHub ↗',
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
    expect(actionContent(idea).regionLabel).toBe(`Proposition d’issue : idée, ${TITLE}`);
  });

  it('sans partie ni genre lisibles : « à discuter » seulement', () => {
    const odd = issueAction({ args: { kind: 'question', title: 'x', body: 'y', scope: null } });

    expect(actionContent(odd).labels).toEqual([{ text: 'à discuter', tone: 'talk' }]);
    expect(actionContent(odd).regionLabel).toBe(`Proposition d’issue : ${TITLE}`);
  });

  it('la ligne d’une issue créée reprend le libellé du résultat', () => {
    expect(actionContent(createdIssue()).line).toEqual({
      mark: '✓',
      lead: 'Issue #182 créée',
      label: `Issue #182 créée : ${TITLE}. Ouvrir le détail`,
    });
    expect(actionContent(createdIssue()).announcement).toBe('Issue #182 créée');
  });

  it('une issue créée sans résultat, une issue annulée, une issue en échec', () => {
    expect(actionContent(issueAction({ state: 'done' })).line?.lead).toBe('Issue créée');
    expect(actionContent(issueAction({ state: 'cancelled' }))).toMatchObject({
      line: {
        mark: '⊘',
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
      regionLabel: 'Proposition : Dentiste mardi',
      labels: [],
      notice: null,
      confirmLabel: 'Confirmer',
      runningText: 'En cours…',
      failedText: 'Le résultat n’est pas confirmé. Ta proposition est gardée.',
      linkLabel: 'Ouvrir ↗',
      cancelledText: 'Tu as annulé cette action.',
      editable: false,
    });
  });

  it('ses lignes réduites et ses annonces', () => {
    const done = { ...other, state: 'done' as const, result: { label: 'Rendez-vous ajouté' } };
    expect(actionContent(done).line).toEqual({
      mark: '✓',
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

describe('formulaire « Modifier »', () => {
  it('reprend le genre, le titre et le texte des arguments', () => {
    expect(issueForm(issueAction())).toEqual({
      kind: 'bug',
      title: TITLE,
      body: 'La liste des sources reste hors de l’écran. Attendu : elle descend toute seule.',
    });
  });

  it('aucun formulaire pour d’autres arguments, ni pour un autre outil', () => {
    expect(issueForm(issueAction({ args: { kind: 'bug', title: 'x' } }))).toBeNull();
    expect(issueForm(issueAction({ tool: 'agenda_add' }))).toBeNull();
    expect(actionContent(issueAction({ args: { kind: 'bug' } })).editable).toBe(false);
  });

  it('envoie les nouveaux arguments, nettoyés, et garde les autres (la partie)', () => {
    const form = { kind: 'feature' as const, title: '  feat: rappel  ', body: ' Le matin. ' };

    expect(issueEdit(issueAction(), form)).toEqual({
      args: {
        kind: 'feature',
        title: 'feat: rappel',
        body: 'Le matin.',
        scope: 'mobile',
      },
      changed: true,
      valid: true,
    });
  });

  it('un titre vide ou trop long, un texte vide : rien à enregistrer', () => {
    const base = issueForm(issueAction());
    if (base === null) throw new Error('formulaire absent');
    const long = 'é'.repeat(MAX_ISSUE_TITLE_LENGTH + 1);

    expect(MAX_ISSUE_TITLE_LENGTH).toBe(100);
    expect(issueEdit(issueAction(), { ...base, title: ' ' }).valid).toBe(false);
    expect(issueEdit(issueAction(), { ...base, title: long }).valid).toBe(false);
    expect(issueEdit(issueAction(), { ...base, title: 'é'.repeat(100) }).valid).toBe(true);
    expect(issueEdit(issueAction(), { ...base, body: '\n' }).valid).toBe(false);
    expect(issueEdit(issueAction(), base).changed).toBe(false);
    expect(issueEdit(issueAction(), { ...base, title: `${base.title} ` }).changed).toBe(false);
  });
});
