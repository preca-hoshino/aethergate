//! Monthly billing statements, payment records, and external payment provider integration.

pub mod calc;
pub mod fastspring;
pub mod service;
pub mod settings;

use chrono::{DateTime, Datelike, NaiveDate, Utc};
use chrono_tz::Tz;

/// Hardcoded billing currency code (ISO 4217), matching the user portal.
pub const BILLING_CURRENCY: &str = "CNY";

/// Number of integer billing units in one currency unit (1 unit = 0.0001).
pub const UNITS_PER_CURRENCY: f64 = 10_000.0;

/// Converts a floating-point currency amount into integer billing units (0.0001 precision).
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn to_units(amount: f64) -> i64 {
    if !amount.is_finite() || amount <= 0.0 {
        return 0;
    }
    (amount * UNITS_PER_CURRENCY).round() as i64
}

/// Converts integer billing units back into a floating-point currency amount.
#[must_use]
#[allow(clippy::cast_precision_loss)]
pub fn from_units(units: i64) -> f64 {
    units as f64 / UNITS_PER_CURRENCY
}

/// Returns the first day of the calendar month preceding `month`.
#[must_use]
pub fn previous_month(month: NaiveDate) -> NaiveDate {
    let (year, month_num) = if month.month() == 1 {
        (month.year() - 1, 12)
    } else {
        (month.year(), month.month() - 1)
    };
    NaiveDate::from_ymd_opt(year, month_num, 1).unwrap_or(month)
}

/// Returns the first day of the calendar month following `month`.
#[must_use]
pub fn next_month(month: NaiveDate) -> NaiveDate {
    let (year, month_num) = if month.month() == 12 {
        (month.year() + 1, 1)
    } else {
        (month.year(), month.month() + 1)
    };
    NaiveDate::from_ymd_opt(year, month_num, 1).unwrap_or(month)
}

/// Enumerates every calendar month from `start` through `end` inclusive.
#[must_use]
pub fn month_range(start: NaiveDate, end: NaiveDate) -> Vec<NaiveDate> {
    let mut months = Vec::new();
    let mut cursor = start;
    while cursor <= end {
        months.push(cursor);
        cursor = next_month(cursor);
    }
    months
}

/// Returns the first day of the calendar month containing `timestamp` in `tz`.
#[must_use]
pub fn month_for_timestamp(timestamp: DateTime<Utc>, tz: Tz) -> NaiveDate {
    crate::telemetry::stat_month_for_timestamp(timestamp, tz)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn units_round_trip_keeps_four_decimals() {
        assert_eq!(to_units(1.2345), 12_345);
        assert_eq!(from_units(12_345), 1.2345);
        assert_eq!(to_units(0.0), 0);
        assert_eq!(to_units(-1.0), 0);
        assert_eq!(to_units(f64::NAN), 0);
        assert_eq!(to_units(f64::INFINITY), 0);
    }

    #[test]
    fn previous_and_next_month_handle_year_rollover() {
        let Some(jan) = NaiveDate::from_ymd_opt(2027, 1, 1) else {
            return;
        };
        assert_eq!(previous_month(jan).to_string(), "2026-12-01");
        assert_eq!(next_month(jan).to_string(), "2027-02-01");
        let Some(dec) = NaiveDate::from_ymd_opt(2026, 12, 1) else {
            return;
        };
        assert_eq!(next_month(dec).to_string(), "2027-01-01");
    }

    #[test]
    fn month_range_is_inclusive() {
        let Some(start) = NaiveDate::from_ymd_opt(2026, 11, 1) else {
            return;
        };
        let Some(end) = NaiveDate::from_ymd_opt(2027, 2, 1) else {
            return;
        };
        let months = month_range(start, end);
        let labels: Vec<String> = months.iter().map(ToString::to_string).collect();
        assert_eq!(
            labels,
            vec!["2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01"]
        );
        assert_eq!(month_range(end, start).len(), 0);
    }
}
