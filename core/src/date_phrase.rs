//! Korean date phrases in a request ("다음주 월", "내일", "12월 7일") resolved against a given today.
use chrono::{Datelike, Days, Months, NaiveDate};

/// Inclusive due-date range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Span {
    pub first: NaiveDate,
    pub last: NaiveDate,
}

impl Span {
    fn day(d: NaiveDate) -> Self {
        Span { first: d, last: d }
    }
    pub fn contains(&self, d: NaiveDate) -> bool {
        (self.first..=self.last).contains(&d)
    }
}

pub(crate) struct DatePhrase {
    pub span: Option<Span>,
    /// Indices into `words(message)` that named the date, so they are not matched as title words.
    pub consumed: Vec<usize>,
}

pub(crate) fn words(message: &str) -> Vec<&str> {
    message.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect()
}

pub(crate) fn weekday_name(d: NaiveDate) -> &'static str {
    ["월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일"][d.weekday().num_days_from_monday() as usize]
}

const PARTICLES: [&str; 18] = ["까지는", "부터는", "에는", "이나", "나", "까지", "부터", "에서", "에", "엔", "은", "는", "의", "도", "만", "이", "가", "로"];
const WEEKS: [(&str, i64); 7] = [("이번주", 0), ("금주", 0), ("다음주", 1), ("담주", 1), ("차주", 1), ("지난주", -1), ("저번주", -1)];
const MONTHS: [(&str, i32); 5] = [("이번달", 0), ("다음달", 1), ("담달", 1), ("지난달", -1), ("저번달", -1)];
const DAYS: [(&str, i64); 6] = [("오늘", 0), ("내일", 1), ("모레", 2), ("어제", -1), ("그제", -2), ("그저께", -2)];
const WEEKDAYS: [&str; 7] = ["월", "화", "수", "목", "금", "토", "일"];

enum Item {
    Day(NaiveDate),
    Week(NaiveDate),
    Month(NaiveDate),
    /// Days from Monday. "월요일" alone means the next one; "월" names a day only right after a week.
    Weekday { from_monday: u32, abbreviated: bool },
    Other,
}

fn strip_particle(word: &str) -> &str {
    PARTICLES
        .iter()
        .find_map(|p| word.strip_suffix(p).filter(|w| !w.is_empty()))
        .unwrap_or(word)
}

fn shift_days(d: NaiveDate, n: i64) -> NaiveDate {
    if n >= 0 { d.checked_add_days(Days::new(n as u64)) } else { d.checked_sub_days(Days::new(n.unsigned_abs())) }.unwrap_or(d)
}

fn monday(d: NaiveDate) -> NaiveDate {
    shift_days(d, -(d.weekday().num_days_from_monday() as i64))
}

fn first_of_month(d: NaiveDate, offset: i32) -> NaiveDate {
    let first = d.with_day(1).unwrap_or(d);
    let m = Months::new(offset.unsigned_abs());
    if offset >= 0 { first.checked_add_months(m) } else { first.checked_sub_months(m) }.unwrap_or(first)
}

fn number_before<'a>(s: &'a str, unit: char) -> Option<(u32, &'a str)> {
    let at = s.find(unit)?;
    let n = s[..at].parse().ok()?;
    Some((n, &s[at + unit.len_utf8()..]))
}

/// The year among last, this and next whose month/day lies closest to today.
fn nearest(today: NaiveDate, month: u32, day: u32) -> Option<NaiveDate> {
    (today.year() - 1..=today.year() + 1)
        .filter_map(|y| NaiveDate::from_ymd_opt(y, month, day))
        .min_by_key(|d| (*d - today).num_days().abs())
}

fn weekday(s: &str) -> Option<Item> {
    let (head, abbreviated) = s.strip_suffix("요일").or_else(|| s.strip_suffix("욜")).map_or((s, true), |h| (h, false));
    // A bare "일" is the noun "work" ("이번 주 일 알려줘"), never Sunday.
    let from_monday = WEEKDAYS.iter().position(|w| *w == head && !(abbreviated && head == "일"))?;
    Some(Item::Weekday { from_monday: from_monday as u32, abbreviated })
}

