mod games;
mod hits;
mod stats;
mod users;

pub use games::GameService;
pub use hits::HitService;
use parking_lot::{MappedMutexGuard, Mutex, MutexGuard};
use rocket::tokio::sync::{Mutex as AsyncMutex, MutexGuard as AsyncMutexGuard};
pub use stats::{StatsService, StatsServiceFairing};
use std::{default::Default, sync::Arc};
pub use users::UserService;

pub struct ServiceHandle<T>(Arc<Mutex<T>>);

impl<T> ServiceHandle<T> {
    pub fn new(t: T) -> Self {
        Self(Arc::new(Mutex::new(t)))
    }

    pub fn lock(&self) -> MappedMutexGuard<'_, T> {
        MutexGuard::map(self.0.lock(), |s| s)
    }
}

impl<T> Clone for ServiceHandle<T> {
    fn clone(&self) -> Self {
        ServiceHandle(Arc::clone(&self.0))
    }
}

#[derive(Default)]
pub struct ServiceStoreData {
    game_service: Option<Arc<GameService>>,
    hit_service: Option<ServiceHandle<HitService>>,
    user_service: Option<ServiceHandle<UserService>>,
    stats_service: Option<Arc<StatsService>>,
}

pub struct ServiceStore {
    data: Mutex<ServiceStoreData>,
    token_changes: AsyncMutex<()>,
}

impl ServiceStore {
    /// Wait for the turn to change the tokens of a user.
    ///
    /// Logging in, logging out, renewing a token and tidying up all read the tokens of a user,
    /// change them and store them again, in memory and in the database. They have to hold
    /// this from reading to storing. Otherwise two requests for one account store their lists
    /// over each other, and a session that just ended is back or one that just started is gone.
    ///
    /// A request must not ask for it twice, and needs its database connection before asking:
    /// waiting for a connection while holding this could block everybody.
    pub async fn token_changes(&self) -> AsyncMutexGuard<'_, ()> {
        self.token_changes.lock().await
    }

    pub fn hit_service(&self) -> ServiceHandle<HitService> {
        let mut data = self.data.lock();

        if data.hit_service.is_none() {
            data.hit_service
                .replace(ServiceHandle::new(HitService::default()));
        }

        data.hit_service.as_ref().cloned().unwrap()
    }

    pub fn user_service(&self) -> ServiceHandle<UserService> {
        let mut data = self.data.lock();

        if data.user_service.is_none() {
            data.user_service
                .replace(ServiceHandle::new(UserService::new()));
        }

        data.user_service.as_ref().cloned().unwrap()
    }

    pub fn game_service(&self) -> Arc<GameService> {
        let hs = self.hit_service();
        let us = self.user_service();
        let ss = self.stats_service();
        let mut data = self.data.lock();

        if data.game_service.is_none() {
            data.game_service
                .replace(Arc::new(GameService::new(hs, us, ss)));
        }

        Arc::clone(data.game_service.as_ref().unwrap())
    }

    pub fn stats_service(&self) -> Arc<StatsService> {
        let mut data = self.data.lock();

        if data.stats_service.is_none() {
            data.stats_service
                .replace(Arc::new(StatsService::default()));
        }

        Arc::clone(data.stats_service.as_ref().unwrap())
    }
}

impl Default for ServiceStore {
    fn default() -> Self {
        Self {
            data: Mutex::new(ServiceStoreData::default()),
            token_changes: AsyncMutex::new(()),
        }
    }
}
