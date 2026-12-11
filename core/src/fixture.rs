//! The 2026 AX브릿지 교과목 개발 지원 plan as a project, from the 추진일정 and 운영일정 tables of the
//! plan document. Used by a test and by `cargo run -p core --example seed_projects` for screenshots.
use crate::remote::ExtractedTodo;
use crate::store::{Finish, Project, Store};
use chrono::{NaiveDate, NaiveTime};

/// (stage, [(title, due as "YYYY-MM-DD" or "YYYY-MM-DD HH:MM", done, checklist)]).
type Plan = [(&'static str, &'static [(&'static str, Option<&'static str>, bool, &'static [&'static str])])];

const AX_BRIDGE: &Plan = &[
    ("사전 요구도 조사", &[
        ("교과목 개발 계획 및 요구도 조사 공문 발송 (전 학과)", Some("2026-06-26"), true, &[]),
        ("학과별 개발 계획·요구사항 취합", Some("2026-07-10"), true, &[]),
    ]),
    ("교과목 선정·결과보고", &[
        ("지원 범위 및 개발 교과목 선정 회의", Some("2026-08-19"), true, &[]),
        ("요구도 조사 결과 및 교과목 선정 결과 보고", Some("2026-08-21"), true, &[]),
    ]),
    ("사업 운영 회의", &[("개발 선정 학과 대상 사업 운영 회의 (지원규모·예산·방식 안내)", Some("2026-08-25"), true, &[])]),
    ("예산 계획서 제출", &[("전공별 교과목 개발 계획 및 예산 신청서 제출", Some("2026-08-31"), true, &[])]),
    ("교과목 개발", &[
        ("C형 학과 융합MD 교육과정 개발안 제출 확인", Some("2026-09-30"), true, &[]),
        ("교무처 교육과정 개편안 제출 안내", Some("2026-12-04 14:00"), false, &[]),
        ("개발 교과목명 AI 명시 여부 확인", Some("2026-12-11"), false, &["A형 1과목", "B형 5과목", "C형 융합MD 포함 과목"]),
        ("확정 예산 용도별 집행 점검", Some("2026-12-18"), false, &[]),
    ]),
    ("결과 제출", &[("학과별 결과보고서·정산서류 취합 (14과목)", Some("2027-01-22"), false, &["수업계획서", "교안", "결과보고서", "정산 서류"])]),
    ("정산·지급", &[("학과별 개발비 정산·지급", Some("2027-01-29"), false, &[])]),
    ("최종 결과보고", &[
        ("최종 결과보고", Some("2027-02-26"), false, &[]),
        ("성과지표 확인: AX 브릿지 교과목 개발 14건", Some("2027-02-26"), false, &[]),
    ]),
];

/// Adds the project and its todos to `store`, done ones checked off on their due day.
pub fn seed_ax_bridge(store: &Store) -> std::io::Result<Project> {
    let refused = |e| std::io::Error::other(format!("{e:?}"));
    let project = store.create_project("2026 AX브릿지 교과목 개발 지원", NaiveDate::from_ymd_opt(2026, 6, 1), NaiveDate::from_ymd_opt(2027, 2, 28), AX_BRIDGE.iter().map(|(s, _)| s.to_string()).collect(), None)?.map_err(refused)?;
    for (stage, (_, tasks)) in project.stages.iter().zip(AX_BRIDGE) {
        for (title, due, done, checklist) in *tasks {
            let (day, time) = due.map_or((None, None), |d| d.split_once(' ').map_or((Some(d), None), |(d, t)| (Some(d), Some(t))));
            let due = day.map(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap());
            let due_time = time.map(|t| NaiveTime::parse_from_str(t, "%H:%M").unwrap());
            let item = ExtractedTodo { title: title.to_string(), due, due_time, ..Default::default() };
            let (todo, _) = store.add_to_stage(&project.id, &stage.id, None, item, 0)?.map_err(refused)?;
            for text in *checklist {
                store.add_check(&todo.id, text)?.map_err(refused)?;
            }
            if *done {
                store.finish_todo(&todo.id, Finish { done_on: due.unwrap(), note: String::new(), follow_ups: vec![] })?;
            }
        }
    }
    let snapshot = store.snapshot();
    Ok(snapshot.projects.into_iter().find(|p| p.id == project.id).unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{new_id, ChangeKind, TodoPatch};

    #[test]
    fn the_ax_bridge_plan_is_one_project_of_ordinary_todos() {
        let dir = std::env::temp_dir().join(format!("ct-ax-{}", new_id()));
        let s = Store::open(&dir).unwrap();
        let p = seed_ax_bridge(&s).unwrap();
        let names: Vec<_> = p.stages.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["사전 요구도 조사", "교과목 선정·결과보고", "사업 운영 회의", "예산 계획서 제출", "교과목 개발", "결과 제출", "정산·지급", "최종 결과보고"]);

        let d = s.snapshot();
        let by_title = |t: &str| d.todos.iter().find(|x| x.title == t).unwrap().clone();
        let titles = |i: usize| p.stages[i].todo_ids.iter().map(|id| d.todos.iter().find(|t| &t.id == id).unwrap().title.as_str()).collect::<Vec<_>>();
        assert_eq!(titles(4)[..2], ["C형 학과 융합MD 교육과정 개발안 제출 확인", "교무처 교육과정 개편안 제출 안내"]);
        assert_eq!(titles(7)[1], "성과지표 확인: AX 브릿지 교과목 개발 14건");
        let collect = by_title("학과별 결과보고서·정산서류 취합 (14과목)");
        assert_eq!((collect.due, collect.checklist.len(), collect.done), (NaiveDate::from_ymd_opt(2027, 1, 22), 4, false));
        assert!(by_title("C형 학과 융합MD 교육과정 개발안 제출 확인").done);
        assert_eq!(d.todos.len(), p.stages.iter().map(|s| s.todo_ids.len()).sum::<usize>(), "every task is a todo in the list, once");

        let notice = by_title("교무처 교육과정 개편안 제출 안내");
        assert_eq!(notice.due_time, NaiveTime::from_hms_opt(14, 0, 0));
        s.update_todo(&notice.id, TodoPatch { due: Some(NaiveDate::from_ymd_opt(2027, 1, 8)), ..Default::default() }).unwrap().unwrap();
        s.place(&p.id, &notice.id, &p.stages[5].id, 0).unwrap().unwrap();
        let moved = s.snapshot().todos.into_iter().find(|t| t.id == notice.id).unwrap();
        assert_eq!(moved.due, NaiveDate::from_ymd_opt(2027, 1, 8), "a date set anywhere is the project's date; moving keeps it");
        assert_eq!(moved.history.last().unwrap().kind, ChangeKind::StageMoved { project: p.name.clone(), from: "교과목 개발".into(), to: "결과 제출".into() });
    }
}
