//! The tower layer, [`IdleLayer`]; what it does is in the crate doc, in `lib.rs`.

use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll, ready};
use std::time::Duration;

use http::{HeaderValue, Request, Response, StatusCode, header};
use http_body::{Body, Frame, SizeHint};
use pin_project_lite::pin_project;
use tower::{Layer, Service};

use crate::guard::{BusyToken, IdleGuard};

/// A tower layer that reports requests to an [`IdleGuard`].
///
/// A connection that is upgraded, such as a WebSocket, counts only until its `101` response is
/// sent. Hold a token from [`IdleGuard::busy`] for as long as it is open.
///
/// Event-stream responses need a Tokio runtime with time enabled: the stream cap is a
/// `tokio::time` sleep, which panics without one.
#[derive(Debug, Clone)]
pub struct IdleLayer {
    guard: IdleGuard,
}

impl IdleLayer {
    /// A layer that reports to `guard`.
    pub fn new(guard: IdleGuard) -> Self {
        Self { guard }
    }
}

impl<S> Layer<S> for IdleLayer {
    type Service = IdleService<S>;

    fn layer(&self, inner: S) -> IdleService<S> {
        IdleService {
            inner,
            guard: self.guard.clone(),
        }
    }
}

/// The service [`IdleLayer`] wraps around an inner service.
#[derive(Debug, Clone)]
pub struct IdleService<S> {
    inner: S,
    guard: IdleGuard,
}

impl<S, ReqB, B> Service<Request<ReqB>> for IdleService<S>
where
    S: Service<Request<ReqB>, Response = Response<B>>,
    S::Future: Send + 'static,
    S::Error: Send + 'static,
    B: Body + Send + 'static,
{
    type Response = Response<IdleBody<B>>;
    type Error = S::Error;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, Self::Error>> + Send>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, req: Request<ReqB>) -> Self::Future {
        // Held from here, so a slow handler counts; dropped with the future if the client goes.
        let Some(token) = self.guard.try_admit("request") else {
            let mut res = Response::new(IdleBody::refused());
            *res.status_mut() = StatusCode::SERVICE_UNAVAILABLE;
            res.headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("5"));
            return Box::pin(std::future::ready(Ok(res)));
        };
        let guard = self.guard.clone();
        let fut = self.inner.call(req);
        Box::pin(async move {
            let res = fut.await?;
            let (parts, body) = res.into_parts();
            // Only an event stream is capped; its client reconnects. A cut download looks complete.
            let body = if is_event_stream(&parts.headers) {
                // Take the stream hold first, so the guard is never idle between the two.
                let hold = guard.busy("stream");
                drop(token);
                IdleBody::stream(body, hold, guard.policy().stream_cap)
            } else {
                IdleBody::plain(body, token)
            };
            guard.touch();
            Ok(Response::from_parts(parts, body))
        })
    }
}

fn is_event_stream(h: &http::HeaderMap) -> bool {
    h.get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            let essence = v.split(';').next().unwrap_or("").trim();
            essence.eq_ignore_ascii_case("text/event-stream")
        })
}

pin_project! {
    /// A response body that holds a busy token until it is finished or dropped. An event-stream
    /// body ends (as if the producer closed it; the client reconnects) when the stream cap passes.
    #[project = IdleBodyProj]
    // The generated projection type has no place for field docs.
    #[allow(missing_docs)]
    pub enum IdleBody<B> {
        /// A body that holds its token until it ends.
        Inner {
            #[pin]
            body: B,
            token: Option<BusyToken>,
            cap: Option<Pin<Box<tokio::time::Sleep>>>,
        },
        /// An empty body for a 503 answer.
        Refused,
    }
}

impl<B> IdleBody<B> {
    fn plain(body: B, token: BusyToken) -> Self {
        Self::Inner {
            body,
            token: Some(token),
            cap: None,
        }
    }

    fn stream(body: B, token: BusyToken, cap: Duration) -> Self {
        Self::Inner {
            body,
            token: Some(token),
            cap: Some(Box::pin(tokio::time::sleep(cap))),
        }
    }

    fn refused() -> Self {
        Self::Refused
    }
}

impl<B: Body> Body for IdleBody<B> {
    type Data = B::Data;
    type Error = B::Error;

