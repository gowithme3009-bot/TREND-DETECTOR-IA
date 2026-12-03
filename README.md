# TREND-DETECTOR-IA

Application pédagogique d'analyse Forex, mobile-first, sans connexion à un courtier ni exécution d'ordres.

## Version 2
- Télécharge les chandeliers OHLC publics de biquote.io (source tierce, sans clé pour les lectures publiques documentées).
- Exclut la bougie en cours et calcule EMA 20/50/200, RSI 14, MACD 12/26/9 et ATR 14.
- Stratégie de tendance : EMA 50/200, clôture vs EMA 20, RSI de confirmation et histogramme MACD dans le sens du mouvement.
- Stop théorique à 1,5 ATR et objectif à 2R.
- Backtest chronologique : premières 70 % des bougies réservées à la période antérieure, dernières 30 % au test hors échantillon. Une position à la fois ; si stop et objectif sont touchés dans la même bougie, le stop est compté en premier.
- Coût estimé réglable en pips ; intervalle de Wilson à 95 % pour le taux de gain historique.

## Stratégie active de prédiction — « Plus sûre »

Le déclenchement des prédictions du laboratoire et du moniteur ntfy est réservé à la configuration RSI 30–70 validée sur bougies M5 clôturées :

- Bougie précédente de polarité opposée.
- Première bougie de confirmation dans le sens prévu, avec un corps plus grand que celui de la bougie précédente.
- Deuxième bougie de confirmation dans le même sens.
- MACD principal et ligne signal progressant dans le même sens et presque parallèlement sur les deux intervalles, sans croisement et avec un écart visible qui ne se referme pas.
- RSI(14) compris entre 30 et 70 sur la bougie de confirmation.

La prédiction est émise uniquement après la clôture de la deuxième bougie de confirmation. La troisième bougie clôturée sert à classer le résultat par rapport au prix de référence ; le suivi s'arrête ensuite. Un simple franchissement RSI 30/70, isolé, n'est pas un déclencheur de prédiction.

### Règle complémentaire — MACD parallèle et RSI extrême

- **BAISSIÈRE :** MACD principal (bleu) et ligne signal (rouge) orientés à la baisse et presque parallèles sur deux intervalles M5 clôturés, sans croisement ni resserrement de leur écart, avec RSI(14) strictement supérieur à 70.
- **HAUSSIÈRE :** les deux lignes MACD orientées à la hausse et presque parallèles sur deux intervalles M5 clôturés, sans croisement ni resserrement de leur écart, avec RSI(14) strictement inférieur à 30.
- Les deux intervalles clôturés constituent les deux confirmations ; la prédiction est envoyée après la deuxième clôture et le résultat est évalué à la clôture de la bougie suivante.
- RSI exactement égal à 70 ou 30 ne déclenche pas cette règle. Un RSI extrême seul, ou des lignes MACD non parallèles, ne déclenche rien.

Les croisements RSI historiques restent présents dans les fonctions de calcul et certains tests descriptifs, mais ils ne déclenchent plus de nouvelles prédictions. Les anciennes entrées d'historique ne sont pas effacées.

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

## Alertes automatiques ntfy (EUR/USD M5)

- Le workflow `.github/workflows/forex-ntfy-monitor.yml` lance le contrôle environ toutes les 5 minutes via GitHub Actions, sans que le navigateur ou le téléphone reste ouvert.
- Le script `scripts/forex_alerts.py` lit les chandeliers M5 clôturés sur l'API publique biquote.io, calcule MACD (12,26, EMA) et RSI (14), puis publie les deux alertes définies sur ntfy.
- Alerte 1 : début d'une baisse simultanée confirmée sur deux comparaisons clôturées, RSI supérieur à 70. Une seule notification est envoyée par épisode.
- Alerte 2 : RSI franchit 70 vers le bas tandis que le MACD baisse.
- L'état anti-doublon est conservé dans `data/ntfy-alert-state.json`. Aucun ordre ni compte de courtier n'est utilisé.

### S'abonner sur Android

Installer l'application ntfy, créer un abonnement et saisir le sujet exact :

`trend-detector-eurusd-a3719549093ab95ffe114547e230a247`

Lien du canal : https://ntfy.sh/trend-detector-eurusd-a3719549093ab95ffe114547e230a247

**Confidentialité :** les sujets ntfy standards sont publics et non protégés par mot de passe. Ce nom long est difficile à deviner, mais toute personne qui le connaît peut lire ou publier sur ce canal. Ne pas y envoyer de données privées.

### Limites opérationnelles

GitHub Actions n'est pas un serveur temps réel : le cron de 5 minutes peut être retardé, particulièrement en période de forte charge. Le marché Forex ferme le week-end. Le fournisseur biquote.io peut être indisponible et ses prix peuvent différer de ceux de Deriv. Le système est un outil d'alerte éducatif, pas un conseil ni un signal garanti. Aucun ordre n'est exécuté.


## Historique enrichi
- Chaque signal conserve un schéma en chandeliers construit à partir des 5 dernières bougies OHLC M5 réellement reçues au moment de la détection.
- Les valeurs numériques RSI 14, MACD bleu et ligne de signal rouge sont affichées dans chaque fiche et archivées avec un score de conformité de stratégie sur 100 (quatre contrôles de 25 points : RSI orienté dans sa zone, lignes MACD parallèles, deux bougies dans le sens du signal, MACD sans croisement).
- L'évolution après cinq nouvelles bougies clôturées est affichée séparément du résultat stop/objectif suivi jusqu'à 48 bougies. Les deux mesures ne sont pas confondues.
- Le score décrit le respect des critères techniques, pas une probabilité de gain. Les schémas ne sont pas des captures d'écran du terminal MT5.
