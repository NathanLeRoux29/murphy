import {
  ApiError,
  failureFromErrorResponse,
  failureFromResponse,
  failureMessage,
  failureOf,
  messageOf,
  parseJsonBody,
  type ApiFailure,
} from '../../src/api/errors';

const SECRET = 'code-secret-de-test-0123456789';

function envelope(code: string, message: string): unknown {
  return { error: { code, message } };
}

const FRENCH_MESSAGES: [ApiFailure, string][] = [
  [{ kind: 'offline' }, 'Murphy fait dodo : impossible de joindre le serveur.'],
  [{ kind: 'unauthorized' }, "Code d'accès incorrect."],
  [{ kind: 'not_found' }, 'Conversation introuvable.'],
  [{ kind: 'invalid-response' }, 'Réponse illisible du serveur.'],
  [
    { kind: 'server', status: 409, code: 'conflict', message: 'Une réponse est déjà en cours.' },
    'Une réponse est déjà en cours.',
  ],
];

describe('ApiError', () => {
  it('est une Error nommée ApiError qui porte son échec', () => {
    const failure: ApiFailure = { kind: 'offline' };

    const error = new ApiError(failure);

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.name).toBe('ApiError');
    expect(error.failure).toBe(failure);
  });

  it.each(FRENCH_MESSAGES)('donne un message en français pour %j', (failure, message) => {
    const error = new ApiError(failure);

    expect(error.message).toBe(message);
    expect(String(error)).toBe(`ApiError: ${message}`);
  });
});

describe('failureMessage', () => {
  it.each(FRENCH_MESSAGES)('donne le message en français de %j', (failure, message) => {
    expect(failureMessage(failure)).toBe(message);
  });
});

describe('failureFromErrorResponse', () => {
  const options = { conversationRoute: false, secret: SECRET };

  it('donne unauthorized pour une 401, avec ou sans enveloppe', () => {
    expect(
      failureFromErrorResponse(401, envelope('unauthorized', "Code d'accès incorrect."), options),
    ).toEqual({ kind: 'unauthorized' });
    expect(failureFromErrorResponse(401, undefined, options)).toEqual({ kind: 'unauthorized' });
  });

  it('donne not_found pour une 404 avec enveloppe sur une route de conversation', () => {
    expect(
      failureFromErrorResponse(404, envelope('not_found', 'Conversation introuvable.'), {
        ...options,
        conversationRoute: true,
      }),
    ).toEqual({ kind: 'not_found' });
  });

  it('donne server pour une 404 avec enveloppe hors route de conversation', () => {
    expect(
      failureFromErrorResponse(404, envelope('not_found', 'Route introuvable.'), options),
    ).toEqual({ kind: 'server', status: 404, code: 'not_found', message: 'Route introuvable.' });
  });

  it.each([
    [400, 'invalid_request', 'Le titre doit contenir entre 1 et 120 caractères.'],
    [409, 'conflict', 'Rien à réessayer.'],
    [429, 'rate_limited', 'Trop de requêtes. Réessaie dans un instant.'],
    [500, 'internal', 'Erreur interne du serveur.'],
  ])('donne server pour une %i avec enveloppe', (status, code, message) => {
    expect(failureFromErrorResponse(status, envelope(code, message), options)).toEqual({
      kind: 'server',
      status,
      code,
      message,
    });
  });

  it('garde le motif de l’enveloppe, pour que l’écran choisisse où dire l’erreur', () => {
    const body = {
      error: {
        code: 'unavailable',
        message: 'Notes de test ne répond pas.',
        reason: 'unreachable',
      },
    };
    expect(failureFromErrorResponse(502, body, options)).toEqual({
      kind: 'server',
      status: 502,
      code: 'unavailable',
      message: 'Notes de test ne répond pas.',
      reason: 'unreachable',
    });
  });

  it('garde la dernière ligne et le code de sortie d’un serveur local arrêté au démarrage', () => {
    const body = {
      error: {
        code: 'unavailable',
        message: 'Le serveur s’est arrêté au démarrage.',
        reason: 'crashed',
        lastLine: 'DICO_CLE manquante',
        exitCode: 1,
      },
    };
    expect(failureFromErrorResponse(502, body, options)).toEqual({
      kind: 'server',
      status: 502,
      code: 'unavailable',
      message: 'Le serveur s’est arrêté au démarrage.',
      reason: 'crashed',
      lastLine: 'DICO_CLE manquante',
      exitCode: 1,
    });
  });

  it('donne offline pour une 5xx sans enveloppe (503 de Fastify pendant l’arrêt, proxy)', () => {
    const fastify503 = {
      error: 'Service Unavailable',
      message: 'Service Unavailable',
      statusCode: 503,
    };

    expect(failureFromErrorResponse(503, fastify503, options)).toEqual({ kind: 'offline' });
    expect(failureFromErrorResponse(502, undefined, options)).toEqual({ kind: 'offline' });
  });

  it('place la limite des 5xx à 500 inclus', () => {
    expect(failureFromErrorResponse(500, undefined, options)).toEqual({ kind: 'offline' });
    expect(failureFromErrorResponse(499, undefined, options)).toEqual({
      kind: 'invalid-response',
    });
  });

  it('donne invalid-response pour une autre erreur sans enveloppe', () => {
    expect(failureFromErrorResponse(404, undefined, options)).toEqual({
      kind: 'invalid-response',
    });
    expect(failureFromErrorResponse(400, { error: 'Bad Request' }, options)).toEqual({
      kind: 'invalid-response',
    });
  });

  it('donne invalid-response pour une enveloppe au code inconnu', () => {
    expect(
      failureFromErrorResponse(418, envelope('teapot', 'Je suis une théière.'), options),
    ).toEqual({ kind: 'invalid-response' });
  });

  it('masque le code d’accès si le serveur le renvoie dans son message', () => {
    const failure = failureFromErrorResponse(
      400,
      envelope('invalid_request', `Code ${SECRET} refusé, ${SECRET}.`),
      options,
    );

    expect(failure).toEqual({
      kind: 'server',
      status: 400,
      code: 'invalid_request',
      message: 'Code •••• refusé, ••••.',
    });
  });

  it('masque aussi le code d’accès dans la dernière ligne d’un serveur local', () => {
    const body = {
      error: {
        code: 'unavailable',
        message: 'Le serveur s’est arrêté au démarrage.',
        reason: 'crashed',
        lastLine: `jeton ${SECRET} refusé`,
        exitCode: 1,
      },
    };
    expect(failureFromErrorResponse(502, body, options)).toMatchObject({
      lastLine: 'jeton •••• refusé',
    });
  });

  it('ne touche pas au message quand le code est vide', () => {
    expect(
      failureFromErrorResponse(409, envelope('conflict', 'Rien à réessayer.'), {
        ...options,
        secret: '',
      }),
    ).toEqual({ kind: 'server', status: 409, code: 'conflict', message: 'Rien à réessayer.' });
  });
});

