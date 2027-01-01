use crate::{
    games::{Game, GameMode, GameSettingsPayload, GameState, HitSelection, Player, PlayerState, Slot},
    responses::{
        ClaimHitError, ConfirmSlotError, GuessSlotError, HitError, HitStatsResponse, JoinGameError,
        LeaveGameError, SkipHitError, StartGameError, StopGameError, UpdateGameError,
    },
    services::{HitService, ServiceHandle, StatsService, UserService},
};
use hitster_core::{Hit, User};
use itertools::sorted;
use rand::{
    RngExt,
    distr::{Alphanumeric, SampleString},
    prelude::SliceRandom,
    rng,
};
use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::Arc,
};
use uuid::Uuid;

pub struct GameServiceData {
    games: HashMap<String, Game>,
}

fn hit_success_rate(stats: Option<&HitStatsResponse>) -> f64 {
    match stats {
        Some(s) if s.reveals > 0 => s.correct_guesses as f64 / s.reveals as f64,
        _ => 0.5,
    }
}

fn order_hits_for_selection(
    mut hits: Vec<Hit>,
    selection: HitSelection,
    hit_stats: &HashMap<Uuid, HitStatsResponse>,
    rng: &mut impl rand::Rng,
) -> VecDeque<Hit> {
    use std::cmp::Ordering;
    // shuffle first so ties within the same score get random ordering
    hits.shuffle(rng);
    match selection {
        HitSelection::Random => {}
        HitSelection::Rare => {
            hits.sort_by_key(|h| hit_stats.get(&h.id).map(|s| s.reveals).unwrap_or(0));
        }
        HitSelection::Hard => {
            hits.sort_by(|a, b| {
                let ra = hit_success_rate(hit_stats.get(&a.id));
                let rb = hit_success_rate(hit_stats.get(&b.id));
                ra.partial_cmp(&rb).unwrap_or(Ordering::Equal)
            });
        }
        HitSelection::Easy => {
            hits.sort_by(|a, b| {
                let ra = hit_success_rate(hit_stats.get(&a.id));
                let rb = hit_success_rate(hit_stats.get(&b.id));
                rb.partial_cmp(&ra).unwrap_or(Ordering::Equal)
            });
        }
    }
    hits.into_iter().collect()
}

pub struct GameService {
    data: Mutex<GameServiceData>,
    hit_service: ServiceHandle<HitService>,
    user_service: ServiceHandle<UserService>,
    stats: Arc<StatsService>,
}

pub struct GuessOutcome {
    pub game: Game,
    pub state_changed: bool,
    pub hit: Option<Hit>,
    pub last_scored: Option<Player>,
    pub winner: Option<Player>,
}

impl GameService {
    fn enqueue_availability_check(&self, hit: Option<Hit>) {
        if let Some(hit) = hit {
            self.hit_service.lock().queue_availability_check(hit);
        }
    }

    /// Bring the hit that is now on top of the stack into play. If the stack ran empty, it
    /// gets refilled with the already played hits that no player owns.
    fn reveal_next_hit(&self, game: &mut Game) {
        if game.hits_remaining.is_empty() {
            let mut rng = rng();
            game.hits_remaining = game
                .remembered_hits
                .iter()
                .filter(|h| !game.players.iter().any(|p| p.hits.contains(h)))
                .cloned()
                .collect::<VecDeque<_>>();
            game.hits_remaining.make_contiguous().shuffle(&mut rng);
            game.remembered_hits = game
                .players
                .iter()
                .flat_map(|p| &p.hits)
                .cloned()
                .collect::<Vec<_>>();
        }

        self.enqueue_availability_check(game.hits_remaining.front().cloned());
        if let Some(hit) = game.hits_remaining.front() {
            self.stats.record_hit_reveal(hit.id);
        }
    }

    pub fn new(
        hit_service: ServiceHandle<HitService>,
        user_service: ServiceHandle<UserService>,
        stats: Arc<StatsService>,
    ) -> Self {
        Self {
            hit_service,
            user_service,
            stats,
            data: Mutex::new(GameServiceData {
                games: HashMap::new(),
            }),
        }
    }

