# MediaMTX

Gladys surveille les flux vidéo de votre propre serveur [MediaMTX](https://mediamtx.org/)
(anciennement rtsp-simple-server) : quels flux sont en direct, combien de lecteurs, quel débit.
Une scène peut vous prévenir quand une caméra est coupée.

Intégration non officielle, sans lien avec le projet MediaMTX.

> Testé avec un vrai serveur MediaMTX 1.23.0, et la réponse d'un serveur 1.9.3, avec des flux de
> test. **Jamais testé avec une vraie caméra.**

L'intégration **ne fait que lire** : elle ne modifie rien dans MediaMTX, ne coupe aucun lecteur, et
aucune image ne passe par Gladys. Pour voir l'image d'une caméra dans Gladys, utilisez une autre
intégration (caméra RTSP, go2rtc, Frigate…).

## Préparer MediaMTX

Par défaut, l'API de MediaMTX est éteinte, et une fois allumée elle ne répond qu'à sa propre
machine. Dans `mediamtx.yml` :

1. Allumez l'API :

   ```yaml
   api: yes
   apiAddress: :9997
   ```

2. Ajoutez un utilisateur pour Gladys **à la fin** de la liste `authInternalUsers` déjà présente
   (gardez les autres) :

   ```yaml
   authInternalUsers:
     # … vos utilisateurs actuels …
     - user: gladys
       pass: choisissez-un-mot-de-passe
       permissions:
         - action: api
   ```

3. Avec Docker, publiez le port `9997` du conteneur. Ne l'ouvrez pas sur Internet : la permission
   « api » permet aussi de changer la configuration de MediaMTX et de lire les adresses de vos
   caméras. MediaMTX n'a pas de permission « lecture seule ».

## Configuration

- **Adresse de l'API de MediaMTX** : `http://192.168.1.20:9997`. Sans port, c'est 9997. Ce n'est pas
  l'adresse `rtsp://` d'un flux. Un chemin est accepté (derrière un proxy inverse).
- **Nom d'utilisateur** et **mot de passe** : ceux créés ci-dessus. Le mot de passe est gardé par
  Gladys dans sa base, jamais réaffiché, et envoyé seulement à MediaMTX. En `http://`, il traverse
  votre réseau local en clair.
- **Empreinte du certificat** : seulement avec `https://` (`apiEncryption: yes`) et un certificat
  auto-signé. Donnez l'empreinte SHA-256 affichée par
  `openssl x509 -in server.crt -noout -fingerprint -sha256`. Ce certificat est alors le seul accepté,
  et il est vérifié avant l'envoi du mot de passe.
- **Rafraîchissement** : toutes les 30 secondes par défaut (de 15 à 3600).

Enregistrez, puis ajoutez les flux qui vous intéressent depuis l'onglet **Découverte**.

## Ce que vous obtenez

**Chaque flux** (un « path » de MediaMTX) :

| Valeur   | Sens                                                                                    |
| -------- | --------------------------------------------------------------------------------------- |
| Live     | 1 : la vidéo arrive en ce moment ; 0 : non                                              |
| Viewers  | nombre de lecteurs (Gladys n'en est pas un ; un enregistreur ou une page web en est un) |
| Received | débit reçu de la caméra, en kb/s                                                        |
| Sent     | débit envoyé aux lecteurs, en kb/s                                                      |

**Le serveur** : flux en direct, flux hors ligne, et les totaux (lecteurs, débits) de tous ses
chemins, ajoutés à Gladys ou non.

Le débit est calculé entre deux lectures : il apparaît à la deuxième. Quand un flux démarre ou
redémarre, l'appareil garde son débit précédent jusqu'à la lecture suivante.

### Le badge de l'appareil

- **local** : MediaMTX répond et le flux va bien (ou dort, s'il est à la demande) ;
- **local avec un point orange** : MediaMTX répond, mais le flux n'a pas de vidéo ou n'est plus dans
  MediaMTX ;
- **injoignable** : MediaMTX lui-même ne peut pas être lu. Les valeurs affichées sont alors les
  dernières connues, pas les actuelles.

### Les flux « à la demande »

Un flux réglé avec `sourceOnDemand` ou `runOnDemand` n'a de la vidéo que si quelqu'un le regarde. Sans
lecteur, il est **en veille** : Live vaut 0, mais il n'est pas compté hors ligne et ne déclenche
aucune scène. Gladys ne peut donc pas savoir si une caméra à la demande est en panne. Pour
surveiller une caméra, mettez `sourceOnDemand: no`.

Un flux « toujours disponible » (`alwaysAvailable`) qui joue son image « STREAM IS OFFLINE » compte
comme hors ligne.

## Scènes

- **Caméra ou flux coupé** : plus de vidéo sur un flux ajouté à Gladys, vue par **deux lectures de
  suite** (30 à 60 secondes avec le réglage par défaut), ou chemin disparu de MediaMTX. Filtres : le
  flux, la raison. Variables : `name` (nom du flux) et `reason` (`no_video` ou `removed`).
- **Caméra ou flux de retour** : la vidéo arrive de nouveau. Variable : `name`.

À savoir :

- une coupure plus courte que l'intervalle peut passer inaperçue ;
- quand **MediaMTX lui-même** ne répond plus, aucune scène ne part : Gladys ne sait plus rien des
  caméras. Une caméra coupée pendant ce temps est signalée au retour de MediaMTX, si elle l'est
  encore ;
- un flux déjà coupé quand vous l'ajoutez ne déclenche rien ; son arrivée, oui ;
- si Gladys n'accepte pas l'événement, il est renvoyé à la lecture suivante, tant que l'état n'a pas
  changé. Si sa réponse s'est perdue, la scène peut partir deux fois.

## Widget

**Flux MediaMTX** liste les flux ajoutés à Gladys, ceux qui sont coupés en premier, avec les lecteurs
et le débit reçu (10 lignes au plus). Quand MediaMTX ne peut pas être lu, le widget le dit et ne
montre aucun ancien état.

## Dépannage

- **« MediaMTX demande un utilisateur »** : créez l'utilisateur ci-dessus et saisissez-le ici.
- **« MediaMTX a refusé l'utilisateur ou le mot de passe »** : MediaMTX donne la même réponse pour un
  mauvais mot de passe et pour un utilisateur sans la permission `api`. Le même mot de passe n'est
  plus envoyé tant que vous n'enregistrez pas la configuration ou n'appuyez pas sur **Tester la
  connexion**, même après un redémarrage. Si MediaMTX vérifie ses utilisateurs auprès d'un autre
  serveur (`authMethod: http` ou `jwt`), une panne de celui-ci donne aussi ce message. Les jetons JWT
  ne sont pas gérés.
- **« connection refused »** : l'API est éteinte (`api: yes`), ou le port n'est pas publié.
- **« pas l'API de contrôle »** : l'adresse mène à un autre serveur, ou à un autre port de MediaMTX
  (8888 et 8889 sont les pages vidéo).
- **Un flux manque dans la Découverte** : elle propose 200 flux au plus, par ordre alphabétique ; un
  chemin réglé comme une redirection (`source: redirect`) n'est pas proposé.

## Vie privée

- Le nom des flux apparaît dans Gladys. Si un nom de chemin contient une clé secrète, renommez-le.
- Pour savoir quels flux sont à la demande, l'intégration lit les réglages des chemins. MediaMTX y
  met les adresses et mots de passe de vos caméras : ils sont écartés aussitôt, et n'apparaissent ni
  dans les journaux, ni dans `/data`, ni dans le statut, le widget ou les scènes.
- `/data` garde le nom des flux ajoutés, le dernier état signalé aux scènes, l'heure de la dernière
  lecture et, après un refus, deux marques de 8 bits qui servent à reconnaître le mot de passe refusé.

## Limites

Un serveur MediaMTX par intégration ; 2000 chemins lus au plus. Un chemin renommé dans MediaMTX est un
nouveau flux pour Gladys.

MediaMTX et son logo appartiennent au projet MediaMTX (bluenviron). Intégration non officielle, non
affiliée ni approuvée par ce projet.
