# Gestion de batterie du PoC Waveshare

Date : 2026-12-13. Conception validée par l'utilisateur dans le chat, avec
interprétation croisée du signal de charge et de l'évolution de la tension.

## Objectif et périmètre

Permettre de recharger la batterie du PoC, de consulter son état dans l'application
en Bluetooth ou en Wi-Fi, et de reconnaître la charge avec la LED RGB externe
existante. Batterie indiquée par l'utilisateur : Letremekov 102050, 1 000 mAh,
3,7 V, marquage 20260624.

Le choix confirmé par l'utilisateur est de commencer sans ajout matériel. La
recharge reste assurée par le circuit intégré à la carte ; le firmware observe
ses signaux et affiche leur interprétation. La recharge ne dépend pas de
l'application ni d'une connexion radio.

## Approches

1. **Composants existants, approche retenue** : lire la tension et le signal de
   charge, estimer le niveau et partager le résultat sur les deux transports.
   Cette approche n'ajoute aucun composant, mais ne mesure pas directement la
   capacité restante et ne détecte pas séparément la présence du chargeur.
2. **Ajout de détection USB ou d'une jauge** : permettrait de mieux distinguer
   l'alimentation externe et, selon le composant, de mieux mesurer la capacité.
   Cette approche est reportée conformément au choix de l'utilisateur.

## Comportement proposé

- Pendant une charge probable : un cycle blanc par seconde, avec 500 ms allumé
  et 500 ms éteint. La mesure et le clignotement ne bloquent pas les photos ni
  les communications.
- Lorsque la charge n'est plus détectée et que la tension est durablement dans
  la zone haute : blanc fixe, avec l'état explicite **pleine estimée**.
- Sinon : comportement habituel de la LED pour les connexions et les commandes.
- La charge et la pleine estimée ont priorité sur les couleurs ordinaires de
  connexion et les flashes de commande. Les erreurs critiques de démarrage
  conservent leur indication rouge prioritaire.
- Une mesure indisponible ou invalide produit un état inconnu, jamais un niveau
  artificiel de 0 % ou 100 %. Elle ne bloque pas les fonctions photo/radio.

Le schéma ne fournit pas de signal distinct de présence USB au firmware. Une
batterie pleine débranchée peut donc rester indiquée par du blanc fixe jusqu'à
ce que sa tension baisse. Le blanc ne prouve ni la présence du chargeur ni une
fin de charge certifiée. La capacité nominale de 1 000 mAh ne suffit pas à
calculer une autonomie restante en heures.

## Veille et consommation

Le voyant doit fonctionner aussi quand aucune application n'est connectée.

- Pendant la charge détectée, une demande de veille ou l'inactivité ferme les
  services comme aujourd'hui, puis conserve uniquement la surveillance et le
  voyant. Les radios peuvent rester éteintes ; la caméra et la carte mémoire
  ne sont pas maintenues actives pour ce seul affichage.
- Hors charge, la veille profonde reste utilisée. Sur le PoC, des réveils
  périodiques légers recherchent une nouvelle charge, sans démarrer la caméra,
  monter la carte mémoire, prendre de photo ou annoncer une connexion radio.
  Le signal observé lors des essais réels est ambigu sur batterie seule :
  aucun délai universel de détection de branchement ne peut être garanti.
  Une charge probable est indiquée seulement lorsque les mesures la soutiennent.
- Le blanc fixe d'une pleine estimée est conservé pendant la veille, tant que
  les mesures périodiques confirment cet état. Cette LED consommera donc aussi
  sur une batterie pleine débranchée : c'est une limite assumée de cette
  première version sans détection USB.
- Les réveils et appuis photo habituels continuent de fonctionner. Un contrôle
  périodique de batterie ne devient jamais un déclenchement photo.
- Les commandes de veille conservent leur acquittement et coupent les services
  de communication. Leur documentation précisera que la surveillance de charge
  peut continuer ; aucune notification ne doit promettre une extinction totale.

## Informations échangées et application

Une même photographie de l'état est utilisée sur Bluetooth et Wi-Fi :

- support de la mesure sur l'appareil ;
- tension en millivolts et niveau estimé entre 0 et 100 %, ou valeurs inconnues ;
- état : `charging`, `not_charging`, `full_estimated`, `unknown` ou `unsupported`.

Le niveau est une estimation à partir de la tension, filtrée pour éviter les
sauts dus à une capture ou à la radio. Une tension élevée pendant la charge
n'est pas, à elle seule, une raison d'afficher une charge terminée. Les seuils,
l'hystérésis et la conversion sont des décisions techniques à consigner dans
la spécification ESP32 et à vérifier sur la batterie réelle.

L'évolution de la tension peut compléter l'interprétation comme indice : une
hausse durable ou une baisse après l'arrêt de charge sera conservée dans les
mesures d'essai. Elle ne constitue pas un détecteur USB : la tension remonte
aussi quand une consommation s'arrête, et peut rester stable pendant une
charge en phase de tension constante. La mesure disponible est celle de la
batterie (`BAT_ADC`), pas celle de l'entrée USB (`VBUS`). Aucun champ ni message
ne doit transformer cette déduction en une présence USB certaine. L'historique
« charge détectée, puis signal inactif avec tension haute stable » renforce
l'estimation de pleine charge, sans distinguer sûrement fin de charge et
débranchement. Au démarrage, cet historique peut être absent.