    /// Stats are stored in memory unless the player is User-backed AND that User is non-virtual.
    /// Bots have no User; anonymous users have a virtual User; both go to memory.
    fn stats_is_virtual(&self, player: &Player) -> bool {
        if player.r#virtual {
            rocket::debug!(
                "stats_is_virtual: player.id={} player.virtual=true -> memory",
                player.id
            );
            return true;
        }
        let lookup = self.user_service.lock().get_by_id(player.id);
        match lookup {
            Some(u) => {
                rocket::debug!(
                    "stats_is_virtual: player.id={} player.virtual=false user_found user.virtual={} -> {}",
                    player.id,
                    u.r#virtual,
                    if u.r#virtual { "memory" } else { "db" }
                );
                u.r#virtual
            }
            None => {
                rocket::debug!(
                    "stats_is_virtual: player.id={} player.virtual=false user_NOT_found -> memory",
                    player.id
                );
                true
            }
        }
    }

    pub fn add(&self, creator: &User, mode: GameMode) -> Game {
        let mut data = self.data.lock();
        let mut player: Player = creator.into();

        player.creator = true;

        let mut rng = rng();

        let id: String = loop {
            let id: String = Alphanumeric.sample_string(&mut rng, 8);

            if !data.games.contains_key(&id) {
                break id;
            }
        };

        let hs = self.hit_service.lock();

        let game = Game {
            id: id.clone(),
            players: vec![player],
            state: GameState::Open,
            hits_remaining: hs.copy_hits().into_iter().collect::<VecDeque<_>>(),
            hit_duration: 20,
            start_tokens: 2,
            goal: 10,
            hit: None,
            packs: hs.get_packs().into_iter().map(|p| p.id).collect::<Vec<_>>(),
            mode,
            remembered_hits: vec![],
            last_scored: None,
            hit_selection: HitSelection::default(),
        };

        drop(hs);

        data.games.insert(id.clone(), game.clone());

        game
    }

    pub fn get_all(&self, user: Option<&User>) -> Vec<Game> {
        self.data
            .lock()
            .games
            .clone()
            .into_values()
            .filter(|g| {
                g.mode == GameMode::Public
                    || (user.is_some()
                        && (g.mode == GameMode::Private
                            && g.players.iter().any(|p| p.id == user.as_ref().unwrap().id)
                            || (g.mode == GameMode::Local
                                && g.players
                                    .iter()
                                    .any(|p| p.id == user.as_ref().unwrap().id && p.creator))))
            })
            .collect::<_>()
    }

    pub fn get(&self, id: &str, user: Option<&User>) -> Option<Game> {
        self.data
            .lock()
            .games
            .get(id)
            .cloned()
            .filter(|g| {
                g.mode != GameMode::Local
                    || (user.is_some()
                        && g.players
                            .iter()
                            .any(|p| p.id == user.as_ref().unwrap().id && p.creator))
            })
    }

    pub fn join(
        &self,
        game_id: &str,
        user: &User,
        player: Option<&str>,
    ) -> Result<Player, JoinGameError> {
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            if game.state != GameState::Open {
                Err(JoinGameError {
                    message: "the game is already running".into(),
                    http_status_code: 403,
                })
            } else if player.is_none() && game.players.iter().any(|p| p.id == user.id) {
                Err(JoinGameError {
                    message: "user is already part of this game".into(),
                    http_status_code: 409,
                })
            } else if player.is_some() && game.mode != GameMode::Local {
                Err(JoinGameError {
                    message: "virtual players can only be added to local games".into(),
                    http_status_code: 409,
                })
            } else if player.is_some()
                && game.mode == GameMode::Local
                && !game
                    .players
                    .iter()
                    .find(|p| p.id == user.id)
                    .map(|p| p.creator)
                    .unwrap_or(false)
            {
                Err(JoinGameError {
                    message: "only the creator can add virtual players to a game".into(),
                    http_status_code: 409,
                })
            } else {
                let plr: Player;

                if let Some(player) = player {
                    plr = Player {
                        id: Uuid::new_v4(),
                        name: player.into(),
                        ..Default::default()
                    };
                } else {
                    plr = user.into();
                }

                game.players.push(plr.clone());

                Ok(plr)
            }
        } else {
            Err(JoinGameError {
                message: "game not found".into(),
                http_status_code: 404,
            })
        }
    }

    pub fn leave(
        &self,
        game_id: &str,
        user: &User,
        player_id: Option<Uuid>,
    ) -> Result<Player, LeaveGameError> {
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            if !game.players.iter().any(|p| p.id == user.id) {
                Err(LeaveGameError {
                    message: "user is not part of this game".into(),
                    http_status_code: 409,
                })
            } else if player_id.is_some()
                && !game
                    .players
                    .iter()
                    .find(|p| p.id == user.id)
                    .map(|p| p.creator)
                    .unwrap_or(false)
            {
                Err(LeaveGameError {
                    message: "only the creator can kick other players from a game".into(),
                    http_status_code: 409,
                })
            } else if player_id.is_some()
                && !game
                    .players
                    .iter()
                    .any(|p| p.id == *player_id.as_ref().unwrap())
            {
                Err(LeaveGameError {
                    message: "a player with this id isn't part of this game".into(),
                    http_status_code: 409,
                })
            } else {
                let id = player_id.unwrap_or(user.id);
                let pos = game.players.iter().position(|p| p.id == id).unwrap();
                let creator = game.players.get(pos).unwrap().creator;
                let turn_player = game.players.get(pos).unwrap().turn_player;

                let idx = (pos + 1) % game.players.len();

                if creator {
                    game.players.get_mut(idx).unwrap().creator = true;
                }

                if turn_player {
                    game.players.get_mut(idx).unwrap().turn_player = true;
                }

                if game.state != GameState::Open {
                    for i in 0..game.players.len() {
                        game.players.get_mut(i).unwrap().guess = None;
                        if game.players.get(i).unwrap().turn_player {
                            game.players.get_mut(i).unwrap().state = PlayerState::Guessing;
                        } else {
                            game.players.get_mut(i).unwrap().state = PlayerState::Waiting;
                        }
                    }

                    game.state = GameState::Guessing;
                    game.hits_remaining.pop_front();
                }

                let plr = game.players.remove(pos);

                if plr.r#virtual {
                    self.stats.drop_virtual_user_stats(plr.id);
                }

                if game.players.iter().filter(|p| !p.r#virtual).count() == 0 {
                    for p in game.players.iter().filter(|p| p.r#virtual) {
                        self.stats.drop_virtual_user_stats(p.id);
                    }
                    data.games.remove(game_id);
                } else if game.players.len() == 1 && game.state != GameState::Open {
                    drop(data);
                    let _ = self.stop(game_id, None);
                } else if game.state != GameState::Open {
                    self.reveal_next_hit(game);
                }

                Ok(plr)
            }
        } else {
            Err(LeaveGameError {
                message: "game not found".into(),
                http_status_code: 404,
            })
        }
    }

    pub async fn start(&self, game_id: &str, user: &User) -> Result<Game, StartGameError> {
        let hit_stats = self.stats.get_all_hit_stats().await;
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            if game.players.len() < 2 {
                Err(StartGameError {
                    message: "you need at least two players to start a game".into(),
                    http_status_code: 409,
                })
            } else if game.state != GameState::Open {
                Err(StartGameError {
                    http_status_code: 409,
                    message: "the game is already running".into(),
                })
            } else if !game
                .players
                .iter()
                .find(|p| p.id == user.id)
                .map(|p| p.creator)
                .unwrap_or(false)
            {
                Err(StartGameError {
                    http_status_code: 403,
                    message: "only the creator can start a game".into(),
                })
            } else {
                let mut rng = rng();
                let mut remembered_hits = game
                    .remembered_hits
                    .iter()
                    .filter(|h| h.packs.iter().any(|p| game.packs.contains(p)))
                    .cloned()
                    .collect::<Vec<_>>();

                let mut hits: Vec<Hit> = self
                    .hit_service
                    .lock()
                    .get_hits_for_packs(&game.packs)
                    .into_iter()
                    .filter(|h| h.downloaded)
                    .cloned()
                    .collect();

                // Hits stay remembered across all games of a lobby. Once there are too few new
                // ones to deal a start hit to everyone and still have one to play, use all of
                // them again.
                let new_hits_count = hits.iter().filter(|h| !remembered_hits.contains(h)).count();
                if new_hits_count <= game.players.len() {
                    remembered_hits.clear();
                }
                hits.retain(|h| !remembered_hits.contains(h));
                let remembered_hits_count = remembered_hits.len();

                if hits.len() + remembered_hits_count
                    < (game.players.len() * game.goal as usize * 2)
                {
                    return Err(StartGameError {
                        http_status_code: 409,
                        message: format!(
                            "There aren't enough hits available to start a game ({} individual hits in the currently selected packs, {} hits are required)",
                            hits.len() + remembered_hits_count,
                            game.players.len() * game.goal as usize * 2
                        ),
                    });
                }

                // Start hits are dealt, but never played, so their stats don't change.
                // Draw them at random before ordering the stack, otherwise the selection
                // would put the very same hits on top again in the next game.
                hits.shuffle(&mut rng);
                let mut start_hits = hits.split_off(hits.len() - game.players.len());

                game.hits_remaining =
                    order_hits_for_selection(hits, game.hit_selection, &hit_stats, &mut rng);

                game.remembered_hits = remembered_hits;

                game.state = GameState::Guessing;
                game.players.shuffle(&mut rng);

                for i in 0..game.players.len() {
                    let player = game.players.get_mut(i).unwrap();
                    player.hits.clear();
                    player.slots.clear();
                    player.guess = None;
                    player.turn_player = i == 0;
                    player.state = if i == 0 {
                        PlayerState::Guessing
                    } else {
                        PlayerState::Waiting
                    };

                    let hit = start_hits.pop().unwrap();
                    player.hits.push(hit.clone());
                    game.remembered_hits.push(hit);
                    player.tokens = game.start_tokens;
                    player.slots = self.get_slots(&player.hits);
                }

                self.reveal_next_hit(game);

                for p in game.players.iter() {
                    self.stats
                        .record_user_game_played(p.id, self.stats_is_virtual(p));
                }

                Ok(game.clone())
            }
        } else {
            Err(StartGameError {
                message: "game not found".into(),
                http_status_code: 404,
            })
        }
    }

    pub fn stop(&self, game_id: &str, user: Option<&User>) -> Result<Game, StopGameError> {
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            if let Some(u) = user
                && !game
                    .players
                    .iter()
                    .find(|p| p.id == u.id)
                    .map(|p| p.creator)
                    .unwrap_or(false)
            {
                return Err(StopGameError {
                    http_status_code: 403,
                    message: "you are not the creator of this game".into(),
                });
            }

            if game.state == GameState::Open {
                return Err(StopGameError {
                    http_status_code: 409,
                    message: "the game isn't running".into(),
                });
            }

            game.state = GameState::Open;
            game.last_scored = None;
            game.hits_remaining.clear();

            Ok(game.clone())
        } else {
            Err(StopGameError {
                http_status_code: 404,
                message: "game with that id not found".into(),
            })
        }
    }

    pub fn get_hit(&self, game_id: &str, hit_id: Option<Uuid>) -> Result<Hit, HitError> {
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            if game.state == GameState::Open {
                Err(HitError {
                    message: "game currently isn't running".into(),
                    http_status_code: 409,
                })
            } else if let Some(hit_id) = hit_id {
                game.players
                    .iter()
                    .flat_map(|p| &p.hits)
                    .find(|h| h.id == hit_id)
                    .cloned()
                    .ok_or(HitError {
                        message: "the hit isn't currently revealed".into(),
                        http_status_code: 404,
                    })
            } else {
                game.hits_remaining.front().cloned().ok_or(HitError {
                    message: "no hit found".into(),
                    http_status_code: 500,
                })
            }
        } else {
            Err(HitError {
                message: "game not found".into(),
                http_status_code: 404,
            })
        }
    }

    pub fn get_slots(&self, hits: &[Hit]) -> Vec<Slot> {
        let mut slots = vec![];
        let years = sorted(hits.iter().map(|h| h.year).collect::<HashSet<_>>()).collect::<Vec<_>>();

        for i in 0..years.len() {
            if i == 0 {
                slots.push(Slot {
                    from_year: 0,
                    to_year: *years.get(i).unwrap(),
                    id: (slots.len() + 1) as u8,
                });
            }
            if i < years.len() - 1 {
                slots.push(Slot {
                    from_year: *years.get(i).unwrap(),
                    to_year: *years.get(i + 1).unwrap(),
                    id: (slots.len() + 1) as u8,
                });
            }
            if i == years.len() - 1 {
                slots.push(Slot {
                    from_year: *years.get(i).unwrap(),
                    to_year: 0,
                    id: (slots.len() + 1) as u8,
                });
            }
        }

        slots
    }

    pub fn guess(
        &self,
        game_id: &str,
        user: &User,
        slot_id: Option<u8>,
        player_id: Option<Uuid>,
    ) -> Result<GuessOutcome, GuessSlotError> {
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            let initial_state = game.state;

            if !game.players.iter().any(|p| p.id == user.id) {
                return Err(GuessSlotError {
                    message: "user is not part of this game".into(),
                    http_status_code: 409,
                });
            } else if player_id.is_some() && game.mode != GameMode::Local {
                return Err(GuessSlotError {
                    message: "guesses for other players can only be submitted in local games"
                        .into(),
                    http_status_code: 409,
                });
            } else if player_id.is_some()
                && game.mode == GameMode::Local
                && !game
                    .players
                    .iter()
                    .find(|p| p.id == user.id)
                    .map(|p| p.creator)
                    .unwrap_or(false)
            {
                return Err(GuessSlotError {
                    message: "only the creator can submit guesses for virtual players".into(),
                    http_status_code: 409,
                });
            }

            let player_id = player_id.unwrap_or(user.id);
            let Some(turn_player_pos) = game.players.iter().position(|p| p.turn_player) else {
                return Err(GuessSlotError {
                    message: "no turn player is set for this game".into(),
                    http_status_code: 409,
                });
            };
            let pos = game.players.iter().position(|p| p.id == player_id).unwrap();

            if game.players.get(pos).unwrap().state != PlayerState::Guessing
                && game.players.get(pos).unwrap().state != PlayerState::Intercepting
            {
                return Err(GuessSlotError {
                    message: "this player cannot guess right now".into(),
                    http_status_code: 403,
                });
            } else if slot_id.is_some()
                && game.players.iter().any(|p| {
                    p.guess
                        .as_ref()
                        .map(|s| s.id == slot_id.unwrap())
                        .unwrap_or(false)
                })
            {
                return Err(GuessSlotError {
                    message: "this slot is already taken".into(),
                    http_status_code: 409,
                });
            } else if slot_id.is_some() && game.players.get(pos).unwrap().guess.is_some() {
                return Err(GuessSlotError {
                    message: "you already submitted a guess".into(),
                    http_status_code: 409,
                });
            } else if game.state == GameState::Intercepting
                && game.players.get(pos).unwrap().tokens == 0
            {
                return Err(GuessSlotError {
                    message: "this player doesn't have a token to intercept here".into(),
                    http_status_code: 403,
                });
            } else if slot_id.is_some()
                && !game
                    .players
                    .get(turn_player_pos)
                    .unwrap()
                    .slots
                    .iter()
                    .any(|s| s.id == slot_id.unwrap())
            {
                return Err(GuessSlotError {
                    message: "a guess with that id doesn't exist for the current turn player"
                        .into(),
                    http_status_code: 409,
                });
            } else if game.state == GameState::Guessing && slot_id.is_none() {
                return Err(GuessSlotError {
                    message: "this player needs to send a guess".into(),
                    http_status_code: 409,
                });
            }

            if let Some(slot) = slot_id {
                game.players.get_mut(pos).unwrap().guess = game
                    .players
                    .get(turn_player_pos)
                    .unwrap()
                    .slots
                    .iter()
                    .find(|s| s.id == slot)
                    .cloned();
            }
            game.players.get_mut(pos).unwrap().state = PlayerState::Waiting;

            if game.state == GameState::Guessing {
                game.state = GameState::Intercepting;

                for i in 0..game.players.len() {
                    if i != turn_player_pos && game.players.get(i).unwrap().tokens > 0 {
                        game.players.get_mut(i).unwrap().state = PlayerState::Intercepting;
                    }
                }
            }

            if game.state == GameState::Intercepting {
                if pos != turn_player_pos && slot_id.is_some() {
                    game.players.get_mut(pos).unwrap().tokens -= 1;
                }

                if !game
                    .players
                    .iter()
                    .any(|p| p.state == PlayerState::Intercepting)
                {
                    let len = game.players.len();

                    let winners = game
                        .players
                        .iter()
                        .enumerate()
                        .filter(|(_, p)| {
                            p.guess
                                .as_ref()
                                .map(|s| {
                                    (s.from_year == 0
                                        && game.hits_remaining.front().unwrap().year <= s.to_year)
                                        || (s.to_year == 0
                                            && game.hits_remaining.front().unwrap().year
                                                >= s.from_year)
                                        || (s.from_year
                                            <= game.hits_remaining.front().unwrap().year
                                            && game.hits_remaining.front().unwrap().year
                                                <= s.to_year)
                                })
                                .unwrap_or(false)
                        })
                        .collect::<Vec<_>>();

                    if let Some(i) = winners.iter().find(|(_, p)| p.turn_player).map(|(i, _)| *i) {
                        let player = game.players.get_mut(i).unwrap();

                        player
                            .hits
                            .push(game.hits_remaining.front().cloned().unwrap());
                        player.slots = self.get_slots(&player.hits);
                        game.last_scored = Some(player.clone());
                    } else if winners.len() == 1 {
                        let i = winners.first().map(|(i, _)| *i).unwrap();
                        let player = game.players.get_mut(i).unwrap();

                        player
                            .hits
                            .push(game.hits_remaining.front().cloned().unwrap());
                        player.slots = self.get_slots(&player.hits);
                        game.last_scored = Some(player.clone());
                    }

                    let scored_id = game.last_scored.as_ref().map(|s| s.id);

                    if let Some(scored) = game.last_scored.as_ref() {
                        if let Some(awarded_hit) = scored.hits.last() {
                            self.stats.record_hit_correct_guess(awarded_hit.id);
                        }
                        if scored.hits.len() >= game.goal as usize {
                            let is_virtual = self.stats_is_virtual(scored);
                            self.stats.record_user_game_won(scored.id, is_virtual);
                        }
                    }

                    for player in game.players.iter() {
                        if player.guess.is_none() {
                            continue;
                        }
                        let was_awarded = Some(player.id) == scored_id;
                        let is_turn_player = player.turn_player;
                        let is_virtual = self.stats_is_virtual(player);
                        match (was_awarded, is_turn_player) {
                            (true, true) => self
                                .stats
                                .record_user_hit_guessed_correctly(player.id, is_virtual),
                            (true, false) => self
                                .stats
                                .record_user_hit_stolen_successfully(player.id, is_virtual),
                            (false, true) => self
                                .stats
                                .record_user_hit_guessed_wrong(player.id, is_virtual),
                            (false, false) => self
                                .stats
                                .record_user_hit_steal_attempt_failed(player.id, is_virtual),
                        }
                    }

                    game.remembered_hits
                        .push(game.hits_remaining.front().cloned().unwrap());

                    game.state = GameState::Confirming;
                    game.hit = game.hits_remaining.front().cloned();
                    if game.mode == GameMode::Local {
                        let creator_pos = game.players.iter().position(|p| p.creator).unwrap();
                        game.players.get_mut(creator_pos).unwrap().state = PlayerState::Confirming;
                    } else {
                        game.players
                            .get_mut((turn_player_pos + 1) % len)
                            .unwrap()
                            .state = PlayerState::Confirming;
                    }
                }
            }

            let state_changed = initial_state != game.state;
            let hit = game.hits_remaining.front().cloned();
            let last_scored = game.last_scored.clone();
            let winner = game
                .players
                .iter()
                .find(|p| p.hits.len() >= game.goal as usize)
                .cloned();

            if winner.is_some() {
                game.state = GameState::Open;
                game.last_scored = None;
                game.hits_remaining.clear();
            }

            Ok(GuessOutcome {
                game: game.clone(),
                state_changed,
                hit,
                last_scored,
                winner,
            })
        } else {
            Err(GuessSlotError {
                message: "game not found".into(),
                http_status_code: 404,
            })
        }
    }

    pub fn confirm(
        &self,
        game_id: &str,
        user: &User,
        confirm: bool,
    ) -> Result<Game, ConfirmSlotError> {
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            if !game.players.iter().any(|p| p.id == user.id) {
                return Err(ConfirmSlotError {
                    message: "user is not part of this game".into(),
                    http_status_code: 409,
                });
            } else if self.get_winner(game).is_some() {
                return Err(ConfirmSlotError {
                    message: "the game already has a winner".into(),
                    http_status_code: 409,
                });
            }

            let turn_player_pos = game.players.iter().position(|p| p.turn_player).unwrap();
            let pos = game.players.iter().position(|p| p.id == user.id).unwrap();

            if game.players.get(pos).unwrap().state != PlayerState::Confirming {
                return Err(ConfirmSlotError {
                    message: "this player cannot confirm right now".into(),
                    http_status_code: 403,
                });
            }

            if confirm {
                let tp = game.players.get_mut(turn_player_pos).unwrap();
                tp.tokens += 1;
                let is_virtual = self.stats_is_virtual(tp);
                self.stats.record_user_token_earned(tp.id, is_virtual);
                if let Some(hit) = game.hit.as_ref() {
                    self.stats.record_hit_token_earned(hit.id);
                }
            } else {
                let tp = game.players.get(turn_player_pos).unwrap();
                let is_virtual = self.stats_is_virtual(tp);
                self.stats.record_user_token_missed(tp.id, is_virtual);
            }

            game.hits_remaining.pop_front().unwrap();

            for p in game.players.iter_mut() {
                p.guess = None;
                p.state = PlayerState::Waiting;
            }

            game.state = GameState::Guessing;
            game.last_scored = None;
            game.players.get_mut(turn_player_pos).unwrap().turn_player = false;

            let len = game.players.len();

            if let Some(p) = game.players.get_mut((turn_player_pos + 1) % len) {
                p.turn_player = true;
                p.state = PlayerState::Guessing;
            }

            self.reveal_next_hit(game);

            Ok(game.clone())
        } else {
            Err(ConfirmSlotError {
                message: "game not found".into(),
                http_status_code: 404,
            })
        }
    }

    pub fn skip(
        &self,
        game_id: &str,
        user: &User,
        player_id: Option<Uuid>,
    ) -> Result<(Game, Hit), SkipHitError> {
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            if !game.players.iter().any(|p| p.id == user.id) {
                return Err(SkipHitError {
                    message: "user is not part of this game".into(),
                    http_status_code: 409,
                });
            } else if player_id.is_some() && game.mode != GameMode::Local {
                return Err(SkipHitError {
                    message: "hits of other players can only be skipped in local games".into(),
                    http_status_code: 409,
                });
            } else if player_id.is_some()
                && game.mode == GameMode::Local
                && !game
                    .players
                    .iter()
                    .find(|p| p.id == user.id)
                    .map(|p| p.creator)
                    .unwrap_or(false)
            {
                return Err(SkipHitError {
                    message: "only the creator can skip hits of virtual players".into(),
                    http_status_code: 409,
                });
            }

            let player_id = player_id.unwrap_or(user.id);
            let pos = game.players.iter().position(|p| p.id == player_id).unwrap();

            if game.players.get(pos).unwrap().state != PlayerState::Guessing {
                return Err(SkipHitError {
                    message: "this player cannot skip right now".into(),
                    http_status_code: 403,
                });
            } else if game.players.get(pos).unwrap().tokens == 0 {
                return Err(SkipHitError {
                    message: "this player doesn't have a token to skip here".into(),
                    http_status_code: 403,
                });
            }

            game.players.get_mut(pos).unwrap().tokens -= 1;

            let hit = game.hits_remaining.pop_front().unwrap();

            game.remembered_hits.push(hit.clone());

            self.reveal_next_hit(game);

            self.stats.record_hit_skip(hit.id);

            Ok((game.clone(), hit))
        } else {
            Err(SkipHitError {
                message: "game not found".into(),
                http_status_code: 404,
            })
        }
    }

    pub fn claim(
        &self,
        game_id: &str,
        user: &User,
        player_id: Option<Uuid>,
    ) -> Result<(Game, Hit), ClaimHitError> {
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            if !game.players.iter().any(|p| p.id == user.id) {
                return Err(ClaimHitError {
                    message: "user is not part of this game".into(),
                    http_status_code: 409,
                });
            } else if player_id.is_some() && game.mode != GameMode::Local {
                return Err(ClaimHitError {
                    message: "hits of other players can only be claimed in local games".into(),
                    http_status_code: 409,
                });
            } else if player_id.is_some()
                && game.mode == GameMode::Local
                && !game
                    .players
                    .iter()
                    .find(|p| p.id == user.id)
                    .map(|p| p.creator)
                    .unwrap_or(false)
            {
                return Err(ClaimHitError {
                    message: "only the creator can claim hits of virtual players".into(),
                    http_status_code: 409,
                });
            }

            let player_id = player_id.unwrap_or(user.id);
            let pos = game.players.iter().position(|p| p.id == player_id).unwrap();

            if game.players.get(pos).unwrap().tokens < 3 {
                return Err(ClaimHitError {
                    message: "this player doesn't have enough tokens to claim a hit".into(),
                    http_status_code: 403,
                });
            }

            game.players.get_mut(pos).unwrap().tokens -= 3;

            if game.hits_remaining.len() == 1 {
                let current_hit = game.hits_remaining.pop_front().unwrap();
                let mut rng = rng();
                game.hits_remaining = game
                    .remembered_hits
                    .iter()
                    .filter(|h| !game.players.iter().any(|p| p.hits.contains(h)))
                    .cloned()
                    .collect::<VecDeque<_>>();
                game.hits_remaining.make_contiguous().shuffle(&mut rng);
                game.remembered_hits = game
                    .players
                    .iter()
                    .flat_map(|p| &p.hits)
                    .cloned()
                    .collect::<Vec<_>>();
                game.hits_remaining.push_front(current_hit);
            }

            // Claimed hits aren't played and thus not counted either, so draw them at random
            // instead of always taking the hit the selection put on top.
            let idx = rng().random_range(1..game.hits_remaining.len());
            let hit = game.hits_remaining.remove(idx).unwrap();

            let player = game.players.get_mut(pos).unwrap();
            player.hits.push(hit.clone());
            player.slots = self.get_slots(&player.hits);
            game.remembered_hits.push(hit.clone());

            self.enqueue_availability_check(Some(hit.clone()));

            Ok((game.clone(), hit))
        } else {
            Err(ClaimHitError {
                message: "game not found".into(),
                http_status_code: 404,
            })
        }
    }

    pub fn update(
        &self,
        game_id: &str,
        user: &User,
        settings: &GameSettingsPayload,
    ) -> Result<Game, UpdateGameError> {
        let mut data = self.data.lock();

        if let Some(game) = data.games.get_mut(game_id) {
            if !game.players.iter().any(|p| p.id == user.id) {
                return Err(UpdateGameError {
                    message: "user is not part of this game".into(),
                    http_status_code: 409,
                });
            } else if game.state != GameState::Open {
                return Err(UpdateGameError {
                    message: "game is currently running".into(),
                    http_status_code: 403,
                });
            } else if !game
                .players
                .iter()
                .find(|p| p.id == user.id)
                .unwrap()
                .creator
            {
                return Err(UpdateGameError {
                    message: "user must be creator of the game".into(),
                    http_status_code: 409,
                });
            }

            game.packs = if let Some(packs) = &settings.packs {
                if packs.is_empty() {
                    self.hit_service
                        .lock()
                        .get_packs()
                        .into_iter()
                        .map(|p| p.id)
                        .collect::<Vec<_>>()
                } else {
                    packs.clone()
                }
            } else {
                game.packs.clone()
            };

            game.start_tokens = settings.start_tokens.unwrap_or(game.start_tokens);
            // a goal or a duration of 0 would make the game unplayable
            game.goal = settings.goal.unwrap_or(game.goal).max(1);
            game.hit_duration = settings.hit_duration.unwrap_or(game.hit_duration).max(1);
            game.hit_selection = settings.hit_selection.unwrap_or(game.hit_selection);

            Ok(game.clone())
        } else {
            Err(UpdateGameError {
                message: "game not found".into(),
                http_status_code: 404,
            })
        }
    }

    pub fn get_winner(&self, game: &Game) -> Option<Player> {
        game.players
            .iter()
            .find(|p| p.hits.len() >= game.goal as usize)
            .cloned()
    }
}
