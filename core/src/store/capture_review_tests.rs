use super::*;
use std::sync::{Arc, Barrier};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self { Self(std::env::temp_dir().join(format!("capture-review-test-{}", new_id()))) }
    fn store(&self) -> Store { Store::open(&self.0).unwrap() }
}

impl Drop for Fixture {
    fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
}

fn item(title: &str) -> ExtractedTodo { ExtractedTodo { title: title.into(), ..Default::default() } }

fn stage(store: &Store, titles: &[&str]) -> (Capture, CaptureReview) {
    let capture = store.create_capture(new_id(), "test.png".into()).unwrap();
    assert!(store.stage_review(&capture.id, titles.iter().map(|title| item(title)).collect()).unwrap());
    let review = store.snapshot().captures.iter().find(|c| c.id == capture.id).unwrap().review.clone().unwrap();
    (capture, review)
}

fn request(review: CaptureReview) -> ReviewRequest { ReviewRequest { revision: review.revision, items: review.items } }

#[test]
fn analysis_stages_zero_one_or_many_without_creating_tasks_or_duplicates() {
    let fixture = Fixture::new();
    let store = fixture.store();
    store.add_todo(item("기존 업무"), 1, None, None).unwrap();
    let existing = serde_json::to_value(store.snapshot().todos).unwrap();
    let empty = store.create_capture(new_id(), "empty.png".into()).unwrap();
    assert!(store.stage_review(&empty.id, vec![]).unwrap());
    for titles in [&["한 건"][..], &["기존 업무", "여러 업무"][..]] {
        let (capture, review) = stage(&store, titles);
        assert_eq!(review.items.len(), titles.len());
        assert!(review.items.iter().all(|i| i.todo.due.is_none()));
        assert_eq!(store.snapshot().captures.iter().find(|c| c.id == capture.id).unwrap().status, CaptureStatus::AwaitingReview);
    }
    let d = store.snapshot();
    assert_eq!(d.captures[0].status, CaptureStatus::Done { added: 0, held: 0 });
    assert!(d.captures[0].review.is_none());
    assert_eq!(serde_json::to_value(d.todos).unwrap(), existing);
    assert!(d.pending.is_empty(), "duplicates are only checked when the user approves");
    let reopened = fixture.store().snapshot();
    assert_eq!(reopened.captures[1].status, CaptureStatus::AwaitingReview);
    assert!(reopened.pending.is_empty());
}

#[test]
fn saved_edits_and_selection_survive_restart_then_only_approved_items_register() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let (capture, mut review) = stage(&store, &["AI 제안", "선택하지 않을 업무"]);
    let initial_revision = review.revision.clone();
    review.items[0].todo = ExtractedTodo {
        title: "  사용자가   고친 업무  ".into(), due: NaiveDate::from_ymd_opt(2027, 1, 20), due_time: None,
        sender: Some("  기획처  ".into()), method: Some("전자결재".into()),
        contact: Some("홍 담당자".into()), detail: Some("수정한 내용".into()),
    };
    review.items[0].priority = 3;
    review.items[0].repeat = Some(Repeat::Monthly);
    review.items[1].selected = false;
    let updated = store.save_review(&capture.id, request(review.clone())).unwrap().unwrap();
    assert_ne!(updated.revision, initial_revision);
    assert_eq!(store.approve_review(&capture.id, request(review)).unwrap(), Err(ReviewError::Conflict));
    assert!(store.snapshot().todos.is_empty());
    drop(store);
    let store = fixture.store();
    assert_eq!(store.snapshot().captures[0].review.as_ref(), Some(&updated));
    // Saving a response that was lost in transit is safe to retry, even after restart.
    let replay = ReviewRequest { revision: initial_revision, items: updated.items.clone() };
    assert_eq!(store.save_review(&capture.id, replay).unwrap().unwrap(), updated);
    let result = store.approve_review(&capture.id, request(updated)).unwrap().unwrap();
    assert_eq!((result.added, result.held, result.todo_ids.len(), result.pending_ids.len()), (1, 0, 1, 0));
    let d = store.snapshot();
    let t = &d.todos[0];
    assert_eq!(t.title, "사용자가 고친 업무");
    assert_eq!(t.due, NaiveDate::from_ymd_opt(2027, 1, 20));
    assert_eq!(t.sender.as_deref(), Some("기획처"));
    assert_eq!(t.method.as_deref(), Some("전자결재"));
    assert_eq!(t.contact.as_deref(), Some("홍 담당자"));
    assert_eq!(t.detail.as_deref(), Some("수정한 내용"));
    assert_eq!((t.priority, t.repeat), (3, Some(Repeat::Monthly)));
    assert_eq!(t.capture_id, capture.id);
    assert!(d.captures[0].review.is_none());
}

#[test]
fn selected_subset_keeps_unknown_due_empty_and_rechecks_new_duplicates() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let (capture, mut review) = stage(&store, &["이미 등록된 안내 업무", "남길 업무", "제외할 업무"]);
    // Another action registers a task while the review dialog is open.
    store.add_todo(item("이미 등록된 안내 업무"), 0, None, None).unwrap();
    review.items.pop();
    let result = store.approve_review(&capture.id, request(review)).unwrap().unwrap();
    assert_eq!((result.added, result.held), (1, 1));
    let d = store.snapshot();
    assert_eq!(d.todos.len(), 2);
    assert_eq!(d.pending.len(), 1);
    assert!(d.todos.iter().all(|t| t.due.is_none()));
    assert_eq!(d.pending[0].id, result.pending_ids[0]);
    assert_eq!(d.pending[0].todo.title, "이미 등록된 안내 업무");
    assert_eq!(d.pending[0].matches[0].todo_id, d.todos[0].id);
}

