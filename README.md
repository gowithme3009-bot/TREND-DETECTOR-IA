# TREND-DETECTOR-IA

Laboratoire pédagogique Forex, mobile-first, sans connexion à un compte de courtage et sans exécution d'ordres.

## Périmètre du moteur reconstruit

- Sept paires : EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CHF, USD/CAD et NZD/USD.
- Données OHLC BiQuote M5 et M15 ; uniquement les bougies explicitement clôturées.
- Modèle identique de trois bougies en M5 et M15 ; seuls les corps sont utilisés, jamais les mèches.
- Haussier : petite bougie 1 rouge ; bougie 2 verte dont le corps mesure au moins deux fois celui de la bougie 1 ; bases des deux corps alignées avec une tolérance maximale de 15 % du plus petit corps ; bougie 3 verte, sans contrainte de taille.
- Baissier : règle inverse ; petite bougie 1 verte ; bougie 2 rouge au moins deux fois plus grande ; sommets des corps alignés avec une tolérance maximale de 15 % du plus petit corps ; bougie 3 rouge.
- Synchronisation stricte : la clôture de M5 bougie 2 doit être exactement celle de M15 bougie 3 ; M5 bougie 3 doit commencer à cette frontière.
- Le signal n'est calculé qu'après clôture de M5 bougie 3.
- Parallélisme RSI (bleu) / MACD principal (rouge) obligatoire, normalisé sur les 20 dernières valeurs valides avec une tolérance de 35 % entre les pentes.
- Une seule prédiction, limitée à la bougie M5 immédiatement suivante. Si cette bougie manque, le résultat est annulé et non deviné.
- Si les données sont absentes, périmées, invalides, non consécutives ou désynchronisées, aucun signal n'est émis.

## Interface et automatisation

Ouvrir `laboratoire.html` ou publier avec GitHub Pages. Le scan navigateur vérifie les sept paires et se recale sur les cycles M5, avec un délai de sept secondes après la frontière de clôture. Le compte à rebours est indépendant du temps de téléchargement des données.

Le navigateur doit rester ouvert pour le scan côté page. Les workflows GitHub Actions sont indépendants du téléphone ; leur moteur d'alerte cloud doit être aligné sur les mêmes règles avant de considérer les notifications ntfy comme équivalentes au nouveau laboratoire.

## Tests

```bash
npm run test:engine
```

Les tests couvrent les bougies clôturées, les mèches ignorées, les deux directions, la synchronisation exacte, le rejet d'un décalage d'une milliseconde et le parallélisme RSI/MACD.

## Limites

BiQuote est un fournisseur externe. Ses cours peuvent différer de Deriv ou de MT5. Un signal technique n'est ni une probabilité de gain ni une garantie de résultat. Aucun ordre n'est envoyé.
