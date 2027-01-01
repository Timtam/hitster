mod hitster_core {
    use bitflags::bitflags;
    use deunicode::deunicode;
    use multi_key_map::MultiKeyMap;
    use schemars::JsonSchema;
    use serde::{Deserialize, Serialize};
    use sqlx::{FromRow, Row, sqlite::SqliteRow};
    use std::{
        cmp::PartialEq,
        collections::HashMap,
        convert::From,
        env,
        hash::{Hash, Hasher},
        path::{Path, PathBuf},
    };
    use time::OffsetDateTime;
    use unicode_normalization::UnicodeNormalization;
    use uuid::Uuid;

    fn normalize_text(s: &str) -> String {
        let normalized = s.nfd().collect::<String>();
        let deunicoded = deunicode(&normalized);
        deunicoded.to_lowercase()
    }

    /// The ID ends up in file names and in the address handed to the downloader,
    /// so anything that doesn't look like a YouTube ID must be rejected.
    pub fn is_valid_yt_id(yt_id: &str) -> bool {
        yt_id.len() == 11
            && yt_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    }

    #[derive(Clone, Eq, Debug, Serialize, Deserialize)]
    pub struct Hit {
        pub artist: String,
        pub title: String,
        pub belongs_to: String,
        pub year: u32,
        pub packs: Vec<Uuid>,
        pub playback_offset: u16,
        pub id: Uuid,
        pub yt_id: String,
        #[serde(with = "time::serde::rfc3339")]
        #[serde(default = "OffsetDateTime::now_utc")]
        pub last_modified: OffsetDateTime,
        #[serde(skip)]
        pub downloaded: bool,
    }

    #[derive(Clone, Eq, PartialEq, Debug, Serialize, Deserialize, JsonSchema)]
    #[serde(rename_all = "snake_case")]
    pub enum HitIssueType {
        Auto,
        Custom,
    }

    impl From<String> for HitIssueType {
        fn from(value: String) -> Self {
            match value.as_str() {
                "auto" => HitIssueType::Auto,
                "custom" => HitIssueType::Custom,
                _ => panic!("invalid hit issue type: {value}"),
            }
        }
    }

    #[derive(Clone, Eq, PartialEq, Debug, Serialize, Deserialize, JsonSchema)]
    pub struct HitIssue {
        pub id: Uuid,
        pub hit_id: Uuid,
        pub r#type: HitIssueType,
        pub message: String,
        #[serde(with = "time::serde::rfc3339")]
        #[schemars(with = "String")]
        pub created_at: OffsetDateTime,
        #[serde(with = "time::serde::rfc3339")]
        #[schemars(with = "String")]
        pub last_modified: OffsetDateTime,
    }

    impl Hit {
        pub fn download_dir() -> String {
            env::var("DOWNLOAD_DIRECTORY").unwrap_or("./hits".to_string())
        }

        /// Where the audio of the hit is stored. A hit with an invalid ID doesn't have a file,
        /// because its ID could lead anywhere if it became part of a path.
        pub fn file(&self) -> Option<PathBuf> {
            is_valid_yt_id(&self.yt_id).then(|| {
                Path::new(&Hit::download_dir()).join(format!(
                    "{}_{}.mp3",
                    self.yt_id.as_str(),
                    self.playback_offset
                ))
            })
        }

        pub fn exists(&self) -> bool {
            self.file().is_some_and(|file| file.is_file())
        }
    }

    impl PartialEq for Hit {
        fn eq(&self, h: &Self) -> bool {
            self.yt_id == h.yt_id
        }
    }

    impl Hash for Hit {
        fn hash<H: Hasher>(&self, state: &mut H) {
            self.yt_id.hash(state);
        }
    }

    #[derive(Clone, Eq, Debug, Serialize, Deserialize)]
    pub struct Pack {
        pub id: Uuid,
        pub name: String,
        #[serde(with = "time::serde::rfc3339")]
        #[serde(default = "OffsetDateTime::now_utc")]
        pub last_modified: OffsetDateTime,
    }

    impl PartialEq for Pack {
        fn eq(&self, p: &Self) -> bool {
            self.id == p.id
        }
    }

    impl Hash for Pack {
        fn hash<H: Hasher>(&self, state: &mut H) {
            self.id.hash(state);
        }
    }

    #[derive(Clone, Eq, PartialEq, Hash, Debug, PartialOrd, Ord)]
    pub enum HitId {
        Id(Uuid),
        YtId(String),
    }

    #[derive(Clone, Debug, Serialize, Deserialize)]
    #[serde(from = "HitsterFileFormat")]
    #[serde(into = "HitsterFileFormat")]
    pub struct HitsterData {
        hits: MultiKeyMap<HitId, Hit>,
        packs: HashMap<Uuid, Pack>,
    }

    impl HitsterData {
        pub fn new(hits: Vec<Hit>, packs: Vec<Pack>) -> Self {
            HitsterData {
                hits: hits
                    .into_iter()
                    .map(|h| (vec![HitId::Id(h.id), HitId::YtId(h.yt_id.clone())], h))
                    .collect::<MultiKeyMap<HitId, Hit>>(),
                packs: packs
                    .into_iter()
                    .map(|p| (p.id, p))
                    .collect::<HashMap<Uuid, Pack>>(),
            }
        }

        pub fn get_hits(&self) -> Vec<&Hit> {
            self.hits.values().collect::<Vec<_>>()
        }

        pub fn insert_pack(&mut self, pack: Pack) {
            self.packs.insert(pack.id, pack);
        }

        pub fn insert_hit(&mut self, hit: Hit) {
            self.hits
                .insert_many(vec![HitId::Id(hit.id), HitId::YtId(hit.yt_id.clone())], hit);
        }

        pub fn get_packs(&self) -> Vec<&Pack> {
            self.packs.values().collect::<Vec<_>>()
        }

        pub fn get_hits_for_packs(&self, packs: &[Uuid]) -> Vec<&Hit> {
            self.hits
                .values()
                .filter(|h| packs.iter().any(|p| h.packs.contains(p)))
                .collect::<Vec<_>>()
        }

        pub fn get_hit(&self, hit_id: &HitId) -> Option<&Hit> {
            self.hits.get(hit_id)
        }

        pub fn get_pack(&self, pack_id: Uuid) -> Option<&Pack> {
            self.packs.get(&pack_id)
        }

        pub fn remove_hit(&mut self, hit: &HitId) -> bool {
            if let Some(hit) = self.hits.get(hit) {
                self.hits
                    .remove_many([&HitId::Id(hit.id), &HitId::YtId(hit.yt_id.clone())]);
                true
            } else {
                false
            }
        }

        pub fn remove_pack(&mut self, pack: Uuid) -> bool {
            if let Some(pack) = self.packs.get(&pack) {
                let id = pack.id;
                self.packs.remove(&id);

                for hit in self.hits.values_mut() {
                    if let Some(pos) = hit.packs.iter().position(|p| p == &id) {
                        hit.packs.swap_remove(pos);
                    }
                }
                true
            } else {
                false
            }
        }

        pub fn search_hits(&self, query: &str) -> Vec<&Hit> {
            let query_norm = normalize_text(query);
            let words = query_norm.split_whitespace().collect::<Vec<_>>();

            if words.is_empty() {
                return self.hits.values().collect::<Vec<_>>();
            }

            // Each whitespace-separated word must appear as a contiguous
            // substring of the combined haystack, so partial and infix queries
            // are found (e.g. "westernhagen" -> "Marius Müller-Westernhagen",
            // "bangar" -> "Bangaranga") without the false positives a
            // subsequence match would produce for short queries. A hit qualifies
            // when a sufficient fraction of the words match (OR-ish behaviour),
            // so "westernhagen freiheit" still finds a hit matching only one.
            let tolerance = match words.len() {
                0 | 1 => 0.0,
                2 => 0.5,
                3 => 0.66,
                _ => 0.75,
            };

            self.hits
                .values()
                .filter(|hit| {
                    let haystack = format!(
                        "{} {} {}",
                        normalize_text(&hit.title),
                        normalize_text(&hit.artist),
                        normalize_text(&hit.belongs_to)
                    );

                    let matched =
                        words.iter().filter(|word| haystack.contains(**word)).count();

                    matched > 0 && matched as f32 / words.len() as f32 >= tolerance
                })
                .collect::<Vec<_>>()
        }
    }

    #[derive(Serialize, Deserialize)]
    pub struct HitsterFileFormat {
        hits: Vec<Hit>,
        packs: Vec<Pack>,
    }

    impl From<HitsterData> for HitsterFileFormat {
        fn from(data: HitsterData) -> Self {
            let mut hits = data
                .hits
                .into_values()
                .map(|mut h| {
                    h.packs.sort();
                    h
                })
                .collect::<Vec<_>>();

            hits.sort_by(|a, b| {
                natord::compare(
                    &format!("{} {} {} {}", &a.artist, &a.title, a.year, &a.belongs_to),
                    &format!("{} {} {} {}", &b.artist, &b.title, b.year, &b.belongs_to),
                )
            });

            let mut packs = data.packs.into_values().collect::<Vec<_>>();

            packs.sort_by(|a, b| natord::compare(&a.name, &b.name));

            HitsterFileFormat { hits, packs }
        }
    }

    impl From<HitsterFileFormat> for HitsterData {
        fn from(file: HitsterFileFormat) -> Self {
            HitsterData::new(file.hits, file.packs)
        }
    }

    bitflags! {
        #[derive(Clone, Debug, Eq, Hash, PartialEq)]
        pub struct Permissions: u32 {
            const WRITE_HITS = 0b01;
            const WRITE_PACKS = 0b10;
            const READ_ISSUES = 0b100;
            const WRITE_ISSUES = 0b1000;
            const DELETE_ISSUES = 0b10000;
        }
    }

    impl Default for Permissions {
        fn default() -> Self {
            Permissions::WRITE_ISSUES
        }
    }

    #[derive(Deserialize, Serialize, Clone, Eq, PartialEq, Debug, Hash)]
    pub struct Token {
        pub token: String,
        #[serde(with = "time::serde::rfc3339")]
        pub expiration_time: OffsetDateTime,
        #[serde(with = "time::serde::rfc3339")]
        pub refresh_time: OffsetDateTime,
        /// All tokens of one login on one device share a session.
        /// Tokens created before sessions were introduced don't have one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pub session: Option<Uuid>,
    }

    impl Default for Token {
        fn default() -> Self {
            Self {
                token: "".into(),
                expiration_time: OffsetDateTime::now_utc(),
                refresh_time: OffsetDateTime::now_utc(),
                session: None,
            }
        }
    }

    #[derive(Clone, Eq, PartialEq, Debug, Hash)]
    pub struct User {
        pub id: Uuid,
        pub name: String,
        pub password: String,
        pub tokens: Vec<Token>,
        pub r#virtual: bool,
        pub permissions: Permissions,
    }

    impl FromRow<'_, SqliteRow> for User {
        fn from_row(row: &SqliteRow) -> sqlx::Result<Self> {
            Ok(Self {
                id: row.try_get::<Uuid, &str>("id")?,
                name: row.try_get("name")?,
                password: row.try_get("password")?,
                r#virtual: false,
                tokens: serde_json::from_str::<Vec<Token>>(
                    &row.try_get::<String, &str>("tokens")
                        .unwrap_or(String::from("[]")),
                )
                .unwrap(),
                permissions: Permissions::from_bits(row.try_get::<u32, &str>("permissions")?)
                    .unwrap(),
            })
        }
    }

    impl FromRow<'_, SqliteRow> for HitIssue {
        fn from_row(row: &SqliteRow) -> sqlx::Result<Self> {
            let issue_type = HitIssueType::from(row.try_get::<String, &str>("type")?);

            Ok(Self {
                id: row.try_get::<Uuid, &str>("id")?,
                hit_id: row.try_get::<Uuid, &str>("hit_id")?,
                r#type: issue_type,
                message: row.try_get("message")?,
                created_at: row.try_get::<OffsetDateTime, &str>("created_at")?,
                last_modified: row.try_get::<OffsetDateTime, &str>("last_modified")?,
            })
        }
    }
}

