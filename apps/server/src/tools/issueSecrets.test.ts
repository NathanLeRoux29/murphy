import { describe, expect, it } from 'vitest';
import { findIssueSecret } from './issueSecrets.js';

describe('findIssueSecret', () => {
  it.each([
    ['a password given after a colon', 'Mon mot de passe : hunter2 apparaît en clair.', 'password'],
    ['a password given in a title', 'fix(mobile): mon mot de passe hunter2 apparaît', 'password'],
    ['a password with symbols', 'Le mot de passe est Soleil!2024', 'password'],
    ['an access code given after an equals sign', "code d'accès = abc123", 'code'],
    ['a code of four digits', 'Le digicode, code 4829, reste affiché.', 'code'],
    ['a door code given after a colon', 'Le code de la porte : 4821.', 'code'],
    ['a PIN', 'Mon PIN : 1234', 'code'],
    ['an API key given', "La clé API est a8f3k29x, je l'ai collée.", 'key'],
    ['a classic GitHub token', `Le jeton ghp_${'a1B2c3D4e5'.repeat(3)} fuit.`, 'key'],
    ['a fine-grained GitHub token', `github_pat_${'a1B2c3D4e5'.repeat(3)}`, 'key'],
    ['an sk- key', `Clé : sk-${'a1B2c3D4e5'.repeat(3)}`, 'key'],
    ['an AWS access key', 'AKIAIOSFODNN7EXAMPLE', 'key'],
    ['a card number', 'Payé avec 4970 1012 3456 7893 hier.', 'card'],
    ['an IBAN', 'Virement vers GB82 WEST 1234 5698 7654 32 bloqué.', 'iban'],
    ['an IBAN in one block', 'IBAN GB82WEST12345698765432', 'iban'],
    ['a long random string', 'La valeur Zq8vN3kLp0Xr7TfB2mWy apparaît.', 'random'],
  ])('finds %s', (_, text, kind) => {
    expect(findIssueSecret(text)).toBe(kind);
  });

  it.each([
    ['an access code refused', "Le code d'accès est refusé."],
    ['a password hidden, as expected', 'Attendu : le mot de passe est masqué'],
    ['an error code', 'Erreur code 500'],
    ['an HTTP code', 'Le serveur répond code : 404.'],
    ['an error code named', "Le code d'erreur 503 s'affiche."],
    ['a full commit SHA', 'Depuis le commit 3f2a9c1e8b7d6f5a4c3b2a1e0d9c8b7a6f5e4d3c.'],
    ['a short commit SHA', 'Depuis 3f2a9c1, ça casse.'],
    ['a commit SHA after an error code', 'Erreur code 500 depuis 3f2a9c1e8b.'],
    ['a password field named', 'Le champ « mot de passe » déborde.'],
    ['a token that expires', 'Le jeton expire au bout de 3600 secondes.'],
    ['a version after a key', 'La clé du cache change en v0.4.0.'],
    ['the context of an issue', "- Version de l'appli : 0.4.0\n- Date : 2026-12-04"],
    ['an invalid IBAN', 'GB82 WEST 1234 5698 7654 33'],
  ])('lets %s through', (_, text) => {
    expect(findIssueSecret(text)).toBeUndefined();
  });
});