    fn poll_frame(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<B::Data>, B::Error>>> {
        match self.project() {
            IdleBodyProj::Refused => Poll::Ready(None),
            IdleBodyProj::Inner { body, token, cap } => {
                if token.is_none() {
                    return Poll::Ready(None);
                }
                if let Some(sleep) = cap.as_mut()
                    && sleep.as_mut().poll(cx).is_ready()
                {
                    *token = None;
                    return Poll::Ready(None);
                }
                let next = ready!(body.poll_frame(cx));
                if next.is_none() {
                    *token = None;
                }
                Poll::Ready(next)
            }
        }
    }

    fn is_end_stream(&self) -> bool {
        match self {
            Self::Refused => true,
            Self::Inner { body, token, .. } => token.is_none() || body.is_end_stream(),
        }
    }

    fn size_hint(&self) -> SizeHint {
        match self {
            Self::Refused => SizeHint::with_exact(0),
            Self::Inner { token: None, .. } => SizeHint::with_exact(0),
            Self::Inner {
                body, cap: Some(_), ..
            } => {
                // The cap may end the body at any point, so no size is promised to the client.
                let mut hint = SizeHint::new();
                if let Some(upper) = body.size_hint().upper() {
                    hint.set_upper(upper);
                }
                hint
            }
            Self::Inner { body, .. } => body.size_hint(),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn event_stream_detection_ignores_case_params_and_whitespace() {
        let ct = |v: &'static str| {
            let mut h = http::HeaderMap::new();
            h.insert(header::CONTENT_TYPE, http::HeaderValue::from_static(v));
            super::is_event_stream(&h)
        };
        assert!(ct("text/event-stream"));
        assert!(ct("Text/Event-Stream"));
        assert!(ct(" text/event-stream ; charset=utf-8"));
        assert!(!ct("text/event-streamx"));
        assert!(!ct("application/octet-stream"));
    }

    use super::*;
    use crate::clock::FakeClock;
    use crate::guard::Policy;
    use bytes::Bytes;
    use http_body_util::{BodyExt, Full};
    use std::convert::Infallible;
    use std::sync::Arc;
    use tokio::sync::mpsc;
    use tower::ServiceExt;

    fn guard(policy: Policy) -> (Arc<FakeClock>, IdleGuard) {
        let clock = Arc::new(FakeClock::new());
        (clock.clone(), IdleGuard::new(clock, policy))
    }

    struct Feed(mpsc::Receiver<Bytes>);

    impl Body for Feed {
        type Data = Bytes;
        type Error = Infallible;

        fn poll_frame(
            mut self: Pin<&mut Self>,
            cx: &mut Context<'_>,
        ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
            self.0.poll_recv(cx).map(|o| o.map(|b| Ok(Frame::data(b))))
        }
    }

    fn sse_service(
        rx: mpsc::Receiver<Bytes>,
        g: IdleGuard,
    ) -> impl Service<
        Request<()>,
        Response = Response<IdleBody<Feed>>,
        Error = Infallible,
        Future: Send + 'static,
    > {
        let rx = std::sync::Mutex::new(Some(rx));
        IdleLayer::new(g).layer(tower::service_fn(move |_req: Request<()>| {
            let rx = rx.lock().unwrap().take().unwrap();
            async move {
                let mut res = Response::new(Feed(rx));
                res.headers_mut().insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("text/event-stream"),
                );
                Ok::<_, Infallible>(res)
            }
        }))
    }

    #[tokio::test]
    async fn a_plain_response_holds_a_token_until_the_body_is_read() {
        let (_c, g) = guard(Policy::default());
        let svc = IdleLayer::new(g.clone()).layer(tower::service_fn(|_req: Request<()>| async {
            Ok::<_, Infallible>(Response::new(Full::new(Bytes::from_static(b"hi"))))
        }));
        let res = svc.oneshot(Request::new(())).await.unwrap();
        assert_eq!(g.status().reasons.get("request"), Some(&1));
        assert_eq!(res.body().size_hint().exact(), Some(2));
        let body = res.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"hi");
        assert!(!g.status().busy);
    }

    #[tokio::test]
    async fn an_sse_stream_holds_a_token_until_the_client_disconnects() {
        let (clock, g) = guard(Policy::default());
        let (tx, rx) = mpsc::channel(4);
        let res = sse_service(rx, g.clone())
            .oneshot(Request::new(()))
            .await
            .unwrap();
        assert_eq!(g.status().reasons.get("stream"), Some(&1));
        assert!(!g.status().reasons.contains_key("request"));
        clock.advance(Duration::from_secs(3 * 3600));
        assert!(!g.should_exit(), "an open stream keeps the process alive");
        let mut body = Box::pin(res.into_body());
        tx.send(Bytes::from_static(b"data: 1\n\n")).await.unwrap();
        assert!(body.frame().await.unwrap().unwrap().is_data());
        drop(body); // the client went away
        assert!(!g.status().busy);
        assert_eq!(g.idle_for(), Duration::ZERO);
    }

