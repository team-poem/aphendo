use super::*;

/// Suggestions belong to their capture, including while it is in the trash. They are not todos.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CaptureReview {
    pub revision: String,
    pub items: Vec<CaptureReviewItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CaptureReviewItem {
    pub id: String,
    #[serde(default = "selected")]
    pub selected: bool,
    #[serde(flatten)]
    pub todo: ExtractedTodo,
    #[serde(default)]
    pub priority: u8,
    #[serde(default)]
    pub repeat: Option<Repeat>,
}

fn selected() -> bool { true }

#[derive(Debug, Clone, Deserialize)]
pub struct ReviewRequest {
    pub revision: String,
    pub items: Vec<CaptureReviewItem>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ReviewResult {
    pub added: u32,
    pub held: u32,
    pub todo_ids: Vec<String>,
    pub pending_ids: Vec<String>,
}

/// Stored with the final capture state in the same write as the new todos. A lost HTTP response can
/// therefore be retried after an app restart without adding another task or duplicate-review entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct ReviewReceipt {
    revision: String,
    result: ReviewResult,
    discarded: bool,
}

#[derive(Debug, PartialEq)]
pub enum ReviewError {
    NotFound,
    Conflict,
    Invalid(String),
}

fn current_review<'a>(capture: &'a Capture, revision: &str) -> Result<&'a CaptureReview, ReviewError> {
    if capture.status != CaptureStatus::AwaitingReview { return Err(ReviewError::Conflict); }
    capture.review.as_ref().filter(|r| r.revision == revision).ok_or(ReviewError::Conflict)
}

/// Validate the whole request before making any edits, so a bad last row cannot partially register
/// earlier rows. Unknown/repeated IDs also prevent stale forms from approving a different analysis.
fn validate(review: &CaptureReview, items: &[CaptureReviewItem], saving: bool) -> Result<(), ReviewError> {
    let ids: HashSet<_> = review.items.iter().map(|i| i.id.as_str()).collect();
    let mut seen = HashSet::new();
    if saving && items.len() != ids.len() {
        return Err(ReviewError::Invalid("추출 항목 전체를 함께 저장해주세요.".into()));
    }
    for item in items {
        if !ids.contains(item.id.as_str()) || !seen.insert(item.id.as_str()) {
            return Err(ReviewError::Invalid("없는 추출 항목이거나 같은 항목을 두 번 선택했습니다.".into()));
        }
        if item.priority > 3 {
            return Err(ReviewError::Invalid("중요도는 0~3입니다.".into()));
        }
        // In-progress edits may be saved for later even when their title is currently blank.
        if !saving && item.selected && item.todo.title.trim().is_empty() {
            return Err(ReviewError::Invalid("등록할 업무내용은 비울 수 없습니다.".into()));
        }
    }
    Ok(())
}

impl Store {
    /// AI completion only stages suggestions. Even exact duplicates remain drafts until approval.
    /// An empty extraction is a completed capture with zero tasks, not an empty review dialog.
    pub fn stage_review(&self, capture_id: &str, items: Vec<ExtractedTodo>) -> std::io::Result<bool> {
        self.mutate(|d| {
            let Some(c) = d.captures.iter_mut().find(|c| c.id == capture_id) else { return false };
            if !matches!(c.status, CaptureStatus::Queued | CaptureStatus::Running) { return false; }
            let items: Vec<_> = items.into_iter().filter(|i| !i.title.trim().is_empty()).map(|todo| {
                CaptureReviewItem { id: new_id(), selected: true, todo, priority: 0, repeat: None }
            }).collect();
            c.review_receipt = None;
            c.review_saved_from = None;
            if items.is_empty() {
                c.review = None;
                c.status = CaptureStatus::Done { added: 0, held: 0 };
            } else {
                c.review = Some(CaptureReview { revision: new_id(), items });
                c.status = CaptureStatus::AwaitingReview;
            }
            true
        })
    }

