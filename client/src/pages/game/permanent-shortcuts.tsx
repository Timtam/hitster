import EventManager from "@lomray/event-manager"
import {
    bindKeyCombo,
    BrowserKeyComboEvent,
    unbindKeyCombo,
} from "@rwh/keystrokes"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import { useContext } from "../../context"
import type { Game } from "../../entities"
import { GameState, PlayerState } from "../../entities"
import { Events, NotificationData } from "../../events"
import GameService from "../../services/games.service"
import { actionRequired } from "./action"

/**
 * The shortcuts of a game that don't belong to a part of the page: answering whether a
 * guess was right, and reading where a player stands. They are bound here and not where
 * the slots get selected, so they keep working wherever that part isn't shown.
 */
export default function PermanentShortcuts({ game }: { game: Game }) {
    const { user } = useContext()
    const { t } = useTranslation()

    useEffect(() => {
        const confirm = async (confirm: boolean) => {
            try {
                const gs = new GameService()
                await gs.confirm(game.id, confirm)
            } catch (e) {
                console.log(e)
            }
        }

        const handleConfirmYes = {
            onPressed: (e: BrowserKeyComboEvent) => {
                e.finalKeyEvent.preventDefault()

                if (actionRequired(game, user) !== PlayerState.Confirming)
                    return

                confirm(true)
            },
        }

        const handleConfirmNo = {
            onPressed: (e: BrowserKeyComboEvent) => {
                e.finalKeyEvent.preventDefault()

                if (actionRequired(game, user) !== PlayerState.Confirming)
                    return

                confirm(false)
            },
        }

        const handleReadPlayerStats = Array.from({ length: 10 }, (_, i) => ({
            onPressed: (e: BrowserKeyComboEvent) => {
                e.finalKeyEvent.preventDefault()
                if (!game.players[i]) {
                    return
                }

                EventManager.publish(Events.notification, {
                    toast: false,
                    interruptTts: true,
                    text: t("playerStatsNotification", {
                        player: game.players[i].name,
                        hits: game.players[i].hits.length,
                        tokens: game.players[i].tokens,
                    }),
                } satisfies NotificationData)
            },
        }))

        const digit = (i: number) =>
            "alt + shift + @Digit" + (i !== 9 ? i + 1 : 0).toString()

        if (game.state !== GameState.Open) {
            for (let i = 0; i < 10; i++)
                bindKeyCombo(digit(i), handleReadPlayerStats[i])
        }

        bindKeyCombo("alt + shift + y", handleConfirmYes)
        bindKeyCombo("alt + shift + n", handleConfirmNo)

        return () => {
            unbindKeyCombo("alt + shift + y", handleConfirmYes)
            unbindKeyCombo("alt + shift + n", handleConfirmNo)

            for (let i = 0; i < 10; i++)
                unbindKeyCombo(digit(i), handleReadPlayerStats[i])
        }
    }, [game, t, user])

    return null
}