#[test]
fn repeated_and_concurrent_approval_returns_one_persisted_receipt() {
    let fixture = Fixture::new();
    let store = Arc::new(fixture.store());
    let (capture, review) = stage(&store, &["한 번만 등록"]);
    let barrier = Arc::new(Barrier::new(3));
    let mut threads = Vec::new();
    for _ in 0..2 {
        let (store, barrier, id, review) = (store.clone(), barrier.clone(), capture.id.clone(), review.clone());
        threads.push(std::thread::spawn(move || {
            barrier.wait();
            store.approve_review(&id, request(review)).unwrap().unwrap()
        }));
    }
    barrier.wait();
    let results: Vec<_> = threads.into_iter().map(|thread| thread.join().unwrap()).collect();
    assert_eq!(results[0], results[1]);
    assert_eq!(results[0].added, 1);
    assert_eq!(store.snapshot().todos.len(), 1);
    assert!(store.snapshot().pending.is_empty());
    drop(store);
    let reopened = fixture.store();
    assert_eq!(reopened.approve_review(&capture.id, request(review)).unwrap().unwrap(), results[0]);
    assert_eq!(reopened.snapshot().todos.len(), 1);
    assert!(reopened.snapshot().pending.is_empty());
}

#[test]
fn invalid_batches_and_failed_disk_writes_leave_every_draft_and_todo_untouched() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let (capture, review) = stage(&store, &["첫 업무", "둘째 업무"]);
    let before = std::fs::read(fixture.0.join("store.json")).unwrap();
    for invalid in 0..4 {
        let mut edited = review.clone();
        match invalid {
            0 => edited.items[1].todo.title = " \n ".into(),
            1 => edited.items[1].priority = 4,
            2 => edited.items[1].id = edited.items[0].id.clone(),
            _ => edited.items[1].id = "not-this-capture".into(),
        }
        assert!(matches!(store.approve_review(&capture.id, request(edited)).unwrap(), Err(ReviewError::Invalid(_))));
        assert_eq!(std::fs::read(fixture.0.join("store.json")).unwrap(), before);
        assert_eq!(store.snapshot().captures[0].review.as_ref(), Some(&review));
        assert!(store.snapshot().todos.is_empty());
    }
    // A blocked temporary write simulates a full/unwritable data directory without special privileges.
    std::fs::create_dir(fixture.0.join("store.json.tmp")).unwrap();
    assert!(store.approve_review(&capture.id, request(review.clone())).is_err());
    assert_eq!(std::fs::read(fixture.0.join("store.json")).unwrap(), before);
    assert_eq!(store.snapshot().captures[0].review.as_ref(), Some(&review));
    assert!(store.snapshot().todos.is_empty());
    std::fs::remove_dir(fixture.0.join("store.json.tmp")).unwrap();
    assert_eq!(store.approve_review(&capture.id, request(review)).unwrap().unwrap().added, 2);
}

#[test]
fn discard_retry_and_trash_never_register_or_lose_drafts_implicitly() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let (capture, review) = stage(&store, &["보류한 추출"]);
    assert!(store.retry(&capture.id).unwrap().is_none(), "review must be explicitly resolved first");
    assert!(store.delete_capture(&capture.id).unwrap());
    assert_eq!(store.approve_review(&capture.id, request(review.clone())).unwrap(), Err(ReviewError::NotFound));
    assert!(store.snapshot().todos.is_empty());
    drop(store);
    let store = fixture.store();
    assert_eq!(store.restore_trash(&[capture.id.clone()]).unwrap().count, 1);
    assert_eq!(store.snapshot().captures[0].review.as_ref(), Some(&review));
    store.discard_review(&capture.id, &review.revision).unwrap().unwrap();
    store.discard_review(&capture.id, &review.revision).unwrap().unwrap();
    assert_eq!(store.approve_review(&capture.id, request(review.clone())).unwrap(), Err(ReviewError::Conflict));
    assert!(store.snapshot().todos.is_empty());
    assert!(store.retry(&capture.id).unwrap().is_some());
    assert!(store.stage_review(&capture.id, vec![item("다시 분석한 업무")]).unwrap());
    assert_eq!(store.approve_review(&capture.id, request(review)).unwrap(), Err(ReviewError::Conflict));
    assert!(store.delete_capture(&capture.id).unwrap());
    assert_eq!(store.purge_trash(&[capture.id]).unwrap(), 1);
    assert!(store.snapshot().todos.is_empty());
    assert!(store.trash_items().is_empty());
}

#[test]
fn legacy_tasks_are_unchanged_and_reanalysis_does_not_recreate_trashed_work() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let capture = store.create_capture(new_id(), "old.png".into()).unwrap();
    store.complete(&capture.id, vec![item("예전 등록 업무")]).unwrap();
    let before = serde_json::to_value(store.snapshot().todos).unwrap();
    drop(store);
    let store = fixture.store();
    assert_eq!(serde_json::to_value(store.snapshot().todos).unwrap(), before);
    assert!(store.snapshot().captures[0].review.is_none());
    let todo_id = store.snapshot().todos[0].id.clone();
    store.delete_todo(&todo_id).unwrap();
    store.retry(&capture.id).unwrap().unwrap();
    store.stage_review(&capture.id, vec![item("예전 등록 업무")]).unwrap();
    let review = store.snapshot().captures[0].review.clone().unwrap();
    assert_eq!(store.approve_review(&capture.id, request(review)).unwrap().unwrap(), ReviewResult::default());
    assert!(store.snapshot().todos.is_empty());
    assert!(store.snapshot().pending.is_empty());
}
