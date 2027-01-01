// -----------------------------------------------------------------------------
// Runtime texts shown in Gladys, { en, fr }. None holds a password, the
// address of a camera nor a text sent by the server. The text of an outage is
// fixed (no countdown): it does not change while the outage lasts.
// -----------------------------------------------------------------------------

import { CLASSES } from './constants.js';

const both = (en, fr) => ({ en, fr });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** French: 0 and 1 are singular. */
const pluriel = (n, word) => `${n} ${word}${n < 2 ? '' : 's'}`;

/** Why a read failed, in a few words. */
export function reasonOf(err) {
  switch (err?.kind) {
    case 'network':
      return both(err.message, `pas de connexion (${err.message})`);
    case 'timeout':
      return both('no answer in time', 'pas de réponse à temps');
    case 'tls':
      return both(
        'certificate refused (self-signed: type its fingerprint)',
        'certificat refusé (auto-signé : saisissez son empreinte)',
      );
    case 'pin':
      return both(
        'the certificate is not the one of the fingerprint typed',
        "le certificat n'est pas celui de l'empreinte saisie",
      );
    case 'size':
      return both('answer too large', 'réponse trop grande');
    case 'format':
      return both('not an answer of MediaMTX', 'pas une réponse de MediaMTX');
    case 'redirect':
      return both('redirection (wrong address?)', 'redirection (mauvaise adresse ?)');
    case 'http':
      if (err.status === 404) {
        return both('not the Control API (HTTP 404)', "pas l'API de contrôle (HTTP 404)");
      }
      // The answer of an https server to an http request, and of the RTSP port.
      if (err.status === 400) {
        return both(
          'HTTP 400 (another port, or https:// needed?)',
          'HTTP 400 (un autre port, ou https:// nécessaire ?)',
        );
      }
      return both(`HTTP ${err.status}`, `HTTP ${err.status}`);
    default:
      return both('error', 'erreur');
  }
}

/** 850 -> 850 kb/s; 2400 -> 2.4 Mb/s (2,4 in French). */
export function formatRate(kbps) {
  if (kbps < 1000) return both(`${kbps} kb/s`, `${kbps} kb/s`);
  const mbps = (kbps / 1000).toFixed(1);
  return both(`${mbps} Mb/s`, `${mbps.replace('.', ',')} Mb/s`);
}

