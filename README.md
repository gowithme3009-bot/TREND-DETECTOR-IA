# TREND-DETECTOR-IA

Application pédagogique d'analyse Forex, mobile-first, sans connexion à un courtier ni exécution d'ordres.

## Fonctions principales
- Surveillance automatique des sept paires Forex : EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CHF, USD/CAD et NZD/USD.
- Calcul des indicateurs RSI(14) et MACD(12,26,9) à partir des bougies BiQuote clôturées.
- Une stratégie active Trend Pullback, avec modèles de bougies complets de quatre ou cinq bougies.
- Confirmation M15/H1 obligatoire ; une seule prévision pour la prochaine bougie M5.
- Alertes ntfy via GitHub Actions et surveillance dans le navigateur lorsque le laboratoire reste ouvert.
- Publication gratuite du laboratoire avec GitHub Pages.

## Stratégie active du laboratoire — Trend Pullback à une bougie

Le moteur actif est une seule stratégie Trend Pullback. Il ne reprend plus les anciennes règles RSI 30/70 comme déclencheurs autonomes. Les anciennes prédictions restent des données historiques et ne sont pas mélangées aux résultats du nouveau moteur.

### Conditions obligatoires du signal
- **Contexte H1 et M15 :** les deux unités doivent être disponibles, valides et dans la même direction. Si l'une manque ou si elles divergent, aucun signal n'est créé.
- **Tendance M5 :** EMA20 au-dessus de EMA50 pour une hausse, ou EMA20 sous EMA50 pour une baisse.
- **Repli :** le prix doit revenir près de l'EMA20 sur les bougies M5 récentes.
- **Reprise :** la dernière bougie M5 clôturée doit reprendre l'EMA20 dans le sens de la tendance.
- **RSI(14) :** franchissement confirmé du niveau 50 dans le sens du signal.
- **MACD(12,26,9) :** ligne principale dans le même sens sur trois clôtures successives et du bon côté de sa ligne signal.
- **Bougies :** le modèle approuvé gauche de 4 bougies ou droit de 5 bougies doit être complet, consécutif et entièrement clôturé.
- **Volatilité :** les conditions extrêmes (sous le 10e ou au-dessus du 90e percentile ATR récent) sont écartées.
- **Données :** les horodatages, OHLC, fraîcheur et continuité des dernières bougies sont contrôlés. Une donnée douteuse suspend le signal.

### Une seule bougie M5 évaluée
Le signal est créé après la clôture de la bougie de confirmation. La prévision porte uniquement sur la bougie M5 immédiatement suivante. À la clôture de cette bougie :
- une prévision haussière est gagnée si la bougie suivante clôture au-dessus de son ouverture ;
- une prévision baissière est gagnée si elle clôture au-dessous de son ouverture ;
- une bougie doji est classée neutre ;
- aucun résultat n'est calculé à partir des deuxième ou troisième bougies suivantes.

Les prédictions en cours sont séparées des résultats terminés. Une seule prédiction Trend Pullback active par paire est autorisée ; la clé paire + bougie de confirmation + direction empêche les doublons. Le taux observé est masqué avant 30 résultats gagnés ou perdus et ne constitue jamais une probabilité de gain.

### Portée
La stratégie est surveillée sur EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CHF, USD/CAD et NZD/USD, en M5, avec confirmations M15 et H1. Le moteur navigateur et le moniteur cloud utilisent les mêmes filtres de stratégie. Les notifications décrivent une prévision technique, pas une instruction de trading.

## Variation du marché

- Le laboratoire affiche les cotations BiQuote des sept paires Forex : EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CHF, USD/CAD et NZD/USD.
- Les variations sont actualisées toutes les 60 secondes et masquées si le marché est fermé ou si la cotation est ancienne.
- Le calendrier économique et les filtres macroéconomiques ont été retirés du laboratoire.

## Provenance et comparaison des données

Le laboratoire web et le moniteur ntfy utilisent les chandeliers publics BiQuote. Le workflow de vérification Deriv interroge séparément le flux public Deriv : il vérifie la disponibilité de bougies M5, mais ne prouve pas à lui seul que les cours BiQuote, Deriv et MT5 sont identiques. Une comparaison RSI fiable exige les mêmes horodatages, les mêmes clôtures OHLC, la même profondeur historique et le même instant de calcul.

## Backtest historique descriptif

Deux backtests séparés sont disponibles dans GitHub Actions : workflow **« Backtest descriptif Forex — sur demande et hebdomadaire »**. Il peut être lancé manuellement et s'exécute aussi chaque lundi. Les rapports et l'export historique sont conservés comme artefacts pendant 30 jours.

