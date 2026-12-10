# TREND PULLBACK EMA — spécification expérimentale v1

> Statut : recherche uniquement. Cette spécification ne modifie pas le moteur actif, le laboratoire publié, les alertes ntfy ni la branche `main`. Aucun ordre n'est envoyé.

## Objectif

Tester une stratégie de reprise de tendance fondée sur les EMA20, EMA50 et EMA200, avec le RSI comme filtre. Le parallélisme RSI/MACD et les anciens modèles de bougies ne sont pas des conditions de cette variante.

Cette variante est distincte des précédents essais Trend Pullback qui conservaient MACD, parallélisme ou modèles de bougies. Les résultats de ces essais ne doivent pas être attribués à cette version.

## Instruments et données

- EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CHF, USD/CAD et NZD/USD.
- H1, M15 et M5.
- Indicateurs calculés uniquement à partir de bougies clôturées.
- Une donnée absente, périmée, invalide ou non consécutive bloque le signal.
- Les résultats Deriv, BiQuote et MT5 doivent rester identifiés séparément ; ne jamais présenter un flux comme un autre.

## Règles de signal

### 1. H1 — direction générale

- Achat autorisé seulement si EMA50 > EMA200.
- Vente autorisée seulement si EMA50 < EMA200.
- La pente de l'EMA50 doit confirmer la direction : EMA50 actuelle supérieure à sa valeur trois bougies H1 clôturées auparavant pour un achat ; inférieure pour une vente.
- Si les EMA sont égales ou si la pente est nulle/contraire : aucun signal.

### 2. M15 — confirmation

- Achat : EMA20 > EMA50 et RSI(14) > 52.
- Vente : EMA20 < EMA50 et RSI(14) < 48.
- Les valeurs sont celles de la dernière bougie M15 clôturée.
- Si M15 contredit H1 : aucun signal.
- Aucun parallélisme RSI/MACD n'est exigé dans cette variante.

### 3. M5 — pullback et déclencheur

- Calculer ATR(14) et EMA20 sur les bougies M5 clôturées.
- Pullback achat : au moins une des cinq dernières bougies M5 clôturées revient au contact de l'EMA20 ou clôture à une distance maximale de 0,25 × ATR(14) de cette EMA.
- Pullback vente : même règle, symétriquement.
- Après le pullback, attendre une bougie de reprise clôturée dans le sens de H1/M15.
- Le corps de cette bougie doit mesurer au moins 0,35 × ATR(14).
- Achat : clôture de la bougie de reprise strictement au-dessus du plus haut de la bougie M5 précédente.
- Vente : clôture strictement sous le plus bas de la bougie M5 précédente.
- Le signal est horodaté à la clôture de cette bougie ; entrée théorique à l'ouverture de la bougie M5 suivante.
- Une seule entrée par configuration et aucune nouvelle entrée tant qu'une position simulée est ouverte.

## Gestion du risque pour le backtest

- Achat : stop sous le plus bas des cinq dernières bougies M5 clôturées, avec une marge de 0,10 × ATR(14).
- Vente : stop au-dessus du plus haut des cinq dernières bougies M5 clôturées, avec une marge de 0,10 × ATR(14).
- Objectif principal : 1R, où R est la distance entre l'entrée et le stop.
- Comparaisons secondaires pré-déclarées : 0,7R et 1,2R. Elles servent à mesurer la sensibilité, pas à choisir après coup le meilleur résultat.
- Horizon maximal : 12 bougies M5 après l'entrée ; si ni stop ni objectif n'est touché, clôture au prix de clôture de la dernière bougie de l'horizon.
- Si stop et objectif sont tous deux touchés dans une même bougie et que l'ordre intrabougie est inconnu, compter le stop en premier (hypothèse prudente).
- Aucun ordre réel, aucune martingale, aucun ajout à une position perdante.

## Protocole de validation

1. Tester les sept paires avec des données historiques horodatées et contrôlées.
2. Séparer chronologiquement les données de développement et la période hors échantillon ; ne pas mélanger les bougies futures dans les indicateurs.
3. Geler les règles avant de lire les résultats hors échantillon.
4. Calculer pour chaque paire et globalement : nombre de trades, taux de réussite, gains/pertes nets en R et en pips, espérance nette par trade, profit factor, drawdown maximal, durée moyenne et coûts.
5. Déduire spread, commission et slippage des données réellement disponibles. Si les coûts historiques réels manquent, publier plusieurs scénarios de coûts et signaler explicitement qu'il s'agit d'hypothèses.
6. Vérifier qu'un résultat global n'est pas porté par une seule paire.
7. Exiger au moins 200 trades hors échantillon avant toute conclusion robuste. Si le nombre est inférieur, conclure « données insuffisantes ».
8. Le seuil de 65 % est un objectif à vérifier, jamais une hypothèse ni une garantie. Un taux supérieur à 65 % ne suffit pas : l'espérance nette doit être positive et le drawdown acceptable, après coûts.

## Critères de rejet

Rejeter ou revoir la variante si elle présente une espérance nette négative hors échantillon, si les frais effacent l'avantage, si le résultat dépend d'une seule paire ou si les performances s'effondrent dans un scénario de coûts légèrement plus élevé.

## Périmètre de cette première étape

Cette version ne contient que la spécification. Aucun fichier de production, moteur navigateur, workflow de surveillance, notification, interface ou paramètre de `main` n'est modifié. L'implémentation du moteur et le backtest seront ajoutés séparément après audit des scripts et des données déjà présents dans le dépôt.
