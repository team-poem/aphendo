use crate::{internal, App, ApiResult};
use crate::store::{ReviewError, ReviewRequest};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::{Json, Router};
use serde::Deserialize;

pub(crate) fn routes() -> Router<App> {
    Router::new().route("/api/captures/{id}/review", axum::routing::post(approve).patch(save).delete(discard))
}

fn checked<T>(result: std::io::Result<Result<T, ReviewError>>) -> Result<T, (StatusCode, String)> {
    result.map_err(internal)?.map_err(|error| match error {
        ReviewError::NotFound => (StatusCode::NOT_FOUND, "없는 캡처입니다.".into()),
        ReviewError::Conflict => (StatusCode::CONFLICT, "추출 내용이 변경됐거나 이미 처리됐습니다. 목록을 새로고침해주세요.".into()),
        ReviewError::Invalid(message) => (StatusCode::BAD_REQUEST, message),
    })
}

async fn save(State(app): State<App>, Path(id): Path<String>, Json(request): Json<ReviewRequest>) -> ApiResult {
    Ok(Json(checked(app.store.save_review(&id, request))?).into_response())
}

async fn approve(State(app): State<App>, Path(id): Path<String>, Json(request): Json<ReviewRequest>) -> ApiResult {
    Ok(Json(checked(app.store.approve_review(&id, request))?).into_response())
}

#[derive(Deserialize)]
struct Revision { revision: String }

async fn discard(State(app): State<App>, Path(id): Path<String>, Json(request): Json<Revision>) -> ApiResult {
    checked(app.store.discard_review(&id, &request.revision))?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