    #[tokio::test(start_paused = true)]
    async fn a_stream_older_than_the_cap_is_closed_and_its_token_released() {
        let policy = Policy {
            stream_cap: Duration::from_secs(60),
            ..Policy::default()
        };
        let (_c, g) = guard(policy);
        let (_tx, rx) = mpsc::channel(4);
        let res = sse_service(rx, g.clone())
            .oneshot(Request::new(()))
            .await
            .unwrap();
        let mut body = Box::pin(res.into_body());
        let first = tokio::spawn({
            let g = g.clone();
            async move {
                let next = body.frame().await;
                (next.is_none(), g.status().busy)
            }
        });
        tokio::time::sleep(Duration::from_secs(59)).await;
        assert!(g.status().busy);
        tokio::time::sleep(Duration::from_secs(2)).await;
        let (ended, busy) = first.await.unwrap();
        assert!(ended, "the body ended at the cap");
        assert!(!busy, "and released its token");
    }

    #[tokio::test(start_paused = true)]
    async fn a_chunked_download_is_not_cut_at_the_stream_cap() {
        let policy = Policy {
            stream_cap: Duration::from_secs(60),
            ..Policy::default()
        };
        let (_c, g) = guard(policy);
        let (tx, rx) = mpsc::channel(4);
        let rx = std::sync::Mutex::new(Some(rx));
        let svc = IdleLayer::new(g.clone()).layer(tower::service_fn(move |_req: Request<()>| {
            let rx = rx.lock().unwrap().take().unwrap();
            async move { Ok::<_, Infallible>(Response::new(Feed(rx))) }
        }));
        let res = svc.oneshot(Request::new(())).await.unwrap();
        let mut body = Box::pin(res.into_body());
        tokio::time::sleep(Duration::from_secs(3600)).await;
        assert_eq!(g.status().reasons.get("request"), Some(&1));
        tx.send(Bytes::from_static(b"chunk")).await.unwrap();
        let frame = body.frame().await.unwrap().unwrap();
        assert!(frame.is_data(), "still delivering after an hour");
        drop(tx);
        assert!(body.frame().await.is_none());
        assert!(!g.status().busy);
    }

    #[tokio::test]
    async fn requests_are_refused_once_shutdown_has_begun() {
        let policy = Policy {
            idle_after: Duration::ZERO,
            ..Policy::default()
        };
        let (_c, g) = guard(policy);
        let svc = IdleLayer::new(g.clone()).layer(tower::service_fn(|_req: Request<()>| async {
            Ok::<_, Infallible>(Response::new(Full::new(Bytes::from_static(b"ok"))))
        }));
        assert!(g.begin_shutdown());
        let res = svc.oneshot(Request::new(())).await.unwrap();
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(res.headers()[header::RETRY_AFTER], "5");
        assert_eq!(g.held(), 0);
    }

    #[tokio::test]
    async fn an_inner_error_releases_the_token() {
        let (_c, g) = guard(Policy::default());
        let svc = IdleLayer::new(g.clone()).layer(tower::service_fn(|_req: Request<()>| async {
            Err::<Response<Full<Bytes>>, &str>("boom")
        }));
        let result = svc.oneshot(Request::new(())).await;
        assert!(matches!(result, Err("boom")));
        assert_eq!(g.held(), 0);
    }

    #[tokio::test]
    async fn a_dropped_response_future_releases_the_token() {
        let (_c, g) = guard(Policy::default());
        let mut svc = IdleLayer::new(g.clone()).layer(tower::service_fn(|_req: Request<()>| {
            std::future::pending::<Result<Response<Full<Bytes>>, Infallible>>()
        }));
        let fut = svc.call(Request::new(()));
        assert_eq!(g.held(), 1, "a slow handler counts as busy");
        drop(fut); // the client went away
        assert_eq!(g.held(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_stream_promises_no_size_and_has_nothing_left_after_the_cap() {
        let policy = Policy {
            stream_cap: Duration::from_secs(60),
            ..Policy::default()
        };
        let (_c, g) = guard(policy);
        let svc = IdleLayer::new(g.clone()).layer(tower::service_fn(|_req: Request<()>| async {
            let mut res = Response::new(Full::new(Bytes::from_static(b"data: 1\n\n")));
            res.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/event-stream"),
            );
            Ok::<_, Infallible>(res)
        }));
        let mut body = svc.oneshot(Request::new(())).await.unwrap().into_body();
        let hint = body.size_hint();
        assert_eq!((hint.lower(), hint.upper()), (0, Some(9)));
        tokio::time::sleep(Duration::from_secs(61)).await;
        assert!(body.frame().await.is_none());
        assert!(body.is_end_stream());
        assert_eq!(body.size_hint().exact(), Some(0));
    }
}