    /// Failed validation and failed disk writes leave both the live state and original file intact.
    /// The shared store lock covers revision checking, duplicate checking, and the final disk write.
    fn mutate_review<T>(&self, f: impl FnOnce(&mut Data) -> Result<T, ReviewError>) -> std::io::Result<Result<T, ReviewError>> {
        let mut data = self.data.lock().unwrap();
        let mut next = data.clone();
        let out = match f(&mut next) { Ok(value) => value, Err(error) => return Ok(Err(error)) };
        self.persist(&next)?;
        *data = next;
        Ok(Ok(out))
    }

    pub fn save_review(&self, capture_id: &str, request: ReviewRequest) -> std::io::Result<Result<CaptureReview, ReviewError>> {
        self.mutate_review(|d| {
            let c = d.captures.iter_mut().find(|c| c.id == capture_id).ok_or(ReviewError::NotFound)?;
            if c.status == CaptureStatus::AwaitingReview && c.review_saved_from.as_deref() == Some(&request.revision) {
                if let Some(review) = c.review.as_ref().filter(|r| r.items == request.items) { return Ok(review.clone()); }
            }
            let review = current_review(c, &request.revision)?;
            validate(review, &request.items, true)?;
            let updated = CaptureReview { revision: new_id(), items: request.items };
            c.review_saved_from = Some(request.revision);
            c.review = Some(updated.clone());
            Ok(updated)
        })
    }

    pub fn approve_review(&self, capture_id: &str, request: ReviewRequest) -> std::io::Result<Result<ReviewResult, ReviewError>> {
        self.mutate_review(|d| {
            let capture_index = d.captures.iter().position(|c| c.id == capture_id).ok_or(ReviewError::NotFound)?;
            let capture = &d.captures[capture_index];
            if let Some(receipt) = capture.review_receipt.as_ref().filter(|r| r.revision == request.revision) {
                if receipt.discarded { return Err(ReviewError::Conflict); }
                return Ok(receipt.result.clone());
            }
            let review = current_review(capture, &request.revision)?;
            validate(review, &request.items, false)?;
            if !request.items.iter().any(|item| item.selected) {
                return Err(ReviewError::Invalid("등록할 업무를 하나 이상 선택해주세요. 분석안을 버리려면 버리기를 선택해주세요.".into()));
            }
            let mut result = ReviewResult::default();
            for item in request.items.into_iter().filter(|i| i.selected) {
                let title = item.todo.title.split_whitespace().collect::<Vec<_>>().join(" ");
                let key = normalize(&title);
                // Re-analysis never recreates this capture's existing or trashed original work.
                let mine = d.todos.iter().chain(d.pending.iter().map(|p| &p.todo)).chain(archived_todos(d));
                if mine.into_iter().any(|t| t.capture_id == capture_id && normalize(&t.title) == key) { continue; }
                let todo = Todo { priority: item.priority, repeat: item.repeat, ..Todo::new(capture_id, title, item.todo) };
                match add_or_hold(d, todo) {
                    Added::Todo(t) => { result.added += 1; result.todo_ids.push(t.id); }
                    Added::Held(p) => { result.held += 1; result.pending_ids.push(p.id); }
                }
            }
            let capture = &mut d.captures[capture_index];
            capture.status = CaptureStatus::Done { added: result.added, held: result.held };
            capture.review = None;
            capture.review_saved_from = None;
            capture.review_receipt = Some(ReviewReceipt { revision: request.revision, result: result.clone(), discarded: false });
            Ok(result)
        })
    }

    pub fn discard_review(&self, capture_id: &str, revision: &str) -> std::io::Result<Result<(), ReviewError>> {
        self.mutate_review(|d| {
            let c = d.captures.iter_mut().find(|c| c.id == capture_id).ok_or(ReviewError::NotFound)?;
            if c.review_receipt.as_ref().is_some_and(|r| r.revision == revision && r.discarded) { return Ok(()); }
            current_review(c, revision)?;
            c.status = CaptureStatus::Done { added: 0, held: 0 };
            c.review = None;
            c.review_saved_from = None;
            c.review_receipt = Some(ReviewReceipt { revision: revision.into(), result: ReviewResult::default(), discarded: true });
            Ok(())
        })
    }
}