L'état est récupéré à la connexion et sur demande, puis actualisé pendant la
session et lorsque son interprétation change. Les deux transports portent les
mêmes unités, mêmes états et mêmes règles d'indisponibilité. Les messages et
champs exacts seront fixés dans `contracts/` avant l'implémentation.

L'application affiche ces informations près de l'appareil actif, par exemple :

    Batterie ≈ 72 % · 3,92 V · En charge
    Batterie ≈ 100 % · Pleine estimée
    Batterie — · Mesure indisponible

Le texte rend l'état accessible sans dépendre de la couleur. À la déconnexion,
la dernière valeur éventuelle est indiquée comme ancienne, jamais présentée
comme une mesure actuelle. Les anciens firmwares et les cartes Dev sans cette
mesure continuent de fonctionner ; l'application n'invente aucune valeur.

## Contraintes et limites

- Aucun composant, câblage, module radio ou dépendance supplémentaire.
- Les fonctions existantes de capture, stockage et changement de transport
  restent disponibles ; aucun travail I2C n'est exécuté dans un callback radio.
- Le bus de mesure est partagé avec la caméra et l'horloge : l'accès doit être
  coordonné, y compris avec les modifications matérielles locales déjà en cours.
- La présence physique d'une batterie ne doit pas être prétendue certaine à
  partir du seul ADC. Les essais de cette version supposent la batterie indiquée
  effectivement connectée ; le retrait à chaud n'est pas une fonction garantie.
- La révision de carte et le courant de charge doivent être relevés pour les
  essais physiques : les documents Waveshare distinguent V1 et V1.1. Le marquage
  fourni ne donne pas le courant de charge maximal admis par la batterie.
- Cette version ne promet pas d'autonomie en heures, de mesure du courant, de
  détection USB fiable ni de pilotage logiciel du courant de recharge.

## Validation attendue

Les tests doivent couvrir les transitions charge → pleine estimée → baisse de
tension, le clignotement à une seconde, les mesures invalides, les anciennes
versions, la parité Bluetooth/Wi-Fi et le passage en veille. Un réveil de
surveillance ne doit lancer ni capture ni services radio. Les tests de
régression vérifient les photos et le changement de transport.

Les essais sur matériel mesureront la tension au multimètre, vérifieront le
sens du signal de charge, les LEDs, le comportement au débranchement et le
réveil depuis la veille. Les tests simulés ne prouvent pas la précision du
pourcentage ni le courant réel de recharge.

## Sources et décisions restantes

- [Waveshare, guide utilisateur](https://docs.waveshare.com/ESP32-S3-CAM-OVxxxx/Instructions-For-Use)
  : batterie lithium rechargeable à une cellule, 3,7 V.
- [Waveshare, carte et révisions](https://docs.waveshare.com/ESP32-S3-CAM-OVxxxx)
  : circuit ETA6098 et différences de courant entre révisions.
- [Waveshare, schémas V1 et V1.1](https://docs.waveshare.com/ESP32-S3-CAM-OVxxxx/Resources-And-Documents)
  : tension via le CH32V003 et signal issu de l'état du chargeur.
- [Pilote officiel CH32V003](https://github.com/waveshareteam/Waveshare-ESP32-components/blob/master/sensor/custom_io_expander_ch32v003/custom_io_expander_ch32v003.c)
  : lecture de la mesure batterie.
- Code existant : `esp32-s3/POC_WIRING.md`, `lib/PocHardware`, `lib/RgbLed`,
  `src/PowerSession.cpp`, `contracts/`, `ui/src/components/DeviceCard.tsx`.

Le choix matériel, les règles de priorité du voyant, la gestion de veille et
l'affichage ci-dessus constituent la conception approuvée. Les plans techniques
et les décisions de construction vivent dans les spécifications de la feature.


## Révision après essais réels du 13 décembre

Le débranchement USB a laissé la carte et le Wi-Fi actifs, avec une baisse
de tension d'environ 4,07 V à 4,03 V. Le firmware continuait pourtant à annoncer
la charge et à clignoter en blanc. Au rebranchement, la tension est remontée
vers 4,10 V sans que le signal de charge ne change. Ce signal seul ne permet
donc pas d'affirmer une charge sur cette carte. La cause électrique précise
reste à confirmer ; une inversion logicielle arbitraire ne résout pas l'ambiguïté.

La correction conserve les mesures valides même lorsque l'état de charge est
indéterminé : `unknown` peut accompagner une tension et un niveau connus.
Les libellés de charge et hors charge sont explicites sur leur caractère
probable. Une interprétation fondée sur une variation de tension doit expirer
si aucune observation ne la soutient plus ; une tension stable ne prouve ni
la charge ni son absence. Le clignotement blanc suit uniquement la charge
probable. Cette limite est compatible avec le choix sans ajout matériel, mais
ne permet pas de promettre un voyant continuellement exact sur tous les états
d'alimentation.
