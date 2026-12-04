import { describe, expect, it } from 'vitest';
import { findSecret } from '../memory/secrets.js';
import { findIssueSecret } from './issueSecrets.js';

/*
 * The keys and tokens below are built from pieces at run time: written out whole, they would look
 * like real ones to the secret scanners of the repository.
 */
const PAD = 'a1B2c3D4e5';
const SHA = '3f2a9c1e8b7d6f5a4c3b2a1e0d9c8b7a6f5e4d3c';
const AWS_LIKE = ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYEXAMPLEKEY'].join('/');
const JWT = [
  'eyJhbGciOiJIUzI1NiJ9',
  'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
  'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
].join('.');

/** What the memory's filter refuses: the issues' filter refuses it too, but for its exceptions. */
const REFUSED_BY_THE_MEMORY = [
  'mdp: soleil',
  'mdp : Soleil',
  'mot de passe : correcthorsebatterystaple',
  'password=hunter',
  'mdp: Ab&#12cd',
  'mdp: p@ss1',
  'mdp: P@ssword',
  'mdp : 12345678',
  'mdp: x1',
  'mdp: refusé',
  `token: ${SHA}`,
  // Built in two parts, here and below, so that the secret scanner does not take them for real ones.
  `clé API : ${'0123456789abcdef'.repeat(2)}`,
  `GITHUB_TOKEN=${SHA}`,
  JWT,
  '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----',
  '-----BEGIN RSA ' + 'PRIVATE KEY-----',
  'BEGIN EC ' + 'PRIVATE KEY',
  'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7',
  `sk-proj-${PAD.repeat(3)}`,
  `ghp_${PAD.repeat(4)}`,
  `gho_${PAD.repeat(4)}`,
  `xoxb-1234567890-${PAD}`,
  'mdp:\thunter2',
  'mdp :\n hunter2',
  'mot-de-passe: hunter2',
  'mdp=“hunter2”',
  'mdp: «hunter2»',
  'passwd: hunter2',
  'mdp: hunter-2024',
  'mdp: hunter.2024x',
  'mdp: hunter/2024',
  'le mot de passe du compte admin de prod est hunter2',
  'mot de passe du compte admin de la prod est hunter2',
  'password: CorrectHorse',
  'Mon mot de passe : hunter2 apparaît en clair.',
  'fix(mobile): mon mot de passe hunter2 apparaît',
  'Le mot de passe est Soleil!2024',
  "code d'accès = abc123",
  'Le digicode, code 4829, reste affiché.',
  'Le code de la porte : 4821.',
  'Mon PIN : 1234',
  "La clé API est a8f3k29x, je l'ai collée.",
  'Payé avec 4111 1111 1111 1111 hier.',
  'La valeur Zq8vN3kLp0Xr7TfB2mWy apparaît.',
  'API_KEY=a8f3k29x',
  'api_key: a8f3k29x',
  'apikey=a8f3k29x',
  `aws_secret_access_key=${AWS_LIKE}`,
  `AWS secret : ${AWS_LIKE}`,
];

/** What the memory's filter misses, and the issues' filter refuses. */
const REFUSED_BY_THE_ISSUES_ONLY = [
  'Le mot de passe est refusé : hunter2',
  `sk-proj-${'0123456789abcdef'.repeat(2)}`,
  'secret: hunter2',
  'pass: hunter2',
  'motdepasse: hunter2',
  'Bearer abcdef1234567890ab',
  'Virement vers GB82 WEST 1234 5698 7654 32 bloqué.',
  'IBAN GB82WEST12345698765432',
];

/** The exceptions: names of secrets without a value, codes of errors, commits. */
const ACCEPTED = [
  "Le code d'accès est refusé.",
  'Attendu : le mot de passe est masqué',
  'Le mot de passe est incorrect.',
  'Les mots de passe sont invalides.',
  'Le code PIN est expiré.',
  'Son mot de passe est oublié',
  'Le mot de passe demandé est affiché en clair.',
  'Le champ du mot de passe reste vide.',
  'Le jeton est accepté puis perdu.',
  "Le code d'accès n'est pas accepté.",
  "Le mot de passe n'est plus demandé.",
  'Le mot de passe ne marche pas.',
  'Le code ne fonctionne plus.',
  'Erreur code 500',
  'Le serveur répond code 404.',
  "Le code d'erreur 503 s'affiche.",
  'erreur 502 puis erreur 504',
  `Depuis le commit ${SHA}.`,
  'Depuis 3f2a9c1, ça casse.',
  'Erreur code 500 depuis 3f2a9c1e8b.',
  `Revenir à ${SHA.slice(0, 12)} règle le problème.`,
  'Le champ « mot de passe » déborde.',
  'Le jeton expire au bout de 3600 secondes.',
  'La clé du cache change en v0.4.0.',
  "- Version de l'appli : 0.4.0\n- Date : 2026-12-04",
  'GB82 WEST 1234 5698 7654 33',
  'Voir github.com/proprietaire/depot/issues/12345 et apps/server/src/tools.',
  `Voir https://github.com/proprietaire/depot/commit/${SHA}`,
];

describe('findIssueSecret', () => {
  it.each(REFUSED_BY_THE_MEMORY)('refuses « %s », as the memory does', (text) => {
    expect(findSecret(text)).toBeDefined();
    expect(findIssueSecret(text)).toBeDefined();
  });

  it.each(REFUSED_BY_THE_ISSUES_ONLY)('refuses « %s », which the memory lets through', (text) => {
    expect(findIssueSecret(text)).toBeDefined();
  });

  it.each(ACCEPTED)('lets « %s » through', (text) => {
    expect(findIssueSecret(text)).toBeUndefined();
  });

  it('names the kind of secret', () => {
    expect(findIssueSecret('mdp: soleil')).toBe('password');
    expect(findIssueSecret('IBAN GB82WEST12345698765432')).toBe('iban');
    expect(findIssueSecret('Bearer abcdef1234567890ab')).toBe('key');
  });

  it('never lets a value after a colon or an equals sign pass for a state', () => {
    expect(findIssueSecret('Le mot de passe : refusé')).toBeDefined();
    expect(findIssueSecret('mdp = masqué')).toBeDefined();
  });

  it('keeps a commit given as the value of a key', () => {
    expect(findIssueSecret(`Le jeton : ${SHA.slice(0, 20)}`)).toBeDefined();
    expect(findIssueSecret(`deploy_key=${SHA.slice(0, 7)}`)).toBeDefined();
  });
});
