//! Embedded frontend asset server (`rust-embed`) with pre-compressed `.br`/`.gz`
//! negotiation and SPA route whitelisting to return 0-byte `404` for scanner probes.

use axum::body::Body;
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rust_embed::Embed;

/// Embedded production frontend bundle built from `frontend/dist`.
#[derive(Debug, Embed)]
#[folder = "../../frontend/dist"]
struct FrontendAssets;

/// Known client-side SPA route prefixes that should fall back to `index.html`.
const SPA_ROUTE_PREFIXES: &[&str] = &[
    "",
    "sign-in",
    "terms",
    "privacy",
    "nodes",
    "node-groups",
    "rules",
    "users",
    "data-board",
    "audit-logs",
    "settings",
    "portal",
    "billing",
];

/// Resolves a request path (without leading `/`) to a canonical embedded asset path,
/// supporting clean public icon URL aliases without duplicating embedded bytes.
fn resolve_embedded_asset_path(raw_path: &str) -> Option<&str> {
    let canonical = match raw_path {
        "icon.png" | "brand/icon.png" => "icon-512.png",
        "icon.svg" | "brand/icon.svg" => "favicon.svg",
        "brand/logo.png" => "logo.png",
        "brand/logo.svg" => "logo.svg",
        _ => raw_path,
    };
    (!canonical.is_empty() && FrontendAssets::get(canonical).is_some()).then_some(canonical)
}

/// Returns `true` if `canonical_path` is a publicly cacheable brand icon or manifest asset.
fn is_public_brand_asset(canonical_path: &str) -> bool {
    matches!(
        canonical_path,
        "favicon.ico"
            | "favicon.svg"
            | "favicon-16x16.png"
            | "favicon-32x32.png"
            | "apple-touch-icon.png"
            | "icon-192.png"
            | "icon-512.png"
            | "logo.png"
            | "logo.svg"
            | "site.webmanifest"
    )
}

/// Returns `true` if `path` (without leading `/`) is a legitimate SPA route.
#[must_use]
pub fn is_allowed_spa_route(path: &str) -> bool {
    let trimmed = path.trim_matches('/');
    if trimmed == "admin/billing" || trimmed.starts_with("admin/billing/") {
        return true;
    }
    let first_segment = trimmed.split('/').next().unwrap_or("");
    SPA_ROUTE_PREFIXES.contains(&first_segment)
}

/// Serves embedded static assets or whitelisted SPA `index.html`, returning an empty
/// `404 Not Found` for unknown paths (e.g. `.env`, `wp-login.php`, scanner probes).
pub async fn serve_embedded_asset(uri: Uri, headers: HeaderMap) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    let accept_encoding = headers
        .get(header::ACCEPT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let if_none_match = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok());

    if let Some(canonical_path) = resolve_embedded_asset_path(raw_path) {
        return serve_file_with_encoding(
            canonical_path,
            accept_encoding,
            if_none_match,
            canonical_path.starts_with("assets/"),
        );
    }

    // Do not serve SPA fallback for API paths, hidden files, or file-like scanner probes.
    if raw_path.starts_with("api/") || raw_path.starts_with("sub/") || raw_path.contains('.') {
        return StatusCode::NOT_FOUND.into_response();
    }

    if is_allowed_spa_route(raw_path) {
        return serve_file_with_encoding("index.html", accept_encoding, if_none_match, false);
    }

    StatusCode::NOT_FOUND.into_response()
}

/// Resolves the MIME content-type for an embedded static asset path.
fn resolve_mime_type(path: &str) -> String {
    if path.ends_with(".webmanifest") {
        return "application/manifest+json".to_owned();
    }
    mime_guess::from_path(path)
        .first_or_octet_stream()
        .essence_str()
        .to_owned()
}

/// Checks whether an `If-None-Match` header value matches the strong `etag`.
fn etag_matches(if_none_match: &str, etag: &str) -> bool {
    let trimmed = if_none_match.trim();
    if trimmed == "*" {
        return true;
    }
    trimmed.split(',').any(|candidate| {
        let token = candidate.trim();
        token == etag || token.strip_prefix("W/") == Some(etag)
    })
}

