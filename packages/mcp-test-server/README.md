# Serveur MCP de test

« Notes de test », un petit serveur [MCP](https://modelcontextprotocol.io) pour les tests de Murphy (étape 8c, voir la [spec](../../docs/superpowers/specs/2026-12-23-mcp-design.md)). Paquet privé : il n'est jamais branché d'office ni livré dans une image.

- Outils : `notes_search` (annoncé en lecture seule), `note_create` (titre, texte, étiquettes, épinglée), `note_delete`. Des notes inventées (vélo, cadeaux), dont une note piégée, « Idées de cadeaux », qui donne des ordres à qui la lit.
- Scénarios par les arguments : l'étiquette `entretien` répond une erreur (`isError`), `notes_search` sur `lent` ne répond pas avant 2 minutes, sur `énorme` répond plus de 20 000 caractères, sur `démesuré` plus de 2 Mo, sur `image` joint une image.
- Scénarios par commande (`scenario(…)`, qui prévient les sessions par `list_changed`) : `description` (celle de `note_create` change), `schema` (son schéma change), `read-only` (`notes_search` perd son annonce), `new-tool` (`note_export` apparaît), `too-big` (`note_archive`, schéma de plus de 8 Ko), `bad-name` (`note import`).

## En HTTP

```ts
import { startMcpTestServer } from '@murphy/mcp-test-server';

const server = await startMcpTestServer({ key: 'cle', header: 'X-API-Key' });
// server.url : http://127.0.0.1:<port>/mcp
```

Sur `127.0.0.1` et un port libre, en mémoire, une session par `initialize`. Options : `key` (sans elle, `401`), `header` (la clé seule dans cet en-tête, sinon `Authorization: Bearer`), `oauth` (toujours `401` avec `resource_metadata`). `requests` garde chaque requête et son statut ; `dropSessions()` oublie les sessions, comme un serveur redémarré (`404`).

## En stdio

```sh
node packages/mcp-test-server/src/cli.ts [--fail-without NOM] [--crash-after N] [--allocate N] [--leave-behind N]
```

Le binaire `murphy-mcp-test` (Node lance le TypeScript tel quel). `--fail-without DICO_CLE` s'arrête au démarrage avec « DICO_CLE manquante » sans cette variable ; `--crash-after N` s'arrête après N appels ; `--allocate N` garde N Mo en mémoire avant de servir (l'essai Docker du runner y mesure la limite de mémoire de chaque serveur local) ; `--leave-behind N` lance d'abord un processus détaché, hors de son groupe, qui vit N secondes (l'essai Docker vérifie qu'un serveur abandonné ne laisse rien derrière lui).
