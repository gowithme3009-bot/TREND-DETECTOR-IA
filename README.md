# TREND-DETECTOR-IA

Application pédagogique d'analyse Forex, mobile-first, sans connexion à un courtier ni exécution d'ordres.

## Version 2
- Télécharge les chandeliers OHLC publics de biquote.io (source tierce, sans clé pour les lectures publiques documentées).
- Exclut la bougie en cours et calcule EMA 20/50/200, RSI 14, MACD 12/26/9 et ATR 14.
- Stratégie de tendance : EMA 50/200, clôture vs EMA 20, RSI de confirmation et histogramme MACD dans le sens du mouvement.
- Stop théorique à 1,5 ATR et objectif à 2R.
- Backtest chronologique : premières 70 % des bougies réservées à la période antérieure, dernières 30 % au test hors échantillon. Une position à la fois ; si stop et objectif sont touchés dans la même bougie, le stop est compté en premier.
- Coût estimé réglable en pips ; intervalle de Wilson à 95 % pour le taux de gain historique.

## Stratégies actives du laboratoire — deux stratégies uniquement

Les deux stratégies sont évaluées sur des bougies M5 **clôturées**. Aucun signal ne peut être émis sur une bougie en formation.

### Conditions MACD communes
- MACD principal (bleu) et ligne signal (rouge) doivent évoluer dans le même sens : tous deux montent pour une hausse, tous deux baissent pour une baisse.
- Les deux lignes restent presque parallèles, sans croisement.
- Leur écart doit rester visible et ne pas se refermer.
- Les deux modèles de bougies validés sont acceptés : modèle gauche à 4 bougies ou modèle droit à 5 bougies. Les extrémités des mèches des deux premières bougies sont presque alignées. La deuxième bougie a un corps plus grand que la première ; les bougies suivantes respectent la séquence de couleur définie. La dernière bougie clôturée termine et confirme le modèle.

### Stratégie 1 — principale RSI 30/70
- **HAUSSIÈRE :** RSI(14) remonte depuis sous 30 et franchit 30 vers le haut ; MACD bleu/rouge haussiers et parallèles ; modèle haussier de 4 ou 5 bougies clôturées.
- **BAISSIÈRE :** RSI(14) redescend depuis au-dessus de 70 et franchit 70 vers le bas ; MACD bleu/rouge baissiers et parallèles ; modèle baissier de 4 ou 5 bougies clôturées.
- Le filtre de tendance M15 et H1 doit être d'accord avec le sens du signal. Si les données M15/H1 sont indisponibles, la stratégie principale est suspendue.

### Stratégie 2 — secondaire RSI 30–70
- **HAUSSIÈRE :** RSI(14) strictement entre 30 et 70, MACD bleu/rouge montants et parallèles, modèle haussier complet.
- **BAISSIÈRE :** RSI(14) strictement entre 30 et 70, MACD bleu/rouge descendants et parallèles, modèle baissier complet.
- La confirmation est M5. Une panne du filtre M15/H1 ne bloque pas cette stratégie.
- Il n'existe pas de troisième stratégie active.

### Modèles de bougies conservés
- **Haussier gauche (4) :** petite rouge, verte dont le corps dépasse celui de la première, verte, verte.
- **Haussier droit (5) :** petite rouge, verte plus grande, verte, rouge, verte.
- **Baissier gauche (4) :** petite verte, rouge dont le corps dépasse celui de la première, rouge, rouge.
- **Baissier droit (5) :** petite verte, rouge plus grande, rouge, verte, rouge.
- Les mèches des deux premières bougies doivent avoir leurs extrémités correspondantes presque alignées. Aucun critère supplémentaire de taille n'est imposé aux bougies 3, 4 ou 5.
- Le signal attend la clôture de la dernière bougie du modèle. Une séquence incomplète n'est jamais confirmée.

Les anciennes règles et anciens résultats éventuellement conservés dans l'historique sont des données historiques ; ils ne constituent pas une troisième stratégie active.

## Modules macroéconomiques

- **Variation du marché :** cotations BiQuote des huit instruments suivis, variation depuis l'ouverture journalière, amplitude intrajournalière et état du marché. Actualisation prévue toutes les 60 secondes. Les variations sont masquées si le marché est fermé ou si la cotation est ancienne.
- **Calendrier économique :** événements associés aux devises USD, EUR, GBP, JPY, CHF, CAD, AUD et NZD, avec impact, heure convertie en heure de Madagascar, actuel, prévision et précédent. Actualisation prévue toutes les 15 minutes.
- Le calendrier BiQuote agrège plusieurs flux amont (dont MT5 pour les principales économies). Les horaires non confirmés comme exacts sont signalés comme indicatifs ; les valeurs non publiées restent « — ». Les liens vers les sources officielles sont affichés lorsqu'ils sont fournis par le flux.
- Ces données donnent du contexte et ne constituent ni une garantie de mouvement ni un signal d'achat/vente.

## Provenance et comparaison des données

Le laboratoire web et le moniteur ntfy utilisent les chandeliers publics BiQuote. Le workflow de vérification Deriv interroge séparément le flux public Deriv : il vérifie la disponibilité de bougies M5, mais ne prouve pas à lui seul que les cours BiQuote, Deriv et MT5 sont identiques. Une comparaison RSI fiable exige les mêmes horodatages, les mêmes clôtures OHLC, la même profondeur historique et le même instant de calcul.

## Limites
Le taux observé est un résultat historique de cet échantillon, PAS une probabilité fiable de gain futur. L'intervalle ne corrige ni les biais de sélection, ni le surajustement, ni les changements de marché, ni les différences de flux entre fournisseurs. Le backtest utilise au plus 500 bougies : moins de 30 trades est signalé comme insuffisant. Le coût réglable est une approximation du spread, des commissions, du slippage et du swap.

La source biquote.io est externe, peut changer ou être indisponible. L'application affiche une erreur plutôt que de générer des cours fictifs si le chargement échoue. Contrôler la provenance, l'heure et la qualité des données.

## Lancement
Ouvrir `index.html` ou publier avec GitHub Pages. Aucun secret ni clé API n'est requis.

## Sécurité
Aucun ordre n'est transmis à un courtier. Ne pas utiliser les statistiques pour engager de l'argent réel.

## Surveillance cloud et alertes ntfy — 8 instruments

- Le workflow `.github/workflows/forex-ntfy-monitor.yml` contrôle les huit instruments M5 environ toutes les cinq minutes via GitHub Actions. Le calendrier cron peut être retardé par GitHub ; il ne garantit pas une exécution à la seconde près.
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
- Les valeurs RSI(14), MACD bleu et ligne signal rouge sont archivées avec le sens M15/H1/M5 et un score d'alignement multi-unités sur 100. Ce score n'est ni un score de conformité des règles ni une probabilité de gain.
- Le résultat du signal est évalué à la clôture de la troisième bougie M5 suivant la détection. Les prédictions en cours et les résultats terminés restent séparés.
- Le graphique de fiabilité ne mélange que les résultats des deux stratégies actives et masque le taux avant 30 cas gagnés/perdus. Les anciennes entrées restent conservées dans la liste historique, sans être mélangées aux statistiques actuelles.
- Les schémas sont générés à partir des OHLC archivés ; ils ne sont pas des captures d'écran du terminal MT5.
