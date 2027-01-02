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
// counts as one more, which costs no more than hearing what is missing a second time.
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
export const useRepeatedAttempt = (): [
    () => boolean,
    () => void,
    (repeat: boolean) => void,
] => {
    const last = useRef(Number.NEGATIVE_INFINITY)
    // up to when the key that sent the form counts as still being down
    const held = useRef(Number.NEGATIVE_INFINITY)
    // whether the Enter key that is down made an attempt
    const attempted = useRef(false)
    // what was said since the attempt the repeats belong to
    const said = useRef<NotificationData[]>([])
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
        }
    }, [])

    // The key is up when no repeat follows. Everything since the attempt is said again
    // then, so that what came after the last repeat stays in its place.
    const sayAgainLater = useCallback(() => {
        if (again.current !== null) clearTimeout(again.current)
        again.current = null

        if (said.current.length > 0)
            again.current = setTimeout(() => {
                again.current = null
                repeating.current = true

                for (const e of said.current)
                    EventManager.publish(Events.notification, {
                        ...e,
                        // it was shown the first time
                        toast: false,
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
            attempted.current = true
            // the next repeat may take until then, however long the key is down already
            if (stillHeld) held.current = Math.max(held.current, now + 800)

            if (repeated) sayAgainLater()
            else {
                // a new attempt has something new to say
                if (again.current !== null) clearTimeout(again.current)
                again.current = null
                said.current = []
            }

            return repeated
        }, [sayAgainLater]),
        useCallback(() => {
            held.current = performance.now() + 1200
        }, []),
        useCallback(
            (repeat: boolean) => {
                // a key that just went down has made no attempt yet
                if (!repeat) attempted.current = false
                // Its repeats only count when it made one: the key may as well be held on
                // another button of the form, long after anything was said.
                else if (attempted.current) sayAgainLater()
            },
            [sayAgainLater],
        ),
    ]
}