fn item(word: &str, today: NaiveDate) -> Item {
    let w = strip_particle(word);
    if let Some((_, n)) = DAYS.iter().find(|(name, _)| *name == w) {
        return Item::Day(shift_days(today, *n));
    }
    if let Some((_, n)) = MONTHS.iter().find(|(name, _)| *name == w) {
        return Item::Month(first_of_month(today, *n));
    }
    if let Some((name, n)) = WEEKS.iter().find(|(name, _)| w.starts_with(name)) {
        let start = monday(shift_days(today, 7 * n));
        // Glued forms: "다음주월요일", "다음주월", and "이번주업무" (rest is not a day).
        return match weekday(&w[name.len()..]) {
            Some(Item::Weekday { from_monday, .. }) => Item::Day(shift_days(start, from_monday as i64)),
            _ => Item::Week(start),
        };
    }
    if let Some(day) = weekday(w) {
        return day;
    }
    if let Some((month, rest)) = number_before(w, '월') {
        return match number_before(rest, '일') {
            Some((day, "")) => nearest(today, month, day).map_or(Item::Other, Item::Day),
            None if rest.is_empty() && (1..=12).contains(&month) => {
                nearest(today, month, 1).map_or(Item::Other, Item::Month)
            }
            _ => Item::Other,
        };
    }
    if let Some((day, "")) = number_before(w, '일') {
        return today.with_day(day).map_or(Item::Other, Item::Day);
    }
    Item::Other
}

/// "다음 주" and "12월 7일" span two words; join them so each phrase is one word.
fn joined<'a>(words: &[&'a str]) -> Vec<(String, Vec<usize>)> {
    let mut out: Vec<(String, Vec<usize>)> = vec![];
    for (i, w) in words.iter().enumerate() {
        if let Some((prev, at)) = out.last_mut() {
            let week_or_month = ["이번", "다음", "지난", "저번"].contains(&prev.as_str()) && (w.starts_with('주') || w.starts_with('달'));
            let month_day = number_before(prev, '월').is_some_and(|(_, rest)| rest.is_empty()) && number_before(strip_particle(w), '일').is_some();
            if week_or_month || month_day {
                prev.push_str(w);
                at.push(i);
                continue;
            }
        }
        out.push((w.to_string(), vec![i]));
    }
    out
}

