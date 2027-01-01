//! Audio files with support for HTTP range requests.
//!
//! Safari only plays audio from servers which answer range requests: it asks for the first two
//! bytes of a file and expects a partial response. Based on the implementation of
//! https://github.com/l4rm4nd/hitster

use rocket::{
    Request, Response,
    fs::NamedFile,
    http::{ContentType, Status},
    request::{FromRequest, Outcome},
    response::{self, Responder},
    tokio::{
        fs::File,
        io::{AsyncReadExt, AsyncSeekExt},
    },
};
use rocket_okapi::{
    OpenApiError,
    r#gen::OpenApiGenerator,
    okapi::openapi3::Responses,
    request::{OpenApiFromRequest, RequestHeaderInput},
    response::OpenApiResponderInner,
};
use std::{
    io::{Cursor, SeekFrom},
    path::Path,
};

/// the maximum amount of bytes sent for a single range request. Clients will request the remaining bytes on their own.
const MAX_RANGE_LENGTH: u64 = 1024 * 1024;

/// the range of bytes a client requested, if any. Only single ranges are supported, everything else will be ignored.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ByteRange {
    Full,
    From(u64, Option<u64>),
    Last(u64),
}

impl ByteRange {
    fn parse(header: Option<&str>) -> Self {
        let Some((start, end)) = header
            .and_then(|h| h.trim().strip_prefix("bytes="))
            .and_then(|h| h.split_once('-'))
        else {
            return Self::Full;
        };

        match (start.parse::<u64>(), end.parse::<u64>()) {
            (Ok(start), Ok(end)) if start <= end => Self::From(start, Some(end)),
            (Ok(start), Err(_)) if end.is_empty() => Self::From(start, None),
            (Err(_), Ok(last)) if start.is_empty() => Self::Last(last),
            _ => Self::Full,
        }
    }

    /// Get the first and last byte to send, or nothing if the range is outside of the file.
    /// A range never covers more than MAX_RANGE_LENGTH bytes. That also applies to the last n
    /// bytes of a file: if n is larger, the response starts where requested, but ends early.
    fn resolve(&self, size: u64) -> Option<(u64, u64)> {
        let (start, end) = match *self {
            Self::Full => (0, u64::MAX),
            Self::From(start, end) => (start, end.unwrap_or(u64::MAX)),
            Self::Last(0) => return None,
            Self::Last(last) => (size.saturating_sub(last), u64::MAX),
        };

        (start < size).then(|| {
            (
                start,
                end.min(size - 1)
                    .min(start.saturating_add(MAX_RANGE_LENGTH - 1)),
            )
        })
    }
}

#[rocket::async_trait]
impl<'r> FromRequest<'r> for ByteRange {
    type Error = std::convert::Infallible;

    async fn from_request(req: &'r Request<'_>) -> Outcome<Self, Self::Error> {
        Outcome::Success(Self::parse(req.headers().get_one("Range")))
    }
}

impl OpenApiFromRequest<'_> for ByteRange {
    fn from_request_input(
        _gen: &mut OpenApiGenerator,
        _name: String,
        _required: bool,
    ) -> rocket_okapi::Result<RequestHeaderInput> {
        Ok(RequestHeaderInput::None)
    }
}

/// an MP3 file which is either sent entirely or in parts, depending on the range that was requested
pub enum AudioFile {
    Full(NamedFile),
    Partial {
        data: Vec<u8>,
        start: u64,
        size: u64,
    },
    OutOfRange(u64),
}

impl AudioFile {
    pub async fn open(path: &Path, range: ByteRange) -> std::io::Result<Self> {
        if range == ByteRange::Full {
            return NamedFile::open(path).await.map(Self::Full);
        }

        let mut file = File::open(path).await?;
        let size = file.metadata().await?.len();
        let Some((start, end)) = range.resolve(size) else {
            return Ok(Self::OutOfRange(size));
        };
        let mut data = vec![0; (end - start + 1) as usize];

        file.seek(SeekFrom::Start(start)).await?;
        file.read_exact(&mut data).await?;

        Ok(Self::Partial { data, start, size })
    }
}

impl<'r> Responder<'r, 'static> for AudioFile {
    fn respond_to(self, req: &'r Request<'_>) -> response::Result<'static> {
        match self {
            Self::Full(file) => Response::build_from(file.respond_to(req)?)
                .raw_header("Accept-Ranges", "bytes")
                .ok(),
            Self::Partial { data, start, size } => Response::build()
                .status(Status::PartialContent)
                .header(ContentType::new("audio", "mpeg"))
                .raw_header("Accept-Ranges", "bytes")
                .raw_header(
                    "Content-Range",
                    format!(
                        "bytes {start}-{end}/{size}",
                        end = start + data.len() as u64 - 1
                    ),
                )
                .sized_body(data.len(), Cursor::new(data))
                .ok(),
            Self::OutOfRange(size) => Response::build()
                .status(Status::RangeNotSatisfiable)
                .raw_header("Content-Range", format!("bytes */{size}"))
                .ok(),
        }
    }
}

impl OpenApiResponderInner for AudioFile {
    fn responses(generator: &mut OpenApiGenerator) -> Result<Responses, OpenApiError> {
        NamedFile::responses(generator)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranges() {
        let resolve = |h: &str| ByteRange::parse(Some(h)).resolve(1000);

        assert_eq!(ByteRange::parse(None), ByteRange::Full);
        assert_eq!(ByteRange::parse(Some("bytes=5-1")), ByteRange::Full);
        assert_eq!(ByteRange::parse(Some("bytes=0-1,4-5")), ByteRange::Full);
        assert_eq!(resolve("bytes=0-1"), Some((0, 1)));
        assert_eq!(resolve("bytes=0-"), Some((0, 999)));
        assert_eq!(resolve("bytes=990-2000"), Some((990, 999)));
        assert_eq!(resolve("bytes=-10"), Some((990, 999)));
        assert_eq!(resolve("bytes=-0"), None);
        assert_eq!(resolve("bytes=1000-"), None);
        assert_eq!(
            ByteRange::parse(Some("bytes=0-")).resolve(u64::MAX),
            Some((0, MAX_RANGE_LENGTH - 1))
        );
        // the last n bytes are cut at the limit, starting where requested
        assert_eq!(
            ByteRange::parse(Some("bytes=-3000000")).resolve(4_000_000),
            Some((1_000_000, 1_000_000 + MAX_RANGE_LENGTH - 1))
        );
    }
}