function response(body: string, status: number, contentType?: string): Response {
  return new Response(body, {
    status,
    headers: contentType === undefined ? {} : { 'content-type': contentType },
  });
}

describe('parseJsonBody', () => {
  it('lit un corps JSON', () => {
    expect(parseJsonBody(response('{"a":1}', 200, 'application/json'), '{"a":1}')).toEqual({
      a: 1,
    });
  });

  it.each([
    'application/json; charset=utf-8',
    'Application/JSON',
    ' application/json ; charset=utf-8',
  ])('reconnaît le type de contenu %j', (contentType) => {
    expect(parseJsonBody(response('', 200, contentType), '[1]')).toEqual([1]);
  });

  it.each([['text/html'], ['application/jsonx'], ['text/plain; application/json']])(
    'refuse le type de contenu %j',
    (contentType) => {
      expect(parseJsonBody(response('', 200, contentType), '[1]')).toBeUndefined();
    },
  );

  it('refuse une réponse sans type de contenu', () => {
    expect(parseJsonBody(response('', 200), '[1]')).toBeUndefined();
  });

  it('refuse un corps qui n’est pas du JSON', () => {
    expect(parseJsonBody(response('', 200, 'application/json'), '{"a":')).toBeUndefined();
  });
});

describe('failureFromResponse', () => {
  const options = { conversationRoute: true, secret: SECRET };

  it('détecte le JSON, le lit et applique la même règle que failureFromErrorResponse', () => {
    const text = JSON.stringify(envelope('conflict', 'Une réponse est déjà en cours.'));

    expect(failureFromResponse(response(text, 409, 'application/json'), text, options)).toEqual({
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Une réponse est déjà en cours.',
    });
  });

  it('donne not_found pour une 404 avec enveloppe sur une route de conversation', () => {
    const text = JSON.stringify(envelope('not_found', 'Conversation introuvable.'));

    expect(failureFromResponse(response(text, 404, 'application/json'), text, options)).toEqual({
      kind: 'not_found',
    });
  });

  it('ignore une enveloppe servie avec un autre type de contenu', () => {
    const text = JSON.stringify(envelope('internal', 'Erreur interne du serveur.'));

    expect(failureFromResponse(response(text, 500, 'text/html'), text, options)).toEqual({
      kind: 'offline',
    });
    expect(failureFromResponse(response(text, 409, 'text/html'), text, options)).toEqual({
      kind: 'invalid-response',
    });
  });

  it('masque le code d’accès dans le message du serveur', () => {
    const text = JSON.stringify(envelope('invalid_request', `Code ${SECRET}.`));

    expect(failureFromResponse(response(text, 400, 'application/json'), text, options)).toEqual({
      kind: 'server',
      status: 400,
      code: 'invalid_request',
      message: 'Code ••••.',
    });
  });
});

describe('failureOf', () => {
  it('rend l’échec porté par une ApiError', () => {
    expect(failureOf(new ApiError({ kind: 'not_found' }))).toEqual({ kind: 'not_found' });
  });

  it.each([new Error('autre'), new TypeError('Network request failed'), 'texte', undefined])(
    'traite toute autre erreur comme un serveur injoignable : %p',
    (error) => {
      expect(failureOf(error)).toEqual({ kind: 'offline' });
    },
  );
});

describe('messageOf', () => {
  it('dit en français l’échec d’une erreur : le message du serveur, ou celui de l’appli', () => {
    expect(
      messageOf(
        new ApiError({ kind: 'server', status: 409, code: 'conflict', message: 'Déjà là.' }),
      ),
    ).toBe('Déjà là.');
    expect(messageOf(new Error('autre'))).toBe(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
  });
});