pub use hitster_core::{
    Hit, HitId, HitIssue, HitIssueType, HitsterData, HitsterFileFormat, Pack, Permissions, Token,
    User, is_valid_yt_id,
};

#[cfg(test)]
mod tests {
    use super::{Hit, is_valid_yt_id};
    use time::OffsetDateTime;
    use uuid::Uuid;

    #[test]
    fn only_hits_with_a_valid_id_have_a_file() {
        let mut hit = Hit {
            artist: "".into(),
            title: "".into(),
            belongs_to: "".into(),
            year: 2000,
            packs: vec![],
            playback_offset: 7,
            id: Uuid::nil(),
            yt_id: "dQw4w9WgXcQ".into(),
            last_modified: OffsetDateTime::UNIX_EPOCH,
            downloaded: false,
        };

        assert!(
            hit.file()
                .is_some_and(|file| file.ends_with("dQw4w9WgXcQ_7.mp3"))
        );

        hit.yt_id = "../../../ab".into();

        assert_eq!(hit.file(), None);
        assert!(!hit.exists());
    }

    #[test]
    fn accepts_youtube_ids() {
        for id in ["dQw4w9WgXcQ", "-ySWIyJj3I0", "_f1IrtS83EA", "00000000000"] {
            assert!(is_valid_yt_id(id), "{id:?}");
        }
    }

