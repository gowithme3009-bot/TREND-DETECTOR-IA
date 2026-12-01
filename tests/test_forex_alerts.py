import unittest

from scripts.forex_alerts import detect_conditions


class TestForexAlertConditions(unittest.TestCase):
    def test_bearish_two_step_decline_above_70(self):
        result = detect_conditions([3, 2, 1], [82, 78, 74])
        self.assertTrue(result["bearish_start"])
        self.assertFalse(result["bearish_cross"])

    def test_bearish_cross_below_70_with_falling_macd(self):
        result = detect_conditions([3, 2, 1], [74, 71, 69])
        self.assertTrue(result["bearish_cross"])
        self.assertFalse(result["bearish_start"])

    def test_bullish_two_step_rise_below_30(self):
        result = detect_conditions([1, 2, 3], [18, 22, 26])
        self.assertTrue(result["bullish_start"])
        self.assertFalse(result["bullish_cross"])

    def test_bullish_cross_above_30_with_rising_macd(self):
        result = detect_conditions([1, 2, 3], [26, 29, 31])
        self.assertTrue(result["bullish_cross"])
        self.assertFalse(result["bullish_start"])

    def test_no_signal_outside_thresholds(self):
        result = detect_conditions([3, 2, 1], [65, 64, 63])
        self.assertFalse(result["bearish_start"])
        self.assertFalse(result["bearish_cross"])
        self.assertFalse(result["bullish_start"])
        self.assertFalse(result["bullish_cross"])

    def test_no_bearish_cross_when_macd_rises(self):
        result = detect_conditions([1, 2, 3], [74, 71, 69])
        self.assertFalse(result["bearish_cross"])

    def test_requires_three_values(self):
        with self.assertRaises(ValueError):
            detect_conditions([1, 2], [20, 25])


if __name__ == "__main__":
    unittest.main()