export const T = {
  status: {
    address_empty: both(
      'Type the address of the MediaMTX API in the configuration (e.g. http://192.168.1.20:9997).',
      "Saisissez l'adresse de l'API de MediaMTX dans la configuration (ex. http://192.168.1.20:9997).",
    ),
    address_invalid: both(
      'The address is not valid: http://<IP or name>:9997 expected (not an rtsp:// address).',
      "L'adresse n'est pas valide : http://<IP ou nom>:9997 attendu (pas une adresse rtsp://).",
    ),
    address_credentials: both(
      'Put no user name nor password in the address: use the fields below it.',
      "Ne mettez ni utilisateur ni mot de passe dans l'adresse : utilisez les champs dessous.",
    ),
    username_missing: both(
      'A password without a user name: type the user name too.',
      "Un mot de passe sans nom d'utilisateur : saisissez aussi l'utilisateur.",
    ),
    password_missing: both(
      'Type the password of this user.',
      'Saisissez le mot de passe de cet utilisateur.',
    ),
    credentials_invalid: both(
      'The user name or the password is too long or holds a character that cannot be sent.',
      "L'utilisateur ou le mot de passe est trop long ou contient un caractère impossible à envoyer.",
    ),
    fingerprint_invalid: both(
      'The certificate fingerprint is not valid: 64 hexadecimal digits (SHA-256) expected.',
      "L'empreinte du certificat n'est pas valide : 64 chiffres hexadécimaux (SHA-256) attendus.",
    ),
    fingerprint_http: both(
      'A certificate fingerprint needs an https:// address.',
      'Une empreinte de certificat demande une adresse https://.',
    ),
    configUnread: both(
      'The configuration could not be read from Gladys: tried again on its own.',
      "La configuration n'a pas pu être lue depuis Gladys : nouvel essai automatique.",
    ),
    dataUnreadable: both(
      'The state file of the integration (/data) cannot be read: tried again every 10 s.',
      "Le fichier d'état de l'intégration (/data) est illisible : relu toutes les 10 s.",
    ),
    connecting: both('Connecting to MediaMTX...', 'Connexion à MediaMTX...'),
    refused: both(
      'MediaMTX refused the user name or the password, this user has no "api" permission, or the authentication server of MediaMTX does not answer: correct it, then save or press "Test the connection" (nothing is tried again until then).',
      "MediaMTX a refusé l'utilisateur ou le mot de passe, cet utilisateur n'a pas la permission « api », ou le serveur d'authentification de MediaMTX ne répond pas : corrigez, puis enregistrez ou appuyez sur « Tester la connexion » (rien n'est réessayé d'ici là).",
    ),
    needsUser: both(
      'MediaMTX asks for a user: by default its API only answers to its own machine. Create a user with the "api" permission (see the documentation).',
      "MediaMTX demande un utilisateur : par défaut, son API ne répond qu'à sa propre machine. Créez un utilisateur avec la permission « api » (voir la documentation).",
    ),
    paused: both(
      'The server asked to wait before the next read: tried again on its own.',
      "Le serveur a demandé d'attendre avant la prochaine lecture : nouvel essai automatique.",
    ),
    failed: (err) => {
      const r = reasonOf(err);
      return both(
        `MediaMTX cannot be read: ${r.en}. Tried again on its own.`,
        `MediaMTX ne peut pas être lu : ${r.fr}. Nouvel essai automatique.`,
      );
    },
    ok: ({ version, live, total, hidden, blind }) => {
      const name = version ? `MediaMTX ${version}` : 'MediaMTX';
      const more = hidden > 0;
      return both(
        `${name} connected: ${live} live out of ${plural(total, 'stream')}.${more ? ` ${hidden} not offered in the Discovery (too many, or an unusual name).` : ''}${blind?.en ?? ''}`,
        `${name} connecté : ${live} en direct sur ${total} flux.${more ? ` ${hidden} non proposé(s) dans la Découverte (trop nombreux, ou nom inhabituel).` : ''}${blind?.fr ?? ''}`,
      );
    },
  },
  /** Why a stream without video cannot be told from a stream on standby (after the status). */
  blind: {
    off: both(
      '\nStreams on demand are not recognised (option off): a stream without video is "on standby or cut" and does not start the scene "cut".',
      '\nLes flux à la demande ne sont pas reconnus (option désactivée) : un flux sans vidéo est « en veille ou coupé » et ne lance pas la scène « coupé ».',
    ),
    refused: (status) =>
      both(
        `\nThe server refuses to give the settings of the streams (HTTP ${status}), so streams on demand are not recognised: a stream without video is "on standby or cut" and does not start the scene "cut".`,
        `\nLe serveur refuse de donner les réglages des flux (HTTP ${status}), donc les flux à la demande ne sont pas reconnus : un flux sans vidéo est « en veille ou coupé » et ne lance pas la scène « coupé ».`,
      ),
    some: (n) =>
      both(
        `\n${n} without video: on standby or cut, not known at the moment.`,
        `\n${n} sans vidéo : en veille ou coupé(s), pas connu pour le moment.`,
      ),
  },
  transport: {
    offline: both(
      'No video: the camera or the program that sends this stream gives nothing to MediaMTX.',
      'Pas de vidéo : la caméra ou le programme qui envoie ce flux ne donne rien à MediaMTX.',
    ),
    removed: both(
      'This path is not in MediaMTX at the moment.',
      "Ce chemin n'est pas dans MediaMTX en ce moment.",
    ),
    unsure: both(
      'No video: on standby or cut, Gladys cannot tell. It does not start the scene "cut".',
      'Pas de vidéo : en veille ou coupé, Gladys ne peut pas le savoir. La scène « coupé » ne part pas.',
    ),
    uncounted: both(
      '"Streams offline" is not up to date: some streams without video may just be on standby.',
      "« Streams offline » n'est pas à jour : des flux sans vidéo sont peut-être seulement en veille.",
    ),
    down: both(
      'MediaMTX cannot be read: the values are the last known ones, not the current ones.',
      'MediaMTX ne peut pas être lu : les valeurs sont les dernières connues, pas les actuelles.',
    ),
  },
  widget: {
    live: both('Live', 'En direct'),
    offline: both('Offline', 'Hors ligne'),
    viewers: both('Viewers', 'Lecteurs'),
    waiting: both('Waiting for the first read.', 'En attente de la première lecture.'),
    down: both(
      'MediaMTX cannot be read: the state of the streams is not known.',
      "MediaMTX ne peut pas être lu : l'état des flux n'est pas connu.",
    ),
    empty: both(
      'Add streams from the Discovery tab of the integration.',
      "Ajoutez des flux depuis l'onglet Découverte de l'intégration.",
    ),
    more: (n) => both(`and ${n} more`, `et ${n} de plus`),
    classes: {
      [CLASSES.LIVE]: both('Live', 'En direct'),
      [CLASSES.STANDBY]: both('On standby (on demand)', 'En veille (à la demande)'),
      [CLASSES.OFFLINE]: both('Offline', 'Hors ligne'),
      [CLASSES.REMOVED]: both('Not in MediaMTX', 'Absent de MediaMTX'),
      [CLASSES.UNSURE]: both('On standby or cut', 'En veille ou coupé'),
      [CLASSES.UNKNOWN]: both('Not known', 'Non connu'),
    },
    /** "Live · 2 viewers · 1.2 Mb/s" (40 characters at most). */
    liveRow: (readers, kbps) => {
      const r = kbps === null ? null : formatRate(kbps);
      const line = (label, viewers, speed) => [label, viewers, speed].filter(Boolean).join(' · ');
      return both(
        line('Live', readers === null ? null : plural(readers, 'viewer'), r?.en),
        line('En direct', readers === null ? null : pluriel(readers, 'lecteur'), r?.fr),
      );
    },
  },
  test: {
    ok: ({ live, total }) =>
      both(
        `MediaMTX answers: ${live} live out of ${total}. Add the streams from the Discovery tab.`,
        `MediaMTX répond : ${live} en direct sur ${total}. Ajoutez les flux depuis l'onglet Découverte.`,
      ),
    recent: ({ live, total }) =>
      both(
        `MediaMTX answered at the last read: ${live} live out of ${total} (no new read before the interval).`,
        `MediaMTX a répondu à la dernière lecture : ${live} en direct sur ${total} (pas de nouvelle lecture avant l'intervalle).`,
      ),
  },
  errors: {
    notConnected: 'MediaMTX is not connected: see the status of the integration',
    configChanged: 'The configuration changed meanwhile: try again',
    testTooLong: 'No answer within 25 s: see the status of the integration',
  },
};
