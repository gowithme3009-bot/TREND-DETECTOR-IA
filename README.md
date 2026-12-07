# TREND-DETECTOR-IA

Application pédagogique d'analyse Forex, mobile-first, sans connexion à un courtier ni exécution d'ordres.

## Fonctions principales
- Surveillance automatique des sept paires Forex : EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CHF, USD/CAD et NZD/USD.
- Calcul des indicateurs RSI(14) et MACD(12,26,9) à partir des bougies BiQuote clôturées.
- Deux stratégies actives, avec modèles de bougies complets de quatre ou cinq bougies.
- Confirmation M15/H1 obligatoire pour la stratégie principale ; stratégie secondaire confirmée sur M5.
- Alertes ntfy via GitHub Actions et surveillance dans le navigateur lorsque le laboratoire reste ouvert.
- Publication gratuite du laboratoire avec GitHub Pages.

## Stratégies actives du laboratoire — deux stratégies uniquement

Les deux stratégies sont évaluées sur des bougies M5 **clôturées**. Aucun signal ne peut être émis sur une bougie en formation.

### Conditions RSI/MACD communes
- RSI(14) (courbe bleue) et MACD principal (courbe rouge, seule ligne MACD utilisée pour cette comparaison) doivent évoluer dans le même sens : tous deux montent pour une hausse, tous deux baissent pour une baisse.
- Les deux lignes restent presque parallèles, sans croisement.
- Leur écart doit rester visible et ne pas se refermer.
- Les deux modèles de bougies validés sont acceptés : modèle gauche à 4 bougies ou modèle droit à 5 bougies. Les extrémités des mèches des deux premières bougies sont presque alignées. La deuxième bougie a un corps plus grand que la première ; les bougies suivantes respectent la séquence de couleur définie. La dernière bougie clôturée termine et confirme le modèle.

### Stratégie 1 — principale RSI 30/70
- **HAUSSIÈRE :** RSI(14) remonte depuis sous 30 et franchit 30 vers le haut ; RSI bleu et MACD rouge haussiers et presque parallèles ; modèle haussier de 4 ou 5 bougies clôturées.
- **BAISSIÈRE :** RSI(14) redescend depuis au-dessus de 70 et franchit 70 vers le bas ; RSI bleu et MACD rouge baissiers et presque parallèles ; modèle baissier de 4 ou 5 bougies clôturées.
- Le filtre de tendance M15 et H1 doit être d'accord avec le sens du signal. Si les données M15/H1 sont indisponibles, la stratégie principale est suspendue.

### Stratégie 2 — secondaire RSI 30–70
- **HAUSSIÈRE :** RSI(14) strictement entre 30 et 70, RSI bleu et MACD rouge montants et presque parallèles, modèle haussier complet.
- **BAISSIÈRE :** RSI(14) strictement entre 30 et 70, RSI bleu et MACD rouge descendants et presque parallèles, modèle baissier complet.
- La confirmation est M5. Une panne du filtre M15/H1 ne bloque pas cette stratégie.
- Il n'existe pas de troisième stratégie active.

### Score de qualité technique (nouveau filtre)

Chaque signal candidat reçoit un score explicable sur 100 : MACD parallèle et stable (30), régularité directionnelle du RSI (20), modèle de bougies (20), contexte temporel (20) et volatilité ATR relative à son historique récent (10). Le filtre M15/H1 apporte les 20 points de contexte à la stratégie principale ; la stratégie secondaire reste M5 uniquement et évalue le contexte M5 sans exiger M15/H1. Les candidats sous 70/100 sont écartés ; un ATR situé sous le 10e ou au-dessus du 90e percentile récent bloque également le signal. Les scores 70–84 sont « acceptables » et 85–100 « élevés ». Si l'historique ATR est trop court, le score de volatilité reçoit une valeur neutre de 5/10 et ne bloque pas à lui seul. Ce score décrit la qualité des conditions observées : il n'est ni une probabilité de réussite, ni un taux de rentabilité, ni une garantie.

## Modèles de bougies conservés
- **Haussier gauche (4) :** petite rouge, verte dont le corps dépasse celui de la première, verte, verte.
- **Haussier droit (5) :** petite rouge, verte plus grande, verte, rouge, verte.
- **Baissier gauche (4) :** petite verte, rouge dont le corps dépasse celui de la première, rouge, rouge.
- **Baissier droit (5) :** petite verte, rouge plus grande, rouge, verte, rouge.
- Les mèches des deux premières bougies doivent avoir leurs extrémités correspondantes presque alignées. Aucun critère supplémentaire de taille n'est imposé aux bougies 3, 4 ou 5.
- Le signal attend la clôture de la dernière bougie du modèle. Une séquence incomplète n'est jamais confirmée.

Les anciennes règles et anciens résultats éventuellement conservés dans l'historique sont des données historiques ; ils ne constituent pas une troisième stratégie active.

## Variation du marché

- Le laboratoire affiche les cotations BiQuote des sept paires Forex : EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CHF, USD/CAD et NZD/USD.
- Les variations sont actualisées toutes les 60 secondes et masquées si le marché est fermé ou si la cotation est ancienne.
- Le calendrier économique et les filtres macroéconomiques ont été retirés du laboratoire.

## Provenance et comparaison des données

Le laboratoire web et le moniteur ntfy utilisent les chandeliers publics BiQuote. Le workflow de vérification Deriv interroge séparément le flux public Deriv : il vérifie la disponibilité de bougies M5, mais ne prouve pas à lui seul que les cours BiQuote, Deriv et MT5 sont identiques. Une comparaison RSI fiable exige les mêmes horodatages, les mêmes clôtures OHLC, la même profondeur historique et le même instant de calcul.

