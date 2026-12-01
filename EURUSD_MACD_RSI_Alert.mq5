//+------------------------------------------------------------------+
//| EURUSD_MACD_RSI_Alert.mq5                                        |
//| Alert-only Expert Advisor: MACD and RSI both declining on M5.    |
//| No orders are ever sent.                                         |
//+------------------------------------------------------------------+
#property strict
#property version   "1.00"
#property description "EURUSD M5 alert when MACD main line and RSI(14) both decline."

input int InpRSIPeriod = 14;
input int InpMACDFast = 12;
input int InpMACDSlow = 26;
input int InpMACDSignal = 9;
input bool InpUsePopupAlert = true;
input bool InpUsePushNotification = true;

int      g_macdHandle = INVALID_HANDLE;
int      g_rsiHandle  = INVALID_HANDLE;
datetime g_lastBarTime = 0;

bool IsEURUSD()
{
   string symbol = _Symbol;
   StringToUpper(symbol);
   return (StringFind(symbol, "EURUSD") >= 0);
}

int OnInit()
{
   if(_Period != PERIOD_M5)
   {
      Print("Attach this EA to an EUR/USD M5 chart.");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(!IsEURUSD())
   {
      Print("This alert EA is restricted to EUR/USD symbols.");
      return INIT_PARAMETERS_INCORRECT;
   }

   g_macdHandle = iMACD(_Symbol, PERIOD_M5, InpMACDFast, InpMACDSlow,
                        InpMACDSignal, PRICE_CLOSE);
   g_rsiHandle = iRSI(_Symbol, PERIOD_M5, InpRSIPeriod, PRICE_CLOSE);

   if(g_macdHandle == INVALID_HANDLE || g_rsiHandle == INVALID_HANDLE)
   {
      Print("Unable to create MACD/RSI indicator handles. Error: ", GetLastError());
      return INIT_FAILED;
   }

   g_lastBarTime = iTime(_Symbol, PERIOD_M5, 0);
   Print("EUR/USD M5 MACD + RSI alert EA initialized. Alert-only; no trading.");
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   if(g_macdHandle != INVALID_HANDLE)
      IndicatorRelease(g_macdHandle);
   if(g_rsiHandle != INVALID_HANDLE)
      IndicatorRelease(g_rsiHandle);
}

void OnTick()
{
   datetime currentBarTime = iTime(_Symbol, PERIOD_M5, 0);
   if(currentBarTime == 0 || currentBarTime == g_lastBarTime)
      return;

   // Evaluate once, immediately after a new M5 candle starts:
   // shifts 1 and 2 are the two most recently CLOSED candles.
   g_lastBarTime = currentBarTime;

   double macdRecent[1], macdPrevious[1];
   double rsiRecent[1], rsiPrevious[1];

   if(CopyBuffer(g_macdHandle, 0, 1, 1, macdRecent) != 1 ||
      CopyBuffer(g_macdHandle, 0, 2, 1, macdPrevious) != 1 ||
      CopyBuffer(g_rsiHandle, 0, 1, 1, rsiRecent) != 1 ||
      CopyBuffer(g_rsiHandle, 0, 2, 1, rsiPrevious) != 1)
   {
      Print("Indicator data not ready. Error: ", GetLastError());
      return;
   }

   bool macdDeclining = (macdRecent[0] < macdPrevious[0]);
   bool rsiDeclining  = (rsiRecent[0] < rsiPrevious[0]);

   if(macdDeclining && rsiDeclining)
   {
      string message = StringFormat(
         "EUR/USD M5: MACD et RSI en baisse. MACD %.6f -> %.6f ; RSI %.2f -> %.2f. Signal d'alerte uniquement, pas un ordre SELL.",
         macdPrevious[0], macdRecent[0], rsiPrevious[0], rsiRecent[0]);

      if(InpUsePopupAlert)
         Alert(message);

      if(InpUsePushNotification)
      {
         ResetLastError();
         if(!SendNotification(message))
            Print("Push notification failed. Check MT5 Notifications settings. Error: ", GetLastError());
      }

      Print(message);
   }
}
