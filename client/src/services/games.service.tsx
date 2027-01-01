import type { GameMode, GameSettings } from "../entities"
import {
    Game,
    GamesResponse,
    GameState,
    PublicUser,
    UserStats,
} from "../entities"
import fetchAuth from "../fetch"

export default class GameService {
    async getAll(): Promise<Game[]> {
        const res = await fetch("/api/games/", {
            method: "GET",
        })
        return GamesResponse.parse(await res.json()).games
    }

    async get(
        game_id: string,
        signal?: AbortSignal,
    ): Promise<Game | undefined> {
        const res = await fetch(`/api/games/${game_id}`, {
            method: "GET",
            signal,
        })

        if (res.status == 200) {
            const game = Game.parse(await res.json())

            // The server keeps the hit and the scorer of the last finished round. They only
            // count while the hit is revealed, and the events only send them then as well.
            if (game.state !== GameState.Confirming) {
                game.hit = null
                game.last_scored = null
            }

            return game
        }
        // only a missing game is an expected answer, everything else is an error
        if (res.status !== 404)
            throw { message: "internal api error", status: res.status }
    }

    async getPlayer(
        game_id: string,
        player_id: string,
    ): Promise<PublicUser | undefined> {
        const res = await fetch(`/api/games/${game_id}/players/${player_id}`, {
            method: "GET",
        })

        if (res.status === 200) return PublicUser.parse(await res.json())
    }

    async getPlayerStats(
        game_id: string,
        player_id: string,
    ): Promise<UserStats> {
        const res = await fetch(
            `/api/games/${game_id}/players/${player_id}/stats`,
            {
                method: "GET",
            },
        )
        return UserStats.parse(await res.json())
    }

    async create(mode: GameMode): Promise<Game> {
        const res = await fetchAuth("/api/games", {
            method: "POST",
            credentials: "include",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                mode: mode,
            }),
        })

        if (res.status === 201) return Game.parse(await res.json())
        throw { message: (await res.json()).message, status: res.status }
    }

    async join(game_id: string) {
        const res = await fetchAuth(`/api/games/${game_id}/join`, {
            method: "PATCH",
            credentials: "include",
        })

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async leave(game_id: string) {
        const res = await fetchAuth(`/api/games/${game_id}/leave`, {
            method: "PATCH",
            credentials: "include",
        })

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async start(game_id: string) {
        const res = await fetchAuth(`/api/games/${game_id}/start`, {
            method: "PATCH",
            credentials: "include",
        })

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async stop(game_id: string) {
        const res = await fetchAuth(`/api/games/${game_id}/stop`, {
            method: "PATCH",
            credentials: "include",
        })

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async guess(game_id: string, slot_id: number | null, player_id?: string) {
        const res = await fetchAuth(
            `/api/games/${game_id}/guess/${player_id ?? ""}`,
            {
                body: JSON.stringify({
                    id: slot_id,
                }),
                headers: {
                    "Content-Type": "application/json",
                },
                method: "POST",
                credentials: "include",
            },
        )

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async confirm(game_id: string, confirmation: boolean) {
        const res = await fetchAuth(`/api/games/${game_id}/confirm`, {
            body: JSON.stringify({
                confirm: confirmation,
            }),
            headers: {
                "Content-Type": "application/json",
            },
            method: "POST",
            credentials: "include",
        })

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async skip(game_id: string, player_id?: string) {
        const res = await fetchAuth(
            `/api/games/${game_id}/skip/${player_id ?? ""}`,
            {
                method: "POST",
                credentials: "include",
            },
        )

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async claim(game_id: string, player_id?: string) {
        const res = await fetchAuth(
            `/api/games/${game_id}/claim/${player_id ?? ""}`,
            {
                method: "POST",
                credentials: "include",
            },
        )

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async update(game_id: string, settings: GameSettings) {
        const res = await fetchAuth(`/api/games/${game_id}/update`, {
            body: JSON.stringify(settings),
            headers: {
                "Content-Type": "application/json",
            },
            method: "PATCH",
            credentials: "include",
        })

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async addPlayer(game_id: string, player_name: string) {
        const res = await fetchAuth(
            // the server reads the rest of the path as the name, so slashes stay as they are
            `/api/games/${game_id}/join/${player_name.split("/").map(encodeURIComponent).join("/")}`,
            {
                method: "PATCH",
                credentials: "include",
            },
        )

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }

    async kickPlayer(game_id: string, player_id: string) {
        const res = await fetchAuth(
            `/api/games/${game_id}/leave/${player_id}`,
            {
                method: "PATCH",
                credentials: "include",
            },
        )

        if (res.status == 200) return
        throw { message: (await res.json()).message, status: res.status }
    }
}
