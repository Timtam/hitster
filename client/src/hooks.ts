import EventManager from "@lomray/event-manager"
import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router"
import { Events, NotificationData } from "./events"

export const useRevalidate = () => {
    const navigate = useNavigate()
    return useCallback(
        function revalidate() {
            navigate(".", { replace: true })
        },
        [navigate],
    )
}

interface IntervalOptions {
    enabled?: boolean
    interval?: number
}

export const useRevalidateOnInterval = ({
    enabled = false,
    interval = 1000,
}: IntervalOptions) => {
    const revalidate = useRevalidate()
    useEffect(
        function revalidateOnInterval() {
            if (!enabled) return
            const intervalId = setInterval(revalidate, interval)
            return () => clearInterval(intervalId)
        },
        [enabled, interval, revalidate],
    )
}

export const useModalShown = (): boolean => {
    const [shown, setShown] = useState(false)

    useEffect(() => {
        const id = setInterval(() => {
            setShown(document.querySelector(".modal") !== null)
        }, 50)

        return () => {
            clearInterval(id)
        }
    }, [])

    return shown
}

// A key that is held down sends a form again and again. Where the browser tells, the form can
// refuse the repeats of the key. A screen reader passes every repeat on as a key press of its
// own though, so only the time is left to go by.
//
// The first function is asked once for every attempt and tells whether it is the one before
// again. The second one is called by an attempt that sends the form. The third one is told
// about every Enter key that goes down in the form, and whether the browser calls it a repeat.
//
// As long as nothing was sent, what follows the attempt before faster than somebody could have
// changed anything is the same attempt. The first repeat of a key comes later than that and
// counts as one more. That costs hearing what is missing a second time, or it is the attempt
// that sends, when the captcha got solved or the request on its way got answered meanwhile.
//
// An attempt that sent the form is a request to the server, so its key has to be known for
// as long as it is down. The first repeat of a key takes up to a second. Every further one
// takes up to half a second, which is a USB keyboard at the slowest rate Windows offers, plus
// what a screen reader needs to pass it on. Whatever comes in that close is the same attempt
// and sends nothing. Keys that repeat even more slowly, as some aids for slow hands make
// them, are not covered.
//
// A screen reader stops talking with every key press, also with the repeats that are refused.
// So whoever holds the key hears little of what the attempt had to say. Once the key is up,
// it is said again. That takes a form the repeats still arrive at: what is said when the form
// is gone, as after a registration that worked, is only said once.
//
// A repeat the browser reports belongs to the attempt when it follows it the way the repeats
// of one key do. No request depends on that, so there is time for the keys that wait two
// seconds for their first repeat, as some systems can be set to.
export const useRepeatedAttempt = (): [
    () => boolean,
    () => void,
    (repeat: boolean) => void,
] => {
    const last = useRef(Number.NEGATIVE_INFINITY)
    // up to when the key that sent the form counts as still being down
    const held = useRef(Number.NEGATIVE_INFINITY)
    // up to when a repeat the browser reports belongs to the key that made the attempt
    const attempted = useRef(Number.NEGATIVE_INFINITY)
    // what was said since the attempt the repeats belong to
    const said = useRef<NotificationData[]>([])
    // goes up with every attempt that has something new to say, and when the form is left
    const attempts = useRef(0)
    const again = useRef<ReturnType<typeof setTimeout> | null>(null)
    // saying something again is nothing new to remember
    const repeating = useRef(false)

    useEffect(() => {
        const unsubscribe = EventManager.subscribe(
            Events.notification,
            (e: NotificationData) => {
                if (!repeating.current) said.current.push(e)
            },
        )

        return () => {
            unsubscribe()

            if (again.current !== null) clearTimeout(again.current)
            again.current = null
            // what still waits to be said again has no form to belong to any more
            attempts.current += 1
        }
    }, [])

    // The key is up when no repeat follows. Everything since the attempt is said again
    // then, so that what came after the last repeat stays in its place.
    const sayAgainLater = useCallback(() => {
        if (again.current !== null) clearTimeout(again.current)
        again.current = null

        if (said.current.length > 0)
            again.current = setTimeout(() => {
                const attempt = attempts.current

                again.current = null
                repeating.current = true

                for (const e of said.current)
                    EventManager.publish(Events.notification, {
                        ...e,
                        // it was shown the first time
                        toast: false,
                        // What still waits for its turn when the next attempt is made
                        // would be said after that one. And when a repeat has all of it
                        // said again, what waits would come once more in between.
                        outdated: () =>
                            attempts.current !== attempt ||
                            again.current !== null,
                    } satisfies NotificationData)

                repeating.current = false
            }, 600)
    }, [])

    return [
        useCallback(() => {
            const now = performance.now()
            const stillHeld = now < held.current
            const repeated = stillHeld || now - last.current < 300

            last.current = now
            // where the browser reports them, the first repeat may take two seconds
            attempted.current = now + 2200
            // the next repeat may take until then, however long the key is down already
            if (stillHeld) held.current = Math.max(held.current, now + 800)

            if (repeated) sayAgainLater()
            else {
                // a new attempt has something new to say
                if (again.current !== null) clearTimeout(again.current)
                again.current = null
                said.current = []
                attempts.current += 1
            }

            return repeated
        }, [sayAgainLater]),
        useCallback(() => {
            held.current = performance.now() + 1200
        }, []),
        useCallback(
            (repeat: boolean) => {
                const now = performance.now()

                // a key that just went down has made no attempt yet
                if (!repeat) attempted.current = Number.NEGATIVE_INFINITY
                // Its repeats count as long as they follow the attempt the way the repeats
                // of one key do. A repeat may as well belong to a key that went down where
                // the form did not see it, as in the list of saved logins of the browser,
                // long after anything was said.
                else if (now < attempted.current) {
                    // the next repeat may take until then
                    attempted.current = Math.max(attempted.current, now + 800)
                    sayAgainLater()
                }
            },
            [sayAgainLater],
        ),
    ]
}