    #[test]
    fn rejects_everything_else() {
        for id in [
            "",
            "short",
            // one too long
            "dQw4w9WgXcQ2",
            // paths
            "/etc/passwd",
            "../../../ab",
            "..\\..\\..\\a",
            "C:\\a\\b\\c\\",
            // the same characters at the only length where the characters decide
            "a\\b\\c\\d\\efg",
            "C:abcdefghi",
            "abcde/fghij",
            "abcdefgh.ij",
            // more than an ID
            "dQw4w9Wg&t=",
            "dQw4w9Wg?x=",
            "dQw4w9WgXc ",
            "dQw4w9WgXc\n",
            "dQw4w9WgXc\0",
            "dQw4w9WgXc.",
            // 11 bytes, but not 11 characters
            "\u{e4}\u{e4}\u{e4}\u{e4}\u{e4}a",
            // 11 characters, but not 11 bytes
            "\u{e4}\u{e4}\u{e4}\u{e4}\u{e4}\u{e4}\u{e4}\u{e4}\u{e4}\u{e4}\u{e4}",
            // looks like a digit or a letter, but isn't ASCII
            "dQw4w9WgXc\u{663}",
            "dQw4w9WgX\u{441}",
        ] {
            assert!(!is_valid_yt_id(id), "{id:?}");
        }
    }
}