/// Serves a specific embedded file, preferring `.br` then `.gz` when accepted by the client.
fn serve_file_with_encoding(
    path: &str,
    accept_encoding: &str,
    if_none_match: Option<&str>,
    immutable: bool,
) -> Response {
    let mime = resolve_mime_type(path);
    let public_brand = is_public_brand_asset(path);

    let (asset, encoding_header) = if accept_encoding.contains("br")
        && let Some(br_asset) = FrontendAssets::get(&format!("{path}.br"))
    {
        (Some(br_asset), Some("br"))
    } else if accept_encoding.contains("gzip")
        && let Some(gz_asset) = FrontendAssets::get(&format!("{path}.gz"))
    {
        (Some(gz_asset), Some("gzip"))
    } else {
        (FrontendAssets::get(path), None)
    };

    let Some(file) = asset else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let cache_control = if immutable {
        "public, max-age=31536000, immutable"
    } else if public_brand {
        "public, max-age=86400"
    } else {
        "no-cache"
    };

    let etag = if public_brand {
        let digest = file.metadata.sha256_hash();
        let short_hex = hex::encode(&digest[..8]);
        let enc_suffix = encoding_header.map_or("", |enc| match enc {
            "br" => "-br",
            "gzip" => "-gz",
            _ => "",
        });
        Some(format!("\"{short_hex}{enc_suffix}\""))
    } else {
        None
    };

    if let (Some(header_val), Some(tag)) = (if_none_match, etag.as_deref())
        && etag_matches(header_val, tag)
    {
        let mut not_modified = Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::CACHE_CONTROL, cache_control)
            .header(header::ETAG, tag)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
        if encoding_header.is_some() {
            not_modified = not_modified.header(header::VARY, "Accept-Encoding");
        }
        return not_modified.body(Body::empty()).unwrap_or_else(|_| {
            Response::builder()
                .status(StatusCode::INTERNAL_SERVER_ERROR)
                .body(Body::empty())
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        });
    }

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache_control);

    if public_brand {
        builder = builder.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    }

    if let Some(tag) = etag {
        builder = builder.header(header::ETAG, tag);
    }

    if let Some(enc) = encoding_header {
        builder = builder
            .header(header::CONTENT_ENCODING, enc)
            .header(header::VARY, "Accept-Encoding");
    }

    let body = Body::from(file.data.into_owned());
    builder.body(body).unwrap_or_else(|_| {
        Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spa_whitelist_rejects_scanner_probes() {
        assert!(is_allowed_spa_route(""));
        assert!(is_allowed_spa_route("/nodes/123"));
        assert!(is_allowed_spa_route("rules"));
        assert!(is_allowed_spa_route("data-board"));
        assert!(is_allowed_spa_route("billing"));
        assert!(is_allowed_spa_route("billing/statement-id/pay"));
        assert!(is_allowed_spa_route("admin/billing"));
        assert!(!is_allowed_spa_route("admin/secret"));
        assert!(!is_allowed_spa_route("analytics"));
        assert!(is_allowed_spa_route("sign-in"));
        assert!(is_allowed_spa_route("terms"));
        assert!(is_allowed_spa_route("privacy"));
        assert!(!is_allowed_spa_route("wp-login.php"));
        assert!(!is_allowed_spa_route(".env"));
        assert!(!is_allowed_spa_route("admin/secret"));
    }

    #[tokio::test]
    async fn embedded_brand_icons_are_served_with_expected_content_types() {
        let cases = [
            ("/icon.png", "image/png"),
            ("/icon.svg", "image/svg+xml"),
            ("/logo.png", "image/png"),
            ("/logo.svg", "image/svg+xml"),
            ("/brand/icon.png", "image/png"),
            ("/brand/icon.svg", "image/svg+xml"),
            ("/brand/logo.png", "image/png"),
            ("/brand/logo.svg", "image/svg+xml"),
            ("/favicon.svg", "image/svg+xml"),
            ("/favicon.ico", "image/x-icon"),
            ("/favicon-16x16.png", "image/png"),
            ("/favicon-32x32.png", "image/png"),
            ("/apple-touch-icon.png", "image/png"),
            ("/icon-192.png", "image/png"),
            ("/icon-512.png", "image/png"),
            ("/site.webmanifest", "application/manifest+json"),
        ];

        for (uri_path, expected_mime) in cases {
            let parsed = uri_path.parse::<Uri>();
            assert!(parsed.is_ok(), "invalid test URI {uri_path}");
            if let Ok(uri) = parsed {
                let resp = serve_embedded_asset(uri.clone(), HeaderMap::new()).await;
                assert_eq!(resp.status(), StatusCode::OK, "missing asset {uri_path}");
                let ct = resp
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok());
                assert_eq!(ct, Some(expected_mime), "unexpected MIME for {uri_path}");
                let cors = resp
                    .headers()
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .and_then(|v| v.to_str().ok());
                assert_eq!(cors, Some("*"), "missing CORS header for {uri_path}");
                let etag = resp
                    .headers()
                    .get(header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_owned);
                assert!(etag.is_some(), "missing ETag for {uri_path}");
                if let Some(tag) = etag
                    && let Ok(hv) = axum::http::HeaderValue::from_str(&tag)
                {
                    let mut req_headers = HeaderMap::new();
                    req_headers.insert(header::IF_NONE_MATCH, hv);
                    let cached_resp = serve_embedded_asset(uri, req_headers).await;
                    assert_eq!(
                        cached_resp.status(),
                        StatusCode::NOT_MODIFIED,
                        "expected 304 for {uri_path}"
                    );
                }
            }
        }
    }
}
