//! In-process HTTP checks with separate temporary data; no AI requests or listening ports.
use crate::remote::ExtractedTodo;
use crate::store::{new_id, Store};
use axum::body::{to_bytes, Body};
use axum::http::{header, Method, Request, StatusCode};
use serde_json::{json, Value};
use std::path::PathBuf;
use tower::ServiceExt;

struct Fixture { dir: PathBuf, id: String }

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("capture-review-http-{}", new_id()));
        let store = Store::open(&dir).unwrap();
        let capture = store.create_capture(new_id(), "fixture.png".into()).unwrap();
        store.stage_review(&capture.id, vec![
            ExtractedTodo { title: "AI 원본 업무".into(), ..Default::default() },
            ExtractedTodo { title: "선택 제외 업무".into(), ..Default::default() },
        ]).unwrap();
        Self { dir, id: capture.id }
    }
    fn app(&self) -> axum::Router { crate::router(self.dir.clone()).unwrap() }
    fn uri(&self) -> String { format!("/api/captures/{}/review", self.id) }
}

impl Drop for Fixture {
    fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); }
}

async fn send(app: &axum::Router, method: Method, uri: &str, body: Value) -> (StatusCode, Value) {
    let response = app.clone().oneshot(Request::builder().method(method).uri(uri)
        .header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or_else(|_| json!(String::from_utf8_lossy(&bytes))))
}