- Le rapport historique conserve les règles historiques décrites par la version rejouée ; il ne valide pas automatiquement le nouveau moteur Trend Pullback à une bougie.
- Les anciens rapports à trois bougies restent des références historiques et ne doivent pas être comparés directement aux nouveaux résultats Trend Pullback à une bougie.
- Le rapport sépare les paires et les stratégies, compte les résultats gagnés/perdus/neutres et mesure le mouvement directionnel brut en pips.
- Le taux affiché est descriptif et avant spread, commission et glissement. Il ne représente ni une probabilité de gain ni une rentabilité nette.
- Si moins de 30 signaux sont évalués, le rapport indique explicitement que l'échantillon est insuffisant pour tirer une conclusion statistique.
- Le premier rapport utilise BiQuote, la source du laboratoire en direct.
- Le second télécharge séparément un historique public Deriv d'environ six mois en M5, M15 et H1 pour chacune des sept paires, en espaçant les appels historiques anciens pour respecter les limites de l'API, puis rejoue les mêmes règles. Les flux ne sont jamais fusionnés.
- Le backtest Deriv exige que le signal et les trois bougies M5 d'évaluation soient consécutifs. Les séquences traversant une fermeture de marché ou une lacune sont écartées.
- Les prix Deriv peuvent différer de BiQuote et de MT5 ; ce rapport est une vérification indépendante, pas une reproduction exacte des cours du laboratoire.

## Validation indépendante du moteur Trend Pullback live

Le workflow de backtest produit désormais un rapport distinct `trend-pullback-exact-report.json` à partir des bougies publiques Deriv, sans mélanger ces prix aux données BiQuote du laboratoire. Ce replay reprend les conditions du détecteur Trend Pullback live : biais M15/H1 calculé uniquement sur les bougies déjà clôturées, EMA20/EMA50 M5, repli puis reprise EMA20, franchissement RSI 50, MACD(12,26,9), modèle validé de 4 ou 5 bougies et filtre ATR 10–90.

La fenêtre de comptage par défaut est du 1er novembre 2026 inclus au 9 décembre 2026 exclu (UTC), afin de couvrir novembre et le 8 décembre. Les historiques précédant novembre servent uniquement à chauffer les indicateurs et confirmer les tendances supérieures. Le résultat est évalué sur la seule bougie M5 immédiatement suivante : haussière gagnée si sa clôture dépasse son ouverture, baissière gagnée si elle clôture sous son ouverture, doji neutre. Une bougie suivante absente ou non consécutive n'est pas évaluée.

Ce rapport est distinct de l'ancien essai expérimental « Trend Pullback 80 » (SL/TP et horizon multi-bougies), qui ne reproduit pas la règle live d'une seule bougie. Les résultats restent descriptifs, avant coûts, et ne démontrent pas une rentabilité. Le rapport Deriv constitue une validation indépendante des prix BiQuote, pas une reproduction exacte des cotations MT5.

## Limites
Le tableau de bord ne transforme pas les scores techniques en probabilités. La profondeur historique publique de BiQuote limite la période disponible ; un échantillon court ne valide pas une stratégie. Les prix BiQuote peuvent différer de ceux d'un compte MT5 ou d'un autre fournisseur. Les résultats passés ne garantissent aucun résultat futur.

La source biquote.io est externe, peut changer ou être indisponible. L'application affiche une erreur plutôt que de générer des cours fictifs si le chargement échoue. Contrôler la provenance, l'heure et la qualité des données.

## Lancement
Ouvrir `index.html` ou publier avec GitHub Pages. Aucun secret ni clé API n'est requis.

## Sécurité
Aucun ordre n'est transmis à un courtier. Ne pas utiliser les statistiques pour engager de l'argent réel.

## Surveillance cloud et alertes ntfy — 7 paires Forex

- Le workflow `.github/workflows/forex-ntfy-monitor.yml` contrôle les sept paires Forex M5 environ toutes les cinq minutes via GitHub Actions. Le calendrier cron peut être retardé par GitHub ; il ne garantit pas une exécution à la seconde près.
- Le moniteur analyse uniquement les bougies clôturées, contrôle leur fraîcheur et leur continuité, et applique le moteur Trend Pullback décrit ci-dessus.
- Trend Pullback exige l'accord des tendances M15 et H1. Si ces données sont indisponibles ou contradictoires, aucun signal n'est émis.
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
- Les valeurs RSI(14), MACD, EMA20/EMA50, contexte M15/H1 et modèle de bougies sont archivés lorsqu'ils sont disponibles. Aucun score n'est présenté comme une probabilité de gain.
- Le résultat du signal actif est évalué à la clôture de la seule bougie M5 immédiatement suivante. Les prédictions en cours et les résultats terminés restent séparés.
- Le graphique de fiabilité ne mélange que les résultats Trend Pullback et masque le taux avant 30 cas gagnés/perdus. Les anciennes entrées restent conservées dans la liste historique, sans être mélangées aux statistiques actuelles.
- Les schémas sont générés à partir des OHLC archivés ; ils ne sont pas des captures d'écran du terminal MT5.
