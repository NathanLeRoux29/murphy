import { isPublicWebAddress } from '../../src/format/addresses';

describe('adresse publique d’une source', () => {
  it.each([
    'https://exemple.fr/crepes',
    'http://recettes.exemple.test/crepes?q=1#ancre',
    'HTTPS://EXEMPLE.FR',
    'https://www.exemple.fr:443/chemin',
    'https://xn--pple-43d.com/',
    'https://exemple.fr./',
    'https://8.8.8.8/',
    'https://1.1.1.1',
    'http://172.15.255.255',
    'http://172.32.0.1',
    'http://100.63.255.255',
    'http://100.128.0.1',
    'http://192.169.0.1',
    'https://[2606:4700:4700::1111]/',
    'https://[2a00:1450:4007:80f::200e]:443/',
  ])('%s est publique', (url) => {
    expect(isPublicWebAddress(url)).toBe(true);
  });

  it.each([
    // Noms qui désignent l'appareil ou le réseau de la maison.
    'http://localhost:8080/',
    'http://LOCALHOST',
    'http://appli.localhost/',
    'http://box/',
    'http://box./',
    // Tous les points de la fin sont retirés.
    'http://localhost../',
    'http://box.local.../',
    'http://127.0.0.1../',
    'http://nas.local/',
    'http://imprimante.lan/',
    'http://routeur.home/',
    'http://routeur.home.arpa/',
    'http://service.internal/',
    'http://wiki.intranet/',
    'http://pc.localdomain/',
    // IPv4 privées, locales, réservées.
    'http://127.0.0.1/',
    'http://127.255.255.254/',
    'http://10.0.0.5/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.1:8080/admin',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/',
    'http://100.127.255.255/',
    'http://0.0.0.0/',
    'http://192.0.0.1/',
    'http://192.0.2.10/',
    'http://198.18.0.1/',
    'http://198.51.100.1/',
    'http://203.0.113.1/',
    'http://224.0.0.1/',
    'http://255.255.255.255/',
    // Formes détournées qu'un navigateur lit comme 127.0.0.1 ou 192.168.0.1.
    'http://127.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0x7f.0.0.1/',
    'http://0177.0.0.1/',
    'http://0x.0.0.1/',
    'http://3232235521/',
    'http://127.0.0.1./',
    'http://%31%32%37.0.0.1/',
    'http://\uff11\uff12\uff17\uff0e\uff10\uff0e\uff10\uff0e\uff11/',
    'http://exemple.fr@192.168.1.1/',
    // Un caractère invisible (trait d'union conditionnel, espace sans chasse) est retiré.
    'http://127.0.0.\u00ad1/',
    'http://192.168.\u200b1.1/',
    'http://local\u00adhost/',
    'http://192.168.1.1\\@exemple.fr/',
    // IPv6 locales, privées, réservées, ou une IPv4 cachée dedans.
    'http://[::1]/',
    'http://[::]/',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[fe80::1]/',
    'http://[fe80::1%25wlan0]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[ff02::1]/',
    'http://[::ffff:192.168.1.1]/',
    'http://[::ffff:7f00:1]/',
    'http://[64:ff9b::7f00:1]/',
    'http://[2001:db8::1]/',
    'http://[2001::1]/',
    'http://[2002:c0a8:101::1]/',
  ])('%s n’est pas publique', (url) => {
    expect(isPublicWebAddress(url)).toBe(false);
  });

  it.each([
    'pas une adresse',
    'mailto:quelquun@exemple.fr',
    'javascript:alert(1)',
    'ftp://exemple.fr/',
    'http:///chemin',
    'http://[::1/',
    'http://[1::2::3]/',
    'http://[1:2:3:4:5:6:7:8:9]/',
    'http://[1:2:3]/',
    'http://[1::2:3:4:5:6:7:8]/',
    'http://[::ffff:999.1.1.1]/',
    'http://[zz::1]/',
    'http://256.0.0.1/',
    'http://1.2.3.4.5/',
    'http://08.0.0.1/',
    'http://0x1g.0.0.1/',
    'http://%zz.fr/',
  ])('%s n’est pas reconnue comme publique : illisible', (url) => {
    expect(isPublicWebAddress(url)).toBe(false);
  });
});
