# STRATÉGIE RSI–MACD SYNCHRONISÉE H1 / M15 / M5 — V1

> Statut : recherche et backtest uniquement. Cette branche est isolée. Aucun changement du laboratoire publié, de `main`, des alertes ntfy ou de l'envoi d'ordres.

## Objectif

Tester la stratégie utilisateur à trois unités de temps :
- H1 fixe la direction principale et doit respecter les modèles de bougies spéciaux.
- M15 confirme la même direction ; son modèle spécial de bougies n'est pas obligatoire.
- M5 confirme la même direction et déclenche le signal ; son modèle spécial n'est pas obligatoire.
- RSI bleu et MACD rouge doivent évoluer dans la même direction. La pente du RSI doit être supérieure à celle du MACD.

Aucun résultat de la variante EMA Trend Pullback ne doit être attribué à cette stratégie.

## 1. Indicateurs et données communes

- RSI(14), ligne bleue.
- MACD(12,26,9), ligne rouge uniquement pour la comparaison de direction et de pente.
- Les calculs utilisent exclusivement des bougies clôturées.
- RSI et MACD doivent monter ensemble pour un signal haussier, ou descendre ensemble pour un signal baissier.
- Une divergence de direction, une donnée manquante, périmée, invalide ou non consécutive bloque le signal.
- Les mèches ne sont jamais utilisées pour vérifier l'alignement des modèles de bougies H1 : seuls les corps sont considérés.

### Comparaison de pente

Les valeurs RSI et MACD ont des échelles différentes ; comparer leurs pentes brutes serait trompeur. Pour rendre « RSI plus pentu que MACD » mesurable, le backtest utilisera des pentes normalisées :
1. calculer la pente linéaire sur les cinq dernières valeurs clôturées de chaque indicateur ;
2. diviser chaque pente par l'écart-type de ses vingt dernières valeurs clôturées ;
3. exiger le même signe pour les deux pentes et une valeur absolue normalisée du RSI strictement supérieure à celle du MACD.

Cette convention est une opérationnalisation statistique de la règle visuelle, à documenter dans les résultats. Une analyse de sensibilité sur des fenêtres de pente de 3 et 8 bougies sera publiée séparément, sans remplacer le test principal après lecture des résultats.

## 2. H1 — Direction principale et modèle de bougies obligatoire

Le H1 donne le sens autorisé. RSI et MACD doivent être de même direction et la pente normalisée du RSI doit être plus forte.

### Modèle haussier à 4 bougies
- Bougie 1 : rouge, petit corps.
- Bougie 2 : verte, corps plus grand que celui de la bougie 1.
- Les bases des corps des bougies 1 et 2 sont presque alignées (tolérance de référence : 15 %).
- Bougies 3 et 4 : longueur libre ; la bougie 3 peut être de toute couleur. La bougie 4 clôturée confirme la direction.
- La bougie 4 est la dernière bougie de confirmation clôturée.

### Modèle haussier à 5 bougies
- Bougie 1 : rouge, petit corps.
- Bougie 2 : verte, corps plus grand que celui de la bougie 1.
- Bougie 3 : longueur libre.
- Bougie 4 : rouge.
- Bougie 5 : dernière bougie de confirmation clôturée.

### Modèles baissiers
Appliquer l'inverse exact des couleurs et des rôles des modèles haussiers :
- modèle à 4 bougies : verte petite, rouge plus grande, puis deux bougies de longueur libre ;
- modèle à 5 bougies : verte petite, rouge plus grande, une bougie libre, une verte, puis la bougie finale de confirmation.

Le corps est la distance entre ouverture et clôture. Les mèches sont ignorées. Si aucun des deux modèles correspondants à la direction n'est entièrement clôturé, H1 ne confirme pas.

## 3. M15 — Confirmation de direction

- RSI et MACD doivent être dans la même direction que H1.
- La pente normalisée du RSI doit être supérieure à celle du MACD.
- Aucun modèle spécial de bougies n'est requis.
- Parmi les trois dernières bougies M15 clôturées, au moins deux doivent être de la couleur de la direction confirmée : vertes pour un achat, rouges pour une vente.
- Si M15 est neutre ou en désaccord avec H1 : aucun signal.

## 4. M5 — Confirmation finale et déclenchement

- RSI et MACD doivent être dans la même direction que H1 et M15.
- La pente normalisée du RSI doit être supérieure à celle du MACD.
- Aucun modèle spécial de bougies n'est requis.
- Parmi les trois dernières bougies M5 clôturées, au moins deux doivent être de la couleur de la direction confirmée : vertes pour un achat, rouges pour une vente.
- Le signal n'est émis qu'après clôture de la troisième unité de temps requise et entrée théorique à l'ouverture de la bougie M5 suivante.
- Une seule idée de bougie M5 suivante par confirmation synchronisée. Aucune répétition tant qu'une nouvelle configuration complète n'est pas formée.

## 5. Synchronisation sans anticipation

Pour chaque clôture M5 :
- utiliser la dernière bougie H1 entièrement clôturée à cet instant ;
- utiliser la dernière bougie M15 entièrement clôturée à cet instant ;
- utiliser les trois dernières bougies M5 clôturées ;
- ne jamais utiliser la bougie H1 ou M15 encore en formation ;
- rejeter les fenêtres qui traversent une lacune de données ou une interruption de marché.

Les bougies H1, M15 et M5 doivent toutes pointer dans la même direction. Une seule unité en désaccord bloque la détection.

## 6. Protocole de backtest

- Instruments : EURUSD, GBPUSD, USDJPY, AUDUSD, USDCHF, USDCAD, NZDUSD.
- Source : bougies historiques Deriv, identifiées explicitement comme telles.
- Séparation chronologique : 70 % développement / 30 % hors échantillon, sans mélange.
- Exécuter le test principal avec les fenêtres de pente pré-déclarées (5 valeurs / normalisation 20).
- Exécuter les analyses de sensibilité (3 et 8 valeurs) séparément et les identifier clairement.
- Calculer nombre de signaux, taux de réussite, gains/pertes nets, espérance par trade, profit factor, drawdown maximal et résultats par paire.
- Tester les coûts à 0, 1,2 et 2,0 pips ; 1,2 pips est le scénario de comparaison, pas une mesure garantie des coûts historiques réels.
- Exiger au moins 200 trades hors échantillon avant de tirer une conclusion robuste.
- Le seuil de 65 % est un objectif, jamais une hypothèse ni une garantie. Un taux élevé ne suffit pas : l'espérance nette doit aussi être positive et le drawdown acceptable après coûts.

## 7. Critères de rejet

Rejeter ou revoir la stratégie si l'espérance nette hors échantillon est négative, si les coûts effacent l'avantage, si le résultat dépend d'une seule paire ou si les performances se dégradent fortement avec des coûts légèrement plus élevés.

## Périmètre

Cette version reste en recherche. Ne pas modifier `laboratoire.html`, `app.js`, `styles.css`, les workflows de production, `main`, les alertes ou les paramètres du laboratoire. Aucun ordre réel ne doit être envoyé.
