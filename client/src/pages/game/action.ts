import type { Game, Player, User } from "../../entities"
import { GameMode, GameState, PlayerState } from "../../entities"

/** the player who has to do something right now and whom this client acts for */
export function actionPlayer(game: Game, user: User | null): Player | null {
    if (game.state === GameState.Open) return null

    const me = game.players.find((p) => p.id === user?.id)

    if (game.mode !== GameMode.Local)
        return me?.state !== PlayerState.Waiting ? (me ?? null) : null
    else {
        return game.state === GameState.Guessing
            ? (game.players.find((p) => p.turn_player) ?? null)
            : game.state === GameState.Intercepting
              ? (game.players
                    .concat(game.players)
                    .slice(
                        (game.players.findIndex((p) => p.turn_player) ?? -1) +
                            1,
                    )
                    .find((p) => p.state === PlayerState.Intercepting) ?? null)
              : (game.players.find((p) => p.creator) ?? null)
    }
}

/** what this client has to do right now */
export function actionRequired(game: Game, user: User | null): PlayerState {
    if (user === null) return PlayerState.Waiting
    return actionPlayer(game, user)?.state ?? PlayerState.Waiting
}
