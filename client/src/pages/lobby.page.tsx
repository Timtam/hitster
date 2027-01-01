import { Helmet } from "@dr.pogodin/react-helmet"
import EventManager from "@lomray/event-manager"
import {
    bindKeyCombo,
    BrowserKeyComboEvent,
    unbindKeyCombo,
} from "@rwh/keystrokes"
import { detect } from "detect-browser"
import { useCallback, useEffect, useMemo, useRef } from "react"
import Dropdown from "react-bootstrap/Dropdown"
import Table from "react-bootstrap/Table"
import { useTranslation } from "react-i18next"
import { Link, useLoaderData, useNavigate } from "react-router"
import { useImmer } from "use-immer"
import { useContext } from "../context"
import { Game, GameEvent, GameMode, GameState } from "../entities"
import {
    Events,
    GameCreatedData,
    GameRemovedData,
    JoinedGameData,
} from "../events"
import FA from "../focus-anchor"
import { useModalShown } from "../hooks"
import GameService from "../services/games.service"

export default function Lobby() {
    const gameService = useMemo(() => new GameService(), [])
    const { user } = useContext()
    const loadedGames = useLoaderData() as Game[]
    const navigate = useNavigate()
    const { t } = useTranslation()
    const modalShown = useModalShown()
    const [games, setGames] = useImmer<Game[] | undefined>(undefined)
    const events = useRef<EventSource[]>([])

    const createGame = useCallback(
        async (mode: GameMode) => {
            const game = await gameService.create(mode)
            EventManager.publish(Events.joinedGame, {
                player: null,
            } satisfies JoinedGameData)
            navigate("/game/" + game.id)
        },
        [gameService, navigate],
    )

    const createEventSource = useCallback(
        (id: string): EventSource => {
            const es = new EventSource(`/api/games/${id}/events`)

            es.addEventListener("join", (e) => {
                const data = GameEvent.parse(JSON.parse(e.data))
                setGames((g) => {
                    g!
                        .find((gg) => gg.id === id)
                        ?.players.push(data.players![0])
                })
            })

            es.addEventListener("leave", (e) => {
                const data = GameEvent.parse(JSON.parse(e.data))
                setGames((g) => {
                    const ggg = g!.find((gg) => gg.id === id)!
                    ggg.players.splice(
                        ggg.players.findIndex(
                            (p) => p.id === data.players![0].id,
                        ),
                        1,
                    )
                })
            })

            es.addEventListener("change_state", (e) => {
                const data = GameEvent.parse(JSON.parse(e.data))
                setGames((g) => {
                    g!.find((gg) => gg.id === id)!.state = data.state!
                })
            })
            return es
        },
        [setGames],
    )

    useEffect(() => {
        const handleNewPublicGame = {
            onPressed: (e: BrowserKeyComboEvent) => {
                e.finalKeyEvent.preventDefault()
                createGame(GameMode.Public)
            },
        }

        const handleNewPrivateGame = {
            onPressed: (e: BrowserKeyComboEvent) => {
                e.finalKeyEvent.preventDefault()
                createGame(GameMode.Private)
            },
        }

        const handleNewLocalGame = {
            onPressed: (e: BrowserKeyComboEvent) => {
                e.finalKeyEvent.preventDefault()
                createGame(GameMode.Local)
            },
        }

        if (!modalShown) {
            bindKeyCombo("alt + shift + u", handleNewPublicGame)
            bindKeyCombo("alt + shift + r", handleNewPrivateGame)
            bindKeyCombo("alt + shift + l", handleNewLocalGame)
        }

        if (!games) {
            setGames(loadedGames)
            events.current = loadedGames.map((g) => createEventSource(g.id))
        }

        const unsubscribeGameCreated = EventManager.subscribe(
            Events.gameCreated,
            (e: GameCreatedData) => {
                setGames([...games!, e.game])
                events.current.push(createEventSource(e.game.id))
            },
        )

        const unsubscribeGameRemoved = EventManager.subscribe(
            Events.gameRemoved,
            (e: GameRemovedData) => {
                const idx = games!.findIndex((g) => g.id === e.game)
                if (idx === -1) return
                setGames(games!.filter((_, i) => i !== idx))
                events.current[idx].close()
                events.current.splice(idx, 1)
            },
        )

        return () => {
            unbindKeyCombo("alt + shift + u", handleNewPublicGame)
            unbindKeyCombo("alt + shift + r", handleNewPrivateGame)
            unbindKeyCombo("alt + shift + l", handleNewLocalGame)
            unsubscribeGameCreated()
            unsubscribeGameRemoved()
        }
    }, [
        createGame,
        loadedGames,
        modalShown,
        setGames,
        games,
        events,
        createEventSource,
    ])

    useEffect(() => {
        return () => {
            events.current.forEach((es) => es.close())
        }
    }, [events])

    return (
        <>
            <Helmet>
                <title>{t("gameLobby")} - Hitster</title>
            </Helmet>
            <FA>
                <h2>{t("gameLobby")}</h2>
            </FA>
            <Dropdown>
                <Dropdown.Toggle disabled={user === null}>
                    {t("createNewGame")}
                </Dropdown.Toggle>
                <Dropdown.Menu>
                    <Dropdown.Item
                        onClick={() => createGame(GameMode.Public)}
                        aria-keyshortcuts={t("publicGameShortcut")}
                        aria-label={
                            detect()?.name === "firefox"
                                ? `${t("publicGameShortcut")} ${t("publicGame")}`
                                : ""
                        }
                    >
                        {t("publicGame")}
                    </Dropdown.Item>
                    <Dropdown.Item
                        onClick={() => createGame(GameMode.Private)}
                        aria-keyshortcuts={t("privateGameShortcut")}
                        aria-label={
                            detect()?.name === "firefox"
                                ? `${t("privateGameShortcut")} ${t("privateGame")}`
                                : ""
                        }
                    >
                        {t("privateGame")}
                    </Dropdown.Item>
                    <Dropdown.Item
                        onClick={() => createGame(GameMode.Local)}
                        aria-keyshortcuts={t("localGameShortcut")}
                        aria-label={
                            detect()?.name === "firefox"
                                ? `${t("localGameShortcut")} ${t("localGame")}`
                                : ""
                        }
                    >
                        {t("localGame")}
                    </Dropdown.Item>
                </Dropdown.Menu>
            </Dropdown>
            <Table responsive>
                <thead>
                    <tr>
                        <th>{t("gameId")}</th>
                        <th>{t("player", { count: 2 })}</th>
                        <th>{t("mode")}</th>
                        <th>{t("state")}</th>
                    </tr>
                </thead>
                <tbody>
                    {games?.map((game) => {
                        return (
                            <tr key={`game-${game.id}`}>
                                <td>
                                    <Link to={"/game/" + game.id}>
                                        {game.id}
                                    </Link>
                                </td>
                                <td>{game.players.length}</td>
                                <td>{t(game.mode)}</td>
                                <td>
                                    {game.state === GameState.Open
                                        ? t("open")
                                        : t("running")}
                                </td>
                            </tr>
                        )
                    })}
                </tbody>
            </Table>
        </>
    )
}