async fn state(app: &axum::Router) -> Value {
    let (status, data) = send(app, Method::GET, "/api/state", Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    data
}

#[tokio::test]
async fn capture_review_http_saves_edits_then_approves_selected_and_replays_after_restart() {
    let fixture = Fixture::new();
    let app = fixture.app();
    let initial = state(&app).await;
    assert_eq!(initial["captures"][0]["status"]["kind"], "awaiting_review");
    assert_eq!(initial["todos"], json!([]));
    assert_eq!(initial["pending"], json!([]));
    let mut review = initial["captures"][0]["review"].clone();
    review["items"][0]["title"] = json!("사용자가 수정한 제목");
    review["items"][0]["detail"] = json!("수정된 설명");
    review["items"][1]["selected"] = json!(false);
    let (status, saved) = send(&app, Method::PATCH, &fixture.uri(), review.clone()).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_ne!(saved["revision"], review["revision"]);
    assert_eq!(state(&app).await["todos"], json!([]));
    drop(app);
    let app = fixture.app();
    assert_eq!(state(&app).await["captures"][0]["review"], saved);
    let (status, replay) = send(&app, Method::PATCH, &fixture.uri(), review).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(replay, saved);
    let approval = json!({ "revision": saved["revision"], "items": [saved["items"][0]] });
    let (status, result) = send(&app, Method::POST, &fixture.uri(), approval.clone()).await;
    assert_eq!(status, StatusCode::OK, "{result}");
    assert_eq!(result["added"], 1);
    assert_eq!(result["held"], 0);
    let final_state = state(&app).await;
    assert_eq!(final_state["todos"].as_array().unwrap().len(), 1);
    assert_eq!(final_state["todos"][0]["id"], result["todo_ids"][0]);
    assert_eq!(final_state["todos"][0]["title"], "사용자가 수정한 제목");
    assert_eq!(final_state["todos"][0]["detail"], "수정된 설명");
    assert!(final_state["todos"][0]["due"].is_null());
    assert_eq!(final_state["captures"][0]["status"]["kind"], "done");
    drop(app);
    let app = fixture.app();
    let (status, replay) = send(&app, Method::POST, &fixture.uri(), approval).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(replay, result);
    assert_eq!(state(&app).await["todos"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn capture_review_http_rejects_invalid_dates_stale_versions_and_partial_batches_without_mutation() {
    let fixture = Fixture::new();
    let app = fixture.app();
    let before = state(&app).await;
    let review = &before["captures"][0]["review"];
    let mut bad_date = review.clone();
    bad_date["items"][1]["due"] = json!("2026-02-30");
    assert_eq!(send(&app, Method::POST, &fixture.uri(), bad_date).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    let mut bad_title = review.clone();
    bad_title["items"][1]["title"] = json!("  ");
    assert_eq!(send(&app, Method::POST, &fixture.uri(), bad_title).await.0, StatusCode::BAD_REQUEST);
    let mut stale = review.clone();
    stale["revision"] = json!("stale");
    assert_eq!(send(&app, Method::POST, &fixture.uri(), stale).await.0, StatusCode::CONFLICT);
    let partial = json!({"revision":review["revision"],"items":[review["items"][0]]});
    assert_eq!(send(&app, Method::PATCH, &fixture.uri(), partial).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(send(&app, Method::POST, "/api/captures/missing/review", review.clone()).await.0, StatusCode::NOT_FOUND);
    assert_eq!(send(&app, Method::POST, &format!("/api/captures/{}/retry", fixture.id), Value::Null).await.0, StatusCode::CONFLICT);
    assert_eq!(state(&app).await, before);
}

#[tokio::test]
async fn capture_review_http_discard_is_explicit_and_empty_selection_keeps_the_draft() {
    for discard in [true, false] {
        let fixture = Fixture::new();
        let app = fixture.app();
        let review = state(&app).await["captures"][0]["review"].clone();
        let (method, body, expected) = if discard {
            (Method::DELETE, json!({"revision":review["revision"]}), StatusCode::NO_CONTENT)
        } else {
            (Method::POST, json!({"revision":review["revision"],"items":[]}), StatusCode::BAD_REQUEST)
        };
        assert_eq!(send(&app, method.clone(), &fixture.uri(), body.clone()).await.0, expected);
        assert_eq!(send(&app, method, &fixture.uri(), body).await.0, expected);
        let result = state(&app).await;
        assert_eq!(result["todos"], json!([]));
        assert_eq!(result["pending"], json!([]));
        if discard {
            assert_eq!(result["captures"][0]["status"], json!({"kind":"done","added":0,"held":0}));
            assert!(result["captures"][0]["review"].is_null());
        } else {
            assert_eq!(result["captures"][0]["status"], json!({"kind":"awaiting_review"}));
            assert_eq!(result["captures"][0]["review"], review);
            let mut unchecked = review;
            for item in unchecked["items"].as_array_mut().unwrap() { item["selected"] = json!(false); }
            assert_eq!(send(&app, Method::POST, &fixture.uri(), unchecked).await.0, StatusCode::BAD_REQUEST);
        }
    }
}

#[tokio::test]
async fn capture_due_time_registers_with_its_date_and_is_dropped_without_one() {
    let dir = std::env::temp_dir().join(format!("capture-due-time-{}", new_id()));
    let store = Store::open(&dir).unwrap();
    let capture = store.create_capture(new_id(), "fixture.png".into()).unwrap();
    let from_server: Vec<ExtractedTodo> = serde_json::from_value(json!([
        { "title": "시간 있는 회의", "due": "2026-12-15", "due_time": "14:00", "detail": null },
        { "title": "날짜 없는 시간", "due": null, "due_time": "09:30", "detail": null },
        { "title": "구버전 서버 응답", "due": "2026-12-16", "detail": null },
    ])).unwrap();
    store.stage_review(&capture.id, from_server).unwrap();
    drop(store);
    let app = crate::router(dir.clone()).unwrap();
    let review = state(&app).await["captures"][0]["review"].clone();
    assert_eq!(review["items"][0]["due_time"], "14:00", "the review dialog receives the extracted time");
    let (status, result) = send(&app, Method::POST, &format!("/api/captures/{}/review", capture.id), review).await;
    assert_eq!(status, StatusCode::OK, "{result}");
    let todos = state(&app).await["todos"].clone();
    let time_of = |title: &str| todos.as_array().unwrap().iter().find(|t| t["title"] == title).unwrap()["due_time"].clone();
    assert_eq!(time_of("시간 있는 회의"), "14:00");
    assert!(time_of("날짜 없는 시간").is_null(), "a time without a date is not kept");
    assert!(time_of("구버전 서버 응답").is_null(), "a server without due_time still registers");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn todo_api_round_trips_due_time_and_clears_it_with_the_date() {
    let dir = std::env::temp_dir().join(format!("todo-due-time-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("store.json"), json!({ "captures": [], "todos": [
        { "id": "old", "capture_id": "", "title": "시간 필드 이전 할일", "due": "2026-12-01", "detail": null, "done": false, "created_at": "2026-11-01T00:00:00Z" }
    ]}).to_string()).unwrap();
    let app = crate::router(dir.clone()).unwrap();
    assert!(state(&app).await["todos"][0]["due_time"].is_null(), "data saved before due_time loads");

    let (status, created) = send(&app, Method::POST, "/api/todos", json!({ "title": "보고서 제출", "due": "2026-12-15", "due_time": "14:00" })).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    assert_eq!(created["due_time"], "14:00");
    let uri = format!("/api/todos/{}", created["id"].as_str().unwrap());
    let todo = |s: Value| s["todos"].as_array().unwrap().iter().find(|t| t["id"] == created["id"]).unwrap().clone();
    let patch = |body: Value| { let (app, uri) = (app.clone(), uri.clone()); async move { assert!(send(&app, Method::PATCH, &uri, body).await.0.is_success()) } };

    patch(json!({ "due_time": "09:05:00" })).await;
    assert_eq!(todo(state(&app).await)["due_time"], "09:05");
    patch(json!({ "title": "보고서 제출 (수정)" })).await;
    assert_eq!(todo(state(&app).await)["due_time"], "09:05", "an absent due_time is left alone");
    patch(json!({ "due_time": null })).await;
    assert!(todo(state(&app).await)["due_time"].is_null(), "unchecking 시간 포함 saves without a time");
    patch(json!({ "due_time": "18:00" })).await;
    patch(json!({ "due": null })).await;
    let cleared = todo(state(&app).await);
    assert!(cleared["due"].is_null() && cleared["due_time"].is_null(), "clearing the date clears its time: {cleared}");
    patch(json!({ "due_time": "10:00" })).await;
    assert!(todo(state(&app).await)["due_time"].is_null(), "a time cannot be set on an undated todo");

    let (status, dateless) = send(&app, Method::POST, "/api/todos", json!({ "title": "날짜 없음", "due_time": "14:00" })).await;
    assert_eq!(status, StatusCode::CREATED, "{dateless}");
    assert!(dateless["due_time"].is_null());
    let _ = std::fs::remove_dir_all(&dir);
}
