# Trois Minutes

Une app pour se faire des amis, ou peut-être plus. Deux inconnus discutent 3 minutes, puis choisissent en secret : rester ou partir. Anonyme, sans inscription.

## Lancer
    npm install
    npm start

Ouvrez http://localhost:3000 dans deux onglets pour tester.
Test rapide : `ROUND_SECONDS=15 npm start`

## Buy Me a Coffee
Dans `index.html`, écrivez votre pseudo : `const COFFEE = 'votrepseudo';`. Le bouton apparaît alors.

## Créneau
Ouvert chaque jour de 21 h à 22 h (heure de Paris). Réglages : `OPEN_HOUR`, `CLOSE_HOUR`, `TIME_ZONE`.
Le texte affiché dit « heure de Paris » : modifiez-le dans `index.html` si vous changez de fuseau.
Pour tester à toute heure : `ALWAYS_OPEN=1 npm start`.

## Mettre en ligne
Choisissez un hébergeur Node qui accepte les WebSockets (Render, Railway, un VPS).
Build : `npm install`. Démarrage : `npm start`.

## Limites avant une ouverture au public
- Une seule instance : la file d'attente est en mémoire.
- L'âge est seulement déclaratif.
- Les signalements sont écrits dans les logs ; le blocage dure le temps de la session.
- Pas de comptes, de modération, de conditions d'utilisation ni de politique de confidentialité.
