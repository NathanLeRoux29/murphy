import { photoSource } from '../../src/api/photos';

const TOKEN = 'code-secret-de-test-0123456789';
const settings = { serverUrl: 'http://h:3000/murphy', accessToken: TOKEN };
const PHOTO_ID = '00000000-0000-4000-8000-0000000000a1';

describe('photoSource', () => {
  it('charge la photo par GET /photos/:id, l’adresse du serveur gardant son chemin', () => {
    expect(photoSource(settings, PHOTO_ID).uri).toBe(`http://h:3000/murphy/photos/${PHOTO_ID}`);
  });

  it('met le code d’accès dans l’en-tête Authorization, jamais dans l’adresse', () => {
    const source = photoSource(settings, PHOTO_ID);

    expect(source.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
    expect(source.uri).not.toContain(TOKEN);
  });

  it('encode l’identifiant, ajouté à l’adresse tel quel', () => {
    expect(photoSource(settings, '../health?x=1').uri).toBe(
      'http://h:3000/murphy/photos/..%2Fhealth%3Fx%3D1',
    );
  });
});
