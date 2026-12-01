# TREND-DETECTOR-IA

Application pédagogique d'analyse Forex, mobile-first, sans connexion à un courtier ni exécution d'ordres.

## Version 2
- Télécharge les chandeliers OHLC publics de biquote.io (source tierce, sans clé pour les lectures publiques documentées).
- Exclut la bougie en cours et calcule EMA 20/50/200, RSI 14, MACD 12/26/9 et ATR 14.
- Stratégie de tendance : EMA 50/200, clôture vs EMA 20, RSI de confirmation et histogramme MACD dans le sens du mouvement.
- Stop théorique à 1,5 ATR et objectif à 2R.
- Backtest chronologique : premières 70 % des bougies réservées à la période antérieure, dernières 30 % au test hors échantillon. Une position à la fois ; si stop et objectif sont touchés dans la même bougie, le stop est compté en premier.
- Coût estimé réglable en pips ; intervalle de Wilson à 95 % pour le taux de gain historique.

## Limites
Le taux observé est un résultat historique de cet échantillon, PAS une probabilité fiable de gain futur. L'intervalle ne corrige ni les biais de sélection, ni le surajustement, ni les changements de marché, ni les différences de flux entre fournisseurs. Le backtest utilise au plus 500 bougies : moins de 30 trades est signalé comme insuffisant. Le coût réglable est une approximation du spread, des commissions, du slippage et du swap.

La source biquote.io est externe, peut changer ou être indisponible. L'application affiche une erreur plutôt que de générer des cours fictifs si le chargement échoue. Contrôler la provenance, l'heure et la qualité des données.

## Lancement
Ouvrir `index.html` ou publier avec GitHub Pages. Aucun secret ni clé API n'est requis.

## Sécurité
Aucun ordre n'est transmis à un courtier. Ne pas utiliser les statistiques pour engager de l'argent réel.