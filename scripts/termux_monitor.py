#!/usr/bin/env python3
"""Boucle légère Termux pour les alertes M5 sur bougies clôturées.

Interroge le script existant une fois par minute. Ce n'est PAS un flux tick par tick.
Arrêt : CTRL+C.
"""
import time
from datetime import datetime, timezone

from forex_alerts import main as run_once

INTERVAL_SECONDS = 60


def main():
    print("TREND-DETECTOR-IA — surveillance Termux démarrée.")
    print("7 paires M5 ; contrôle toutes les 60 secondes ; bougies clôturées uniquement.")
    print("Aucun ordre n'est envoyé. Arrêt avec CTRL+C.")
    try:
        while True:
            started = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
            print("\n[" + started + "] Nouveau contrôle...", flush=True)
            try:
                run_once()
            except SystemExit as exc:
                if exc.code not in (None, 0):
                    print("Un contrôle a rencontré une ou plusieurs erreurs ; nouvelle tentative au prochain cycle.", flush=True)
            except Exception as exc:
                print("Erreur inattendue : " + str(exc), flush=True)
            time.sleep(INTERVAL_SECONDS)
    except KeyboardInterrupt:
        print("\nSurveillance arrêtée par l'utilisateur.", flush=True)


if __name__ == "__main__":
    main()
