# MediaMTX

Gladys surveille les flux vidéo de votre propre serveur [MediaMTX](https://mediamtx.org/)
(anciennement rtsp-simple-server) : quels flux sont en direct, combien de lecteurs, quel débit.
Une scène peut vous prévenir quand une caméra est coupée.

Intégration non officielle, sans lien avec le projet MediaMTX.

> Testé avec de vrais serveurs MediaMTX 1.23.0 et 1.9.3, avec des flux de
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
   caméras. MediaMTX n'a pas de permission « lecture seule ». Un proxy inverse peut limiter Gladys à
   ce qu'elle lit : `GET` sur `/v3/paths/list`, `/v3/info` et `/v3/config/paths/get/` (pour ce dernier,
   voir [Les flux « à la demande »](#les-flux--à-la-demande-)).

## Configuration

- **Adresse de l'API de MediaMTX** : `http://192.168.1.20:9997`. Sans port, c'est 9997. Ce n'est pas
  l'adresse `rtsp://` d'un flux. Un chemin est accepté (derrière un proxy inverse).
- **Nom d'utilisateur** et **mot de passe** : ceux créés ci-dessus. Le mot de passe est gardé par
  Gladys dans sa base, jamais réaffiché, et envoyé seulement à MediaMTX. En `http://`, il traverse
  votre réseau en clair : utilisez `https://` ou un réseau de confiance.
- **Empreinte du certificat** : seulement avec `https://` (`apiEncryption: yes`) et un certificat
  auto-signé. Donnez l'empreinte SHA-256 affichée par
  `openssl x509 -in server.crt -noout -fingerprint -sha256`. Ce certificat est alors le seul accepté,
  et il est vérifié avant l'envoi du mot de passe.
- **Reconnaître les flux à la demande** : cochée par défaut, voir
  [Les flux « à la demande »](#les-flux--à-la-demande-).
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

**Le serveur** : flux en direct, flux hors ligne, et les totaux (lecteurs, débits) de ses
chemins, ajoutés à Gladys ou non. Les chemins dont le nom dépasse 150 caractères sont laissés de côté.
« Streams offline » n'est pas mis à jour tant que Gladys ne peut pas distinguer un flux coupé d'un flux
en veille ; le badge du serveur le dit.

Le débit est calculé entre deux lectures : il apparaît à la deuxième. Quand un flux démarre ou
redémarre, l'appareil garde son débit précédent jusqu'à la lecture suivante.

### Le badge de l'appareil

- **local** : MediaMTX répond et le flux va bien (ou dort, s'il est à la demande) ;
- **local avec un point orange** : MediaMTX répond, mais le flux n'a pas de vidéo, n'est plus
  dans MediaMTX, ou est « en veille ou coupé » sans que Gladys puisse le savoir ; le message le
  précise ;
- **injoignable** : MediaMTX lui-même ne peut pas être lu. Les valeurs affichées sont alors les
  dernières connues, pas les actuelles.

### Les flux « à la demande »

Un flux réglé avec `sourceOnDemand` ou `runOnDemand` n'a de la vidéo que si quelqu'un le regarde. Sans
lecteur, il est **en veille** : Live vaut 0, mais il n'est pas compté hors ligne et ne déclenche
aucune scène. Gladys ne peut donc pas savoir si une caméra à la demande est en panne. Pour
surveiller une caméra, mettez `sourceOnDemand: no`.

Pour savoir quels flux sont à la demande, Gladys lit les **réglages du flux** dans MediaMTX : seulement
pour un flux sans vidéo, un flux à la fois, quand elle le voit sans vidéo pour la première fois, puis
une fois à chaque arrêt (et de nouveau après un enregistrement de la configuration, un appui sur
**Tester la connexion** ou un redémarrage de l'intégration). Elle le fait pour les flux que vous avez
ajoutés, et pour tous si vous avez ajouté le serveur, qui compte ceux qui sont hors ligne. Seul un oui
ou un non est gardé, en mémoire. Ces réglages peuvent contenir le mot de passe de la caméra : voir
[Vie privée](#vie-privée).

Dans deux cas, Gladys **ne peut pas distinguer** un flux coupé d'un flux en veille :

- vous avez décoché **Reconnaître les flux à la demande** : aucun réglage n'est lu ;
- le serveur les refuse (HTTP 401, 403 ou 404 : un proxy inverse, par exemple). Gladys redemande
  toutes les heures.

Un flux sans vidéo est alors « en veille ou coupé » : Live vaut 0, son badge a un point orange, le
statut de l'intégration dit pourquoi, et **la scène « Caméra ou flux coupé » ne part pas pour lui, même
si la caméra est vraiment coupée**. C'est aussi le cas d'un flux ajouté alors qu'il n'est pas dans
MediaMTX, tant que Gladys ne l'y a pas vu une fois.

Un flux « toujours disponible » (`alwaysAvailable`) qui joue son image « STREAM IS OFFLINE » compte
comme hors ligne, dans tous les cas : MediaMTX ne permet pas qu'il soit à la demande.

## Scènes

- **Caméra ou flux coupé** : plus de vidéo sur un flux ajouté à Gladys, vue par **deux lectures de
  suite** (30 à 60 secondes avec le réglage par défaut, comptées à partir du moment où MediaMTX voit
  lui-même que la vidéo s'est arrêtée, ce qui peut venir plus tard que la panne de la caméra), ou
  chemin disparu de MediaMTX. Elle ne part pas pour un flux à la demande, ni quand Gladys ne peut pas
  savoir (voir plus haut). Filtres : le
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
  serveur (`authMethod: http` ou `jwt`), une panne de celui-ci donne aussi ce message : appuyez sur **Tester la
  connexion** une fois qu'il est revenu. Les jetons JWT
  ne sont pas gérés.
- **« Le serveur a demandé d'attendre »** : le serveur, ou le proxy devant lui, a répondu « trop de
  requêtes » ou « indisponible » avec un délai. Gladys le respecte (de 1 minute à 6 heures), même après
  un redémarrage. Ce délai ne vaut pas pour une autre adresse.
- **« connection refused »** : l'API est éteinte (`api: yes`), ou le port n'est pas publié.
- **« pas l'API de contrôle »** : l'adresse mène à un autre serveur, ou à un autre port de MediaMTX
  (8888 et 8889 sont les pages vidéo).
- **Un flux manque dans la Découverte** : elle propose 200 flux au plus, par ordre alphabétique ; un
  chemin réglé comme une redirection (`source: redirect`) n'est pas proposé.

## Vie privée

- Le nom des flux apparaît dans Gladys. Si un nom de chemin contient une clé secrète, renommez-le.
- Pour savoir si un flux sans vidéo est à la demande, l'intégration lit les réglages de ce flux (quand :
  voir plus haut). Ce que MediaMTX envoie avec eux dépend de sa version :
  - **avant 1.20.1** : tout en clair, mots de passe compris (vu sur un serveur 1.9.3 : l'adresse de la
    caméra avec son utilisateur et son mot de passe) ;
  - **à partir de 1.20.1** : les réglages de mot de passe sont masqués, mais pas ceux contenus dans les
    adresses ;
  - **à partir de 1.21.4** : l'utilisateur et le mot de passe contenus dans les adresses sont masqués
    aussi (vu sur un serveur 1.23.0). Le texte d'une commande `runOnDemand` ne l'est pas : un mot de
    passe écrit là est envoyé.
- En `http://`, ce que MediaMTX envoie traverse votre réseau en clair. Utilisez un MediaMTX récent,
  `https://` ou un réseau de confiance ; ou décochez **Reconnaître les flux à la demande**, et aucun
  réglage n'est lu.
- De ces réglages, seul « à la demande : oui ou non » est gardé, en mémoire. Le reste est écarté
  aussitôt, et n'apparaît ni dans les journaux, ni dans `/data`, ni dans le statut, le widget ou les
  scènes.
- `/data` garde le nom des flux ajoutés et celui de leurs réglages dans MediaMTX, le dernier état
  signalé aux scènes, l'heure de la dernière lecture et, après un refus ou une demande d'attente, deux
  marques de 8 bits qui servent à reconnaître le mot de passe refusé ou l'adresse du serveur.

## Limites

Un serveur MediaMTX par intégration ; 2000 chemins lus au plus. Un chemin renommé dans MediaMTX est un
nouveau flux pour Gladys.

MediaMTX et son logo appartiennent au projet MediaMTX (bluenviron). Intégration non officielle, non
affiliée ni approuvée par ce projet.