## Backtest historique descriptif

Deux backtests séparés sont disponibles dans GitHub Actions : workflow **« Backtest descriptif Forex — sur demande et hebdomadaire »**. Il peut être lancé manuellement et s'exécute aussi chaque lundi. Les rapports et l'export historique sont conservés comme artefacts pendant 30 jours.

- Le moteur rejoue les règles actives sur des bougies M5 clôturées, avec les filtres M15/H1 calculés uniquement à partir de bougies déjà clôturées à l'instant du signal.
- Chaque résultat est mesuré à la clôture de la troisième bougie M5 suivant le signal, selon la même convention que l'historique du laboratoire.
- Le rapport sépare les paires et les stratégies, compte les résultats gagnés/perdus/neutres et mesure le mouvement directionnel brut en pips.
- Le taux affiché est descriptif et avant spread, commission et glissement. Il ne représente ni une probabilité de gain ni une rentabilité nette.
- Si moins de 30 signaux sont évalués, le rapport indique explicitement que l'échantillon est insuffisant pour tirer une conclusion statistique.
- Le premier rapport utilise BiQuote, la source du laboratoire en direct.
- Le second télécharge séparément un historique public Deriv d'environ six mois en M5, M15 et H1 pour chacune des sept paires, en espaçant les appels historiques anciens pour respecter les limites de l'API, puis rejoue les mêmes règles. Les flux ne sont jamais fusionnés.
- Le backtest Deriv exige que le signal et les trois bougies M5 d'évaluation soient consécutifs. Les séquences traversant une fermeture de marché ou une lacune sont écartées.
- Les prix Deriv peuvent différer de BiQuote et de MT5 ; ce rapport est une vérification indépendante, pas une reproduction exacte des cours du laboratoire.

## Limites
Le tableau de bord ne transforme pas les scores techniques en probabilités. La profondeur historique publique de BiQuote limite la période disponible ; un échantillon court ne valide pas une stratégie. Les prix BiQuote peuvent différer de ceux d'un compte MT5 ou d'un autre fournisseur. Les résultats passés ne garantissent aucun résultat futur.

La source biquote.io est externe, peut changer ou être indisponible. L'application affiche une erreur plutôt que de générer des cours fictifs si le chargement échoue. Contrôler la provenance, l'heure et la qualité des données.

## Lancement
Ouvrir `index.html` ou publier avec GitHub Pages. Aucun secret ni clé API n'est requis.

## Sécurité
Aucun ordre n'est transmis à un courtier. Ne pas utiliser les statistiques pour engager de l'argent réel.

## Surveillance cloud et alertes ntfy — 7 paires Forex

- Le workflow `.github/workflows/forex-ntfy-monitor.yml` contrôle les sept paires Forex M5 environ toutes les cinq minutes via GitHub Actions. Le calendrier cron peut être retardé par GitHub ; il ne garantit pas une exécution à la seconde près.
- Le moniteur analyse uniquement les bougies clôturées, contrôle leur fraîcheur et leur continuité, et applique les deux stratégies décrites ci-dessus.
- La stratégie principale demande aussi l'accord des tendances M15 et H1. Si ces données sont indisponibles, la stratégie principale est suspendue ; la stratégie secondaire M5 peut continuer si ses propres données sont valides.
- Les notifications ntfy ne sont envoyées que pour les conditions confirmées et sont protégées contre les doublons par instrument, stratégie, sens et bougie.
- La page web réalise aussi une surveillance dans le navigateur, mais celle-ci nécessite que la page reste ouverte. La surveillance GitHub Actions est indépendante du navigateur et du téléphone.
- Aucun ordre n'est transmis à un courtier et aucun compte de trading n'est connecté.


### S'abonner sur Android

Installer l'application ntfy, créer un abonnement et saisir le sujet exact :

`trend-detector-eurusd-a3719549093ab95ffe114547e230a247`

Lien du canal : https://ntfy.sh/trend-detector-eurusd-a3719549093ab95ffe114547e230a247

**Confidentialité :** les sujets ntfy standards sont publics et non protégés par mot de passe. Ce nom long est difficile à deviner, mais toute personne qui le connaît peut lire ou publier sur ce canal. Ne pas y envoyer de données privées.

### Limites opérationnelles

GitHub Actions n'est pas un serveur temps réel : le cron de 5 minutes peut être retardé, particulièrement en période de forte charge. Le marché Forex ferme le week-end. Le fournisseur biquote.io peut être indisponible et ses prix peuvent différer de ceux de Deriv. Le système est un outil d'alerte éducatif, pas un conseil ni un signal garanti. Aucun ordre n'est exécuté.


## Historique enrichi
- Chaque signal conserve un schéma en chandeliers construit à partir des bougies OHLC M5 réellement reçues et du modèle confirmé (4 ou 5 bougies).
- Les valeurs RSI(14) bleu et MACD principal rouge sont archivées avec le sens M15/H1/M5 et un score d'alignement multi-unités sur 100. Ce score n'est ni un score de conformité des règles ni une probabilité de gain.
- Le résultat du signal est évalué à la clôture de la troisième bougie M5 suivant la détection. Les prédictions en cours et les résultats terminés restent séparés.
- Le graphique de fiabilité ne mélange que les résultats des deux stratégies actives et masque le taux avant 30 cas gagnés/perdus. Les anciennes entrées restent conservées dans la liste historique, sans être mélangées aux statistiques actuelles.
- Les schémas sont générés à partir des OHLC archivés ; ils ne sont pas des captures d'écran du terminal MT5.
