/**
 * The characters that look like a letter of "server note", by that letter: those whose prototype is
 * that letter in Unicode's list of confusables (UTS #39, `confusables.txt`, version 18.0.0), in any
 * script, and a few more of Greek and Latin (epsilon, eta, tau, Cyrillic te, small capital r).
 * Left out, as `folded` already brings them back to one of these or to the letter itself: the
 * characters whose compatibility decomposition, accents dropped, or lower case gives one (bold or
 * full-width letters, Arabic presentation forms, capitals of the small letters below).
 */
const LOOK_ALIKES_OF: Readonly<Record<string, string>> = {
  s:
    '\u01BD\u0455\u054F\u0D1F\u10BD\u10FD\u13D5\uA4E2\uA576\uA731\uABAA\u{10296}' +
    '\u{10448}\u{118C1}\u{16AD6}\u{16F3A}\u{1CCE8}',
  e:
    '\u03B5\u0435\u04BD\u13AC\u212E\u22FF\u2D39\uA4F0\uA5CB\uAB32\u{10286}\u{118A6}' +
    '\u{118AE}\u{1CCDA}\u{1DF81}',
  n: '\u039D\u03B7\u0578\u057C\u2C9A\uA4E0\u{10513}\u{11ABE}\u{1CCE3}',
  r:
    '\u024C\u0280\u0433\u13A1\u13D2\u1587\u1D26\u2C85\uA4E3\uAB47\uAB48\uAB81' +
    '\u{104B4}\u{16A19}\u{16F35}\u{1CCE7}\u{1D216}',
  v:
    '\u03BD\u0475\u05D8\u0667\u06F7\u142F\u1D20\u2228\u22C1\u2D38\uA4E6\uA6DF\uABA9' +
    '\u{1051D}\u{10C1F}\u{11706}\u{118C0}\u{16F08}\u{1CCEB}\u{1CEFC}\u{1D20D}' +
    '\u{1E145}',
  // The ASCII zero too: "n0te" reads as "note".
  o:
    '0\u03BF\u03C3\u03ED\u043E\u0585\u05E1\u0647\u0665\u06BE\u06C1\u06D5\u06F5' +
    '\u07C0\u07CB\u0840\u0966\u09E6\u0A66\u0AE6\u0B20\u0B66\u0BE6\u0C02\u0C66\u0C82' +
    '\u0CE6\u0D02\u0D20\u0D66\u0D82\u0E50\u0ED0\u101D\u1040\u10FF\u110B\u11BC\u12D0' +
    '\u17E0\u1A45\u1A80\u1A90\u1BEA\u1C82\u1D0F\u1D11\u2C9F\u2D54\u3007\uA4F3\uAB3D' +
    '\u{10292}\u{102AB}\u{1030F}\u{1042C}\u{104EA}\u{10516}\u{1092C}\u{10C17}' +
    '\u{10D07}\u{11124}\u{11302}\u{114D0}\u{118B5}\u{118C8}\u{118D7}\u{118E0}' +
    '\u{11DE0}\u{16AE9}\u{1CCE4}\u{1CCF0}\u{1E140}\u{1E2F0}',
  t:
    '\u03C4\u0442\u07E0\u13A2\u22A4\u27D9\u2CA6\u3112\u4E05\uA4D4\uA50B\u{10297}' +
    '\u{102B1}\u{10315}\u{118BC}\u{16F0A}\u{1CCE9}\u{1D373}\u{1F768}',
};

/** Each look-alike → the letter of "server note" it looks like. */
export const LOOK_ALIKES: ReadonlyMap<string, string> = new Map(
  Object.entries(LOOK_ALIKES_OF).flatMap(([letter, characters]) =>
    Array.from(characters, (character) => [character, letter] as const),
  ),
);
