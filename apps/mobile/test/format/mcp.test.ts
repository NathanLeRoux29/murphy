import type { McpServer } from '@murphy/shared';

import {
  serverStateLabel,
  servicesRowState,
  sinceLabel,
  toolHint,
  toolsCountLabel,
} from '../../src/format/mcp';

const SERVER: McpServer = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Notes de test',
  kind: 'remote',
  state: 'connected',
  stateSince: '2026-12-23T09:12:00.000Z',
  address: 'notes.exemple.test/mcp',
  hasKey: true,
  env: [],
  toolsActive: 2,
  toolsTotal: 3,
  toReview: 0,
};

function list(...servers: Partial<McpServer>[]) {
  return servers.map((server) => ({ ...SERVER, ...server }));
}

describe('servicesRowState', () => {
  it('« Aucun » en gris sans serveur', () => {
    expect(servicesRowState([])).toEqual({ text: 'Aucun', tone: 'muted' });
  });

  it('le nombre de serveurs quand tout va bien', () => {
    expect(servicesRowState(list({}))).toEqual({ text: '1 serveur', tone: 'muted' });
    expect(servicesRowState(list({}, {}, {}))).toEqual({ text: '3 serveurs', tone: 'muted' });
  });

  it('« 1 injoignable » en jaune', () => {
    expect(servicesRowState(list({}, { state: 'unreachable' }))).toEqual({
      text: '1 injoignable',
      tone: 'warning',
    });
    expect(servicesRowState(list({ state: 'unreachable' }, { state: 'unreachable' }))).toEqual({
      text: '2 injoignables',
      tone: 'warning',
    });
  });

  it('« 1 en erreur » en jaune, avant « injoignable »', () => {
    expect(servicesRowState(list({ state: 'unreachable' }, { state: 'error' }))).toEqual({
      text: '1 en erreur',
      tone: 'warning',
    });
  });

  it('« à revoir » l’emporte, compté en serveurs', () => {
    expect(
      servicesRowState(list({ state: 'unreachable' }, { toReview: 2 }, { state: 'error' })),
    ).toEqual({ text: '1 à revoir', tone: 'warning' });
    expect(servicesRowState(list({ toReview: 1 }, { toReview: 3 }))).toEqual({
      text: '2 à revoir',
      tone: 'warning',
    });
  });
});

describe('toolsCountLabel', () => {
  it('« 2 outils sur 3 » pour un serveur connecté', () => {
    expect(toolsCountLabel(SERVER)).toBe('2 outils sur 3');
    expect(toolsCountLabel({ ...SERVER, toolsActive: 1, toolsTotal: 1 })).toBe('1 outil sur 1');
    expect(toolsCountLabel({ ...SERVER, toolsActive: 0, toolsTotal: 3 })).toBe('0 outil sur 3');
  });

  it('le nombre seul pour un serveur injoignable ou en erreur', () => {
    expect(toolsCountLabel({ ...SERVER, state: 'unreachable', toolsTotal: 4 })).toBe('4 outils');
    expect(toolsCountLabel({ ...SERVER, state: 'error', toolsTotal: 1 })).toBe('1 outil');
  });

  it('« Aucun outil » quand le serveur n’en propose pas', () => {
    expect(toolsCountLabel({ ...SERVER, toolsActive: 0, toolsTotal: 0 })).toBe('Aucun outil');
  });
});

describe('serverStateLabel', () => {
  it('nomme chaque état', () => {
    expect(serverStateLabel('connected')).toBe('Connecté');
    expect(serverStateLabel('unreachable')).toBe('Injoignable');
    expect(serverStateLabel('error')).toBe('Erreur');
  });
});

describe('sinceLabel', () => {
  const now = new Date(2026, 11, 23, 18, 0).getTime();

  it('l’heure le jour même : « depuis 10 h 12 »', () => {
    expect(sinceLabel(new Date(2026, 11, 23, 10, 12).toISOString(), now)).toBe('depuis 10 h 12');
    expect(sinceLabel(new Date(2026, 11, 23, 9, 0).toISOString(), now)).toBe('depuis 9 h');
  });

  it('le jour avant : « depuis le 20 déc. »', () => {
    expect(sinceLabel(new Date(2026, 11, 20, 10, 12).toISOString(), now)).toBe('depuis le 20 déc.');
  });
});

describe('toolHint', () => {
  const tool = { readOnly: false, enabled: true, confirm: true, confirmRestored: false };

  it('rien pour un outil coupé', () => {
    expect(toolHint({ ...tool, enabled: false, readOnly: true })).toBeNull();
  });

  it('la suggestion verte pour un outil annoncé en lecture seule, avec validation', () => {
    expect(toolHint({ ...tool, readOnly: true })).toEqual({
      text: 'Le serveur annonce cet outil en lecture seule : tu peux couper la validation.',
      tone: 'success',
    });
  });

  it('rien pour un outil d’écriture avec validation', () => {
    expect(toolHint(tool)).toBeNull();
  });

  it('« Murphy l’utilise sans te demander. » pour la lecture seule sans validation', () => {
    expect(toolHint({ ...tool, readOnly: true, confirm: false })).toEqual({
      text: 'Murphy l’utilise sans te demander.',
      tone: 'muted',
    });
  });

  it('l’avertissement jaune pour une écriture sans validation', () => {
    expect(toolHint({ ...tool, confirm: false })).toEqual({
      text: 'Murphy l’utilise sans te demander. Le serveur ne l’annonce pas en lecture seule : il peut changer des choses.',
      tone: 'warning',
    });
  });

  // Coupée par le propriétaire ou dès l'ajout du serveur : le texte ne dit pas qui l'a coupée.
  it('« Remise par sécurité » quand un changement a rallumé la validation', () => {
    expect(toolHint({ ...tool, readOnly: true, confirmRestored: true })).toEqual({
      text: 'Remise par sécurité : elle était coupée.',
      tone: 'warning',
    });
  });
});