pub(crate) fn parse(message: &str, today: NaiveDate) -> DatePhrase {
    let words = words(message);
    let groups = joined(&words);
    let items: Vec<Item> = groups.iter().map(|(w, _)| item(w, today)).collect();
    let mut spans = vec![];
    let mut consumed = vec![];
    let mut i = 0;
    while i < items.len() {
        let span = match (&items[i], items.get(i + 1)) {
            (Item::Week(start), Some(Item::Weekday { from_monday, .. })) => {
                consumed.extend(&groups[i + 1].1);
                let day = shift_days(*start, *from_monday as i64);
                consumed.extend(&groups[i].1);
                i += 1;
                Some(Span::day(day))
            }
            (Item::Weekday { from_monday, abbreviated: false }, _) => {
                let ahead = (*from_monday as i64 - today.weekday().num_days_from_monday() as i64).rem_euclid(7);
                Some(Span::day(shift_days(today, ahead)))
            }
            (Item::Day(d), _) => Some(Span::day(*d)),
            (Item::Week(start), _) => Some(Span { first: *start, last: shift_days(*start, 6) }),
            (Item::Month(first), _) => Some(Span { first: *first, last: shift_days(first_of_month(*first, 1), -1) }),
            (Item::Weekday { abbreviated: true, .. } | Item::Other, _) => None,
        };
        if let Some(mut span) = span {
            // "월요일까지" asks for everything due from today through that day.
            if groups[i].0.contains("까지") && span.first > today {
                span.first = today;
            }
            consumed.extend(&groups[i].1);
            spans.push(span);
        }
        i += 1;
    }
    consumed.sort_unstable();
    consumed.dedup();
    let span = spans.iter().copied().reduce(|a, b| Span { first: a.first.min(b.first), last: a.last.max(b.last) });
    DatePhrase { span, consumed }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }

    #[test]
    fn resolves_relative_korean_dates_against_today() {
        // 2026-12-02 is a Wednesday.
        let today = d("2026-12-02");
        let cases: &[(&str, Option<(&str, &str)>)] = &[
            ("오늘 할 일", Some(("2026-12-02", "2026-12-02"))),
            ("내일 할 일", Some(("2026-12-03", "2026-12-03"))),
            ("내일까지 뭐 있어", Some(("2026-12-02", "2026-12-03"))),
            ("모레 업무", Some(("2026-12-04", "2026-12-04"))),
            ("어제 완료한 업무", Some(("2026-12-01", "2026-12-01"))),
            ("이번 주 업무", Some(("2026-11-30", "2026-12-06"))),
            ("이번주에 해야 될일", Some(("2026-11-30", "2026-12-06"))),
            ("다음 주에 해야 될 일", Some(("2026-12-07", "2026-12-13"))),
            ("지난주 남은 업무", Some(("2026-11-23", "2026-11-29"))),
            ("다음주 월 업무", Some(("2026-12-07", "2026-12-07"))),
            ("다음주 월요일 업무 뭐야", Some(("2026-12-07", "2026-12-07"))),
            ("다음 주 월요일에 할 일", Some(("2026-12-07", "2026-12-07"))),
            ("다음주월요일", Some(("2026-12-07", "2026-12-07"))),
            ("다음 주 수요일", Some(("2026-12-09", "2026-12-09"))),
            ("이번주업무", Some(("2026-11-30", "2026-12-06"))),
            ("이번 주 일 알려줘", Some(("2026-11-30", "2026-12-06"))),
            ("담주 화", Some(("2026-12-08", "2026-12-08"))),
            ("이번 주 금요일 마감", Some(("2026-12-04", "2026-12-04"))),
            ("이번주 일요일", Some(("2026-12-06", "2026-12-06"))),
            ("지난주 금", Some(("2026-11-27", "2026-11-27"))),
            ("금요일까지", Some(("2026-12-02", "2026-12-04"))),
            ("다음주 월요일까지 해야 하는 업무", Some(("2026-12-02", "2026-12-07"))),
            ("다음주 월욜 업무", Some(("2026-12-07", "2026-12-07"))),
            ("금욜", Some(("2026-12-04", "2026-12-04"))),
            ("월요일 회의", Some(("2026-12-07", "2026-12-07"))),
            ("수요일", Some(("2026-12-02", "2026-12-02"))),
            ("12월 7일 업무", Some(("2026-12-07", "2026-12-07"))),
            ("12월7일에 할 일", Some(("2026-12-07", "2026-12-07"))),
            ("1월 5일", Some(("2027-01-05", "2027-01-05"))),
            ("7일 업무", Some(("2026-12-07", "2026-12-07"))),
            ("이번 달 업무", Some(("2026-12-01", "2026-12-31"))),
            ("다음달 일정", Some(("2027-01-01", "2027-01-31"))),
            ("지난달", Some(("2026-11-01", "2026-11-30"))),
            ("2월 업무", Some(("2027-02-01", "2027-02-28"))),
            ("오늘이나 내일", Some(("2026-12-02", "2026-12-03"))),
            ("내 일정 알려줘", None),
            ("할 일 알려줘", None),
            ("월 보고서", None),
            ("다음에 뭐 하면 돼", None),
            ("2월 30일", None),
            ("32일", None),
            ("브릿지교과목 진행 상황", None),
        ];
        for (message, want) in cases {
            let got = parse(message, today).span.map(|s| (s.first, s.last));
            assert_eq!(got, want.map(|(a, b)| (d(a), d(b))), "{message}");
        }
    }

    #[test]
    fn consumes_only_the_date_words() {
        let today = d("2026-12-02");
        assert_eq!(parse("다음주 월 업무", today).consumed, vec![0, 1]);
        assert_eq!(parse("다음 주 월요일 보고서", today).consumed, vec![0, 1, 2]);
        assert_eq!(parse("12월 7일 보고서", today).consumed, vec![0, 1]);
        assert!(parse("월 보고서", today).consumed.is_empty());
    }
}
